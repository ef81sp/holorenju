/**
 * 指導対局モードの解説生成（純関数）
 *
 * docs/coach-mode/08-forced-win-only.md §4。
 *
 * `CoachIntervention`（詰み探索の結果）から、キャラのセリフ列・盤面マーク・仮石を
 * 組み立てる。根拠は探索結果のみで、後付けの特徴抽出や断定できない理由の捏造を
 * しない。用語は連珠用語のみ（coachDialogues 参照）。
 *
 * 既定ビューは提示手のマークと要点だけ。詰みの手順は、要求されたとき（右パネルの
 * ボタン）に別のビューが番号つきの仮石で見せる。
 */

import type { CharacterType } from "@/types/character";
import type {
  CoachExplanation,
  CoachExplanationOptions,
  CoachExplanationView,
  CoachIntervention,
  CoachFlowStone,
  CoachMark,
} from "@/types/coach";
import type { Position } from "@/types/game";
import type { ForcedLossType, ForcedWinType } from "@/types/review";

import { formatMove } from "@/logic/gameRecordParser";

import {
  buildDialogueMessages,
  buildFlowViewMessage,
  buildThreatViewMessage,
  COACH_SPEAKER,
  FLOW_VIEW_LABEL,
  type CoachCharacter,
  type CoachDialogueContext,
} from "./coachDialogues";
import { resolveFlowLine } from "./coachFlowBranches";

/** 詰み種別 → 連珠用語（missedWin） */
const WIN_TYPE_LABEL: Record<ForcedWinType, string> = {
  vcf: "四追い",
  vct: "追い詰め",
  "mise-vcf": "ミセ手からの四追い",
  "forbidden-trap": "禁手を突く筋",
  "double-mise": "両ミセ",
};

/** 相手の詰み筋 → 連珠用語（allowedLoss） */
const THREAT_LABEL: Record<ForcedLossType, string> = {
  vcf: "四追い",
  vct: "追い詰め",
  "mise-vcf": "ミセ手からの四追い",
  "forbidden-trap": "禁手を突く筋",
  "double-mise": "両ミセ",
  "double-three": "三三",
  "double-four": "四四",
};

/** allowedLoss でセリフに出す相手の攻め手の上限（吹き出しは 3 行で溢れる） */
const MAX_THREAT_MOVES = 3;

/** 両ミセ標的のラベル */
const TARGET_LABELS = ["A", "B"];

/** 指導の話し手は対局相手によらない（`COACH_SPEAKER`）。 */
function toCoachCharacter(_character: CharacterType): CoachCharacter {
  return COACH_SPEAKER;
}

/** 提示手マークのラベル（打ち直し待ちのガイドでも同じ見た目を使う） */
export const BEST_MOVE_MARK_LABEL = "ここ！";

/**
 * 「打ち直す」を選んだあと、着手までの間だけ盤に残す提示手マーク（02 §2.5）。
 *
 * 打ち直すと解説の吹き出しも介入マークも消えるため、これが無いと提示手を
 * 記憶していないと打ち直せない。実手の cross は盤から石ごと消えるので出さない。
 */
export function buildRedoGuideMarks(bestMove: Position): CoachMark[] {
  return [
    {
      positions: [bestMove],
      markType: "circle",
      label: BEST_MOVE_MARK_LABEL,
    },
  ];
}

/** 既定ビューのボタン文言（右パネルは幅が狭いので短く）。 */
const DEFAULT_VIEW_LABEL: Record<CoachIntervention["category"], string> = {
  missedFive: "五を作る",
  missedWin: "勝ち筋",
  allowedLoss: "受け方",
  missedDoubleMise: "両ミセ",
};

/**
 * 「相手の攻め」ビューの id とボタン文言。介入の解説と、詰みの手順に入ったときの
 * 知らせで共通（右パネルは、この id のとき見出しを「自分の受けを選ぶ」にする）。
 */
export const THREAT_VIEW_ID = "threat";
export const THREAT_VIEW_LABEL = "相手の攻め";

/** ノリ手の手順の先頭にある、止める手と自分の受けの手数（`coachNori` が作る並び）。 */
const NORI_SEQUENCE_PREFIX = 2;
/** ノリ手の既定ビューのボタン文言。 */
const NORI_VIEW_LABEL = "代わりの手";

/**
 * 交互手順（自分/相手の手が交互に並ぶ Position 配列）を仮石に変換する。
 *
 * missedWin の mainLine（自分の攻めが先頭）と allowedLoss の相手の攻め手順
 * （相手の攻めが先頭）の両方で使う共通ヘルパー（先頭の色をパラメータ化）。
 */
export function buildAlternatingStones(
  moves: readonly Position[],
  firstColor: "black" | "white",
): CoachFlowStone[] {
  const secondColor = firstColor === "black" ? "white" : "black";
  return moves.map((position, i) => ({
    position,
    color: i % 2 === 0 ? firstColor : secondColor,
    label: String(i + 1),
  }));
}

/**
 * bestMove / 実手 / 両ミセ標的の盤面マークを組み立てる。
 *
 * 既定ビュー用。手順は出さない（要求されたとき「詰みの流れ」「相手の攻め」ビューが
 * 仮石で見せる。08 §4）。
 */
function buildMarks(
  intervention: CoachIntervention,
  targets: Position[],
): CoachMark[] {
  const marks: CoachMark[] = [
    {
      positions: [intervention.bestMove],
      markType: "circle",
      label: BEST_MOVE_MARK_LABEL,
    },
    { positions: [intervention.playedMove], markType: "cross" },
  ];

  targets.slice(0, TARGET_LABELS.length).forEach((target, i) => {
    marks.push({
      positions: [target],
      markType: "circle",
      label: TARGET_LABELS[i],
    });
  });

  return marks;
}

/**
 * 決め手が四 1 つだけの勝ち（達四・四四）の呼び方。
 *
 * 探索上は四追い（vcf）の一種だが、四を重ねて追う手順ではないので「四追い」とは
 * 呼ばない（初学者には別の言葉に聞こえる）。
 */
const SINGLE_FOUR_LABEL = "止められない四";
/** 決め手の四が、活三を伸ばす達四と分かっているときの呼び方。 */
const OPEN_FOUR_LABEL = "達四";

/** 自分の詰みの呼び方（missedWin）。`winLine` は詰み木の本線。 */
function winTypeLabelOf(
  intervention: CoachIntervention,
  winLine: Position[],
): string {
  const type = intervention.forcedWinType;
  if (!type) {
    return "詰み";
  }
  // 本線が 1 手だけなら、決め手はその四 1 つ（達四・四四）。四三は
  // [四三, 受け, 達四] の 3 手になるので、四を重ねる手順として「四追い」と呼ぶ。
  if (type === "vcf" && winLine.length === 1) {
    return intervention.ownOpenFour ? OPEN_FOUR_LABEL : SINGLE_FOUR_LABEL;
  }
  return WIN_TYPE_LABEL[type];
}

/**
 * 相手の詰みの呼び方。介入の解説と、詰みの手順に入ったときの知らせで共通。
 *
 * @param sequence [攻め, 受け, …] の交互列（ノリ手は `nori` を渡せば先頭の 2 手を除く）
 */
export function threatLabelFor(
  type: ForcedLossType | undefined,
  sequence: readonly Position[],
  opts: { openFour?: boolean; nori?: boolean } = {},
): string {
  if (!type) {
    return "詰み";
  }
  const attack = opts.nori ? sequence.slice(NORI_SEQUENCE_PREFIX) : sequence;
  if (type === "vcf" && attack.length === 1) {
    return opts.openFour ? OPEN_FOUR_LABEL : SINGLE_FOUR_LABEL;
  }
  return THREAT_LABEL[type];
}

/**
 * 介入内容から解説（導入・ビュー）を生成する。
 */
export function buildExplanation(
  intervention: CoachIntervention,
  character: CharacterType,
  opts?: CoachExplanationOptions,
): CoachExplanation {
  const charKey = toCoachCharacter(character);
  const playerColor = opts?.playerColor ?? "black";
  const opponentColor = playerColor === "black" ? "white" : "black";

  // 自分の詰みの手順（missedWin / missedDoubleMise。詰み木の本線）。
  const winFlow =
    (intervention.category === "missedWin" ||
      intervention.category === "missedDoubleMise") &&
    intervention.forcedWinTree
      ? resolveFlowLine(intervention.forcedWinTree)
      : null;
  const winLine = winFlow?.moves ?? [];
  const hasFlowBranches = (winFlow?.branchPoints.length ?? 0) > 0;
  // 1 手だけなら提示手のマークと同じなので、流れのビューは作らない。
  const hasFlowView = winLine.length >= 2;

  // ノリ手の手順は [止める手, 自分の受け, 相手の攻め, …]。残る詰みの呼び方は、
  // 先頭の 2 手を除いた手順で決める。
  const nori =
    intervention.category === "allowedLoss"
      ? intervention.opponentNori
      : undefined;
  // 相手の詰み木（追い詰め）。あれば「相手の攻め」で自分の受けを選べる。ノリ手の
  // 手順は先頭の 2 手が木に無いので、木は使わない。
  const threatFlow =
    intervention.category === "allowedLoss" &&
    !nori &&
    intervention.opponentThreatTree
      ? resolveFlowLine(intervention.opponentThreatTree)
      : null;
  const hasThreatBranches = (threatFlow?.branchPoints.length ?? 0) > 0;
  // 相手の詰み手順（allowedLoss）。[攻め, 受け, 攻め, …] の交互列。木があれば、
  // 盤の手順と揃えるために木の本線（いちばん粘る受け）を使う。
  let threatSequence: Position[] = [];
  if (intervention.category === "allowedLoss") {
    threatSequence =
      threatFlow?.moves ?? intervention.opponentThreatSequence ?? [];
  }
  // セリフでは受け手を読み違えないよう攻め手だけを取る。
  const threatPositions = threatSequence
    .filter((_, i) => i % 2 === 0)
    .slice(0, MAX_THREAT_MOVES);
  // 仮石は手順を最後まで見せる（途中で切ると、どう決まるのかが分からない。
  // セリフの座標だけ、吹き出しに収まる数に絞る）。
  const threatStones = threatSequence;
  const noriCoords = nori && {
    blockCoord: formatMove(nori.block),
    replyCoord: formatMove(nori.reply),
    shape: nori.shape,
  };
  const threatLabel = threatLabelFor(
    intervention.opponentThreat,
    threatSequence,
    { openFour: intervention.opponentOpenFour, nori: nori !== undefined },
  );
  const opponentFive = intervention.opponentImmediateFive ?? false;
  const opponentOpenFour = intervention.opponentOpenFour ?? false;

  const targetPositions =
    intervention.category === "missedDoubleMise"
      ? (intervention.doubleMiseTargets ?? []).slice(0, TARGET_LABELS.length)
      : [];

  const ctx: CoachDialogueContext = {
    bestCoord: formatMove(intervention.bestMove),
    playedCoord: formatMove(intervention.playedMove),
    winTypeLabel: winTypeLabelOf(intervention, winLine),
    threatLabel,
    threatCoords: threatPositions.map((p) => formatMove(p)),
    targetCoords: targetPositions.map((p) => formatMove(p)),
    hasFlowView,
    opponentFive,
    opponentOpenFour,
    ownOpenFour: intervention.ownOpenFour ?? false,
    nori: noriCoords,
  };

  const [lead, ...detailMessages] = buildDialogueMessages(
    intervention.category,
    charKey,
    ctx,
  );
  const playedMark: CoachMark = {
    positions: [intervention.playedMove],
    markType: "cross",
  };

  const views: CoachExplanationView[] = [
    {
      id: "aim",
      // ノリ手は受ける話ではない（四を打たなければ済んだ）。
      label: nori ? NORI_VIEW_LABEL : DEFAULT_VIEW_LABEL[intervention.category],
      messages: detailMessages,
      marks: buildMarks(intervention, targetPositions),
    },
  ];

  // 「詰みの流れ」ビュー: 自分の攻めと相手の受けを番号つきの仮石で見せる。
  if (hasFlowView) {
    views.push({
      id: "flow",
      label: FLOW_VIEW_LABEL,
      messages: [buildFlowViewMessage(charKey, hasFlowBranches)],
      // 着手前の局面からの手順なので、実手の石は外して見せる（×も付けない）。
      marks: [],
      hiddenStone: intervention.playedMove,
      stones: buildAlternatingStones(winLine, playerColor),
      flowTree: intervention.forcedWinTree
        ? { tree: intervention.forcedWinTree, firstColor: playerColor }
        : undefined,
    });
  }

  // 「相手の攻め」ビュー: 相手がどう攻めてくるかを番号つきの仮石で見せる。
  if (threatPositions.length > 0) {
    views.push({
      id: THREAT_VIEW_ID,
      label: THREAT_VIEW_LABEL,
      messages: [
        buildThreatViewMessage(
          charKey,
          threatLabel,
          ctx.threatCoords,
          opponentFive,
          opponentOpenFour,
          noriCoords,
          hasThreatBranches,
        ),
      ],
      marks: [playedMark],
      stones: buildAlternatingStones(threatStones, opponentColor),
      flowTree:
        threatFlow && intervention.opponentThreatTree
          ? { tree: intervention.opponentThreatTree, firstColor: opponentColor }
          : undefined,
    });
  }

  return { lead: lead ?? { text: "", emotion: 0 }, views };
}
