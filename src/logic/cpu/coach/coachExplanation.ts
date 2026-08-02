/**
 * 指導対局モードの解説生成（純関数）
 *
 * docs/coach-mode/03-phase3-explanation.md §2.1。
 *
 * `CoachIntervention`（エンジン出力由来の補正済みデータ）から、キャラのセリフ列・
 * 盤面マーク・盤上手順を組み立てる。根拠は探索結果のみで、後付けの特徴抽出や
 * 断定できない理由の捏造をしない（00 §4.4）。用語は連珠用語のみ（coachDialogues 参照）。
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
import type {
  ForcedLossType,
  ForcedWinNode,
  ForcedWinType,
  ProspectDiff,
  ProspectSummary,
} from "@/types/review";

import { formatMove } from "@/logic/gameRecordParser";

import {
  buildDialogueMessages,
  buildFlowViewMessages,
  buildThreatViewMessage,
  prospectCategoryTerm,
  prospectTermRank,
  type CoachCharacter,
  type CoachDialogueContext,
  type ProspectMention,
} from "./coachDialogues";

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

/** 盤に出す手順マークの上限（見づらさ回避。自分の攻め手を数える） */
const MAX_SEQUENCE_MARKS = 6;

/** betterMove の予想手順で示す手数の上限 */
const MAX_PV_MOVES = 4;

/** allowedLoss でセリフに出す相手の攻め手の上限（吹き出しは 3 行で溢れる） */
const MAX_THREAT_MOVES = 3;

/** 両ミセ標的のラベル */
const TARGET_LABELS = ["A", "B"];

/** 差分解説で語る自色の高カテゴリ点の上限 */
const MAX_PROSPECT_GAINS = 2;

/** 差分解説で語る相手の高カテゴリ点の上限 */
const MAX_PROSPECT_REMOVALS = 1;

/** 用語のおおまかな強さ（SSoT は coachDialogues の TERM_RANK）。 */
function termRank(term: string): number {
  return prospectTermRank(term);
}

function positionKey(p: Position): string {
  return `${p.row},${p.col}`;
}

/**
 * サマリの各空点を「座標キー → 言語化可能カテゴリの最大ランク」に畳む。
 * @param useOpponent true なら相手色カテゴリ（受け）、false なら自色カテゴリ（攻め）。
 */
function rankMapByPosition(
  summary: ProspectSummary,
  useOpponent: boolean,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const pt of summary.points) {
    const term = prospectCategoryTerm(
      useOpponent ? pt.opponentCategory : pt.selfCategory,
      useOpponent ? "defense" : "offense",
    );
    if (!term) {
      continue;
    }
    const key = positionKey(pt.position);
    const rank = termRank(term);
    if ((map.get(key) ?? 0) < rank) {
      map.set(key, rank);
    }
  }
  return map;
}

/**
 * 最善手後・実手後のサマリを比較し、差分の大きい高カテゴリ点を抽出する（純関数）。
 *
 * - selfGains: 最善手なら育つが実手では作れていない自色の高カテゴリ点
 * - oppRemovals: 実手だと相手に許すが最善手なら消せる相手の高カテゴリ点
 *
 * どちらも言語化可能カテゴリ（`prospectCategoryTerm`）のみ対象。|score| 降順の上位。
 * 実手の座標は除外する（打ち直せば空くので最善手後のサマリには載るが、「その手より
 * 提示手が良い」と言った直後に実手を「狙える点」として挙げると矛盾して聞こえる）。
 */
/**
 * 「反対側のサマリにその点が無い」を差分の根拠にしてよいか。
 *
 * サマリは |スコア| 上位の切り詰めリストなので、リストに無いのは
 * (a) 実際に弱くなった か (b) 他の点に押し出された（順位落ち） のどちらか。
 * リストが上限まで埋まっていて（truncated）、かつその点のスコアが相手側
 * リストの最小値以下なら (b) と区別できないため、断定しない。
 * （M12 の跳び四で自分の点がリストを占拠し、相手の活三が順位落ちしただけ
 * なのに「止められる」と誤って語った 2026-08-02 の実プレイ。）
 */
function absenceIsConclusive(other: ProspectSummary, score: number): boolean {
  if (!other.truncated || other.points.length === 0) {
    return true;
  }
  const minAbs = Math.abs(other.points[other.points.length - 1]?.score ?? 0);
  return Math.abs(score) > minAbs;
}

function analyzeProspectDiff(
  diff: ProspectDiff,
  playedMove: Position,
): {
  selfGains: ProspectMention[];
  oppRemovals: ProspectMention[];
  defenseFirst: boolean;
} {
  const playedKey = positionKey(playedMove);
  const playedSelfRanks = rankMapByPosition(diff.played, false);
  const gains = diff.best.points
    .flatMap((pt) => {
      if (positionKey(pt.position) === playedKey) {
        return [];
      }
      const term = prospectCategoryTerm(pt.selfCategory, "offense");
      if (!term) {
        return [];
      }
      // 実手側が同座標で同等以上の強さを持つなら「育った」とは言えない。
      const playedRank = playedSelfRanks.get(positionKey(pt.position));
      if (playedRank !== undefined && playedRank >= termRank(term)) {
        return [];
      }
      // 実手側リストに無いのが順位落ちの可能性なら断定しない。
      if (
        playedRank === undefined &&
        !absenceIsConclusive(diff.played, pt.score)
      ) {
        return [];
      }
      return [
        { term, coord: formatMove(pt.position), score: Math.abs(pt.score) },
      ];
    })
    .sort((a, b) => b.score - a.score);

  const bestOppRanks = rankMapByPosition(diff.best, true);
  const removals = diff.played.points
    .flatMap((pt) => {
      if (positionKey(pt.position) === playedKey) {
        return [];
      }
      const term = prospectCategoryTerm(pt.opponentCategory, "defense");
      if (!term) {
        return [];
      }
      // 最善手側でも相手に同等以上を許すなら「消せた」とは言えない。
      const bestRank = bestOppRanks.get(positionKey(pt.position));
      if (bestRank !== undefined && bestRank >= termRank(term)) {
        return [];
      }
      // 最善手側リストに無いのが順位落ちの可能性なら断定しない。
      if (bestRank === undefined && !absenceIsConclusive(diff.best, pt.score)) {
        return [];
      }
      return [
        { term, coord: formatMove(pt.position), score: Math.abs(pt.score) },
      ];
    })
    .sort((a, b) => b.score - a.score);

  const selfGains = gains.slice(0, MAX_PROSPECT_GAINS);
  const oppRemovals = removals.slice(0, MAX_PROSPECT_REMOVALS);
  // 消せる点のほうが強ければ受けを主文にする（相手の五・四を止める必須の受けを
  // 「自分の活三が育つ」と攻めの言葉で説明すると手の意味を取り違えさせるため）。
  const topGainRank = selfGains[0] ? termRank(selfGains[0].term) : 0;
  const topRemovalRank = oppRemovals[0] ? termRank(oppRemovals[0].term) : 0;

  return {
    selfGains: selfGains.map(({ term, coord }) => ({ term, coord })),
    oppRemovals: oppRemovals.map(({ term, coord }) => ({ term, coord })),
    defenseFirst: topRemovalRank >= topGainRank && topRemovalRank > 0,
  };
}

/**
 * 詰み木の主手順（`defenses[0]` 連鎖）を平坦化する。先頭 = ルートの攻め手。
 */
function mainLine(node: ForcedWinNode): Position[] {
  const line: Position[] = [node.attackerMove];
  const [first] = node.defenses;
  if (first) {
    line.push(first.defenderMove);
    line.push(...mainLine(first.next));
  }
  return line;
}

/**
 * ボス指示（2026-08-02）: コーチはフブキ専用。対局相手が誰でも常にフブキの
 * 口調で解説する（みこの分岐は削除済み）。
 */
function toCoachCharacter(_character: CharacterType): CoachCharacter {
  return "fubuki";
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
  betterMove: "この手の狙い",
  lostPosition: "分かれ目",
};

/**
 * 手順を番号付きで盤に描くマーク（07 §5）。
 *
 * 実手の cross は「そこは違う」を示すので全ビューで共通に出す。
 */
function buildNumberedMarks(
  positions: readonly Position[],
  playedMove: Position,
): CoachMark[] {
  return [
    ...positions.map((position, i) => ({
      positions: [position],
      markType: "circle" as const,
      label: String(i + 1),
    })),
    { positions: [playedMove], markType: "cross" as const },
  ];
}

/**
 * 攻めの流れビューの仮石（振り返りツールの PV プレビューと同じ表示）。
 *
 * 白黒の実石 + 通し番号で盤に出す（自分の手＝奇数、相手の受け＝偶数）。
 * 自分の手だけを並べると白の応手を無視した計画に見える（2026-08-02 ボス指摘）
 * ため、想定受けも相手色の石として番号付きで見せる。
 */
function buildFlowStones(
  steps: readonly { position: Position; reply?: Position }[],
  playerColor: "black" | "white",
): CoachFlowStone[] {
  const opponent = playerColor === "black" ? "white" : "black";
  const stones: CoachFlowStone[] = [];
  let n = 1;
  for (const step of steps) {
    stones.push({
      position: step.position,
      color: playerColor,
      label: String(n),
    });
    n++;
    if (step.reply) {
      stones.push({ position: step.reply, color: opponent, label: String(n) });
      n++;
    }
  }
  return stones;
}

/** bestMove / 実手 / 手順番号 / 両ミセ標的の盤面マークを組み立てる。 */
function buildMarks(
  intervention: CoachIntervention,
  sequence: Position[] | undefined,
  targets: Position[],
): CoachMark[] {
  // 敗着を特定できない敗勢告知は「ここに打てば」と言える点が無いので
  // マークを出さない（bestMove を丸で示すと打てば助かるように見える）。
  if (
    intervention.category === "lostPosition" &&
    intervention.losingMoveIndex === undefined
  ) {
    return [];
  }
  const marks: CoachMark[] = [
    {
      positions: [intervention.bestMove],
      markType: "circle",
      // 手順があるなら先頭手として番号を振る。
      label: sequence ? "1" : BEST_MOVE_MARK_LABEL,
    },
    { positions: [intervention.playedMove], markType: "cross" },
  ];

  if (sequence) {
    // sequence は [攻め1, 受け1, 攻め2, …] の交互列。相手の受け手まで同じ丸で
    // 並べると「①②③と自分が順に打つ」ように見えるため、自分の攻め手だけに
    // 番号を振る（先頭 = bestMove は上で "1" 済み）。
    const attacks = sequence.filter((_, i) => i % 2 === 0);
    const limit = Math.min(attacks.length, MAX_SEQUENCE_MARKS);
    for (let i = 1; i < limit; i++) {
      const pos = attacks[i];
      if (pos) {
        marks.push({
          positions: [pos],
          markType: "circle",
          label: String(i + 1),
        });
      }
    }
  }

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
 * 介入内容から解説（セリフ列・マーク・手順）を生成する。
 *
 * @param opts betterMove のとき prospect 内訳（`prospectDiff`）を渡すと、空点カテゴリの
 *   差分から深掘り解説を生成する。有意な差分が無い／未指定なら PV ベースにフォールバック。
 */
export function buildExplanation(
  intervention: CoachIntervention,
  character: CharacterType,
  opts?: CoachExplanationOptions,
): CoachExplanation {
  const charKey = toCoachCharacter(character);
  const bestCoord = formatMove(intervention.bestMove);
  const playedCoord = formatMove(intervention.playedMove);

  let sequence: Position[] | undefined = undefined;
  let winTypeLabel = "";
  let threatLabel = "";
  let threatCoords: string[] = [];
  let threatPositions: Position[] = [];
  // lostPosition は「敗着の手番」を 1 始まりで見せる（内部は 0 始まり）。
  const losingMoveNumber = (intervention.losingMoveIndex ?? 0) + 1;
  let targetCoords: string[] = [];
  let pvCoords: string[] = [];
  const attackFlow = opts?.attackFlow ?? [];
  let targetPositions: Position[] = [];
  let prospectGains: ProspectMention[] | undefined = undefined;
  let prospectRemovals: ProspectMention[] | undefined = undefined;
  let prospectDefenseFirst = false;

  switch (intervention.category) {
    case "missedWin":
      winTypeLabel = intervention.forcedWinType
        ? WIN_TYPE_LABEL[intervention.forcedWinType]
        : "詰み";
      if (intervention.forcedWinTree) {
        sequence = mainLine(intervention.forcedWinTree);
      }
      break;
    case "allowedLoss":
      threatLabel = intervention.opponentThreat
        ? THREAT_LABEL[intervention.opponentThreat]
        : "詰み";
      // sequence は [攻撃1, 防御1, 攻撃2, …] の交互列（search/types.ts）。
      // 全部並べると相手が受け手まで打つように読めるので攻め手だけを取る。
      threatPositions = (intervention.opponentThreatSequence ?? [])
        .filter((_, i) => i % 2 === 0)
        .slice(0, MAX_THREAT_MOVES);
      threatCoords = threatPositions.map((p) => formatMove(p));
      break;
    case "missedDoubleMise":
      targetPositions = (intervention.doubleMiseTargets ?? []).slice(0, 2);
      targetCoords = targetPositions.map((p) => formatMove(p));
      break;
    case "betterMove":
      // 自分の手（偶数番目）だけを並べる。相手の受けまで矢印で繋ぐと
      // 「全部自分が打つ」ように読める（2026-08-02 ボス指摘）。
      pvCoords = (intervention.principalVariation ?? [])
        .filter((_, i) => i % 2 === 0)
        .slice(0, MAX_PV_MOVES)
        .map((p) => formatMove(p));
      // prospect 内訳があれば差分を語る（有意な差分が無ければ PV へフォールバック）。
      if (opts?.prospectDiff) {
        const analysis = analyzeProspectDiff(
          opts.prospectDiff,
          intervention.playedMove,
        );
        if (analysis.selfGains.length > 0 || analysis.oppRemovals.length > 0) {
          prospectGains = analysis.selfGains;
          prospectRemovals = analysis.oppRemovals;
          prospectDefenseFirst = analysis.defenseFirst;
        }
      }
      break;
    default:
      break;
  }

  const ctx: CoachDialogueContext = {
    bestCoord,
    playedCoord,
    winTypeLabel,
    threatLabel,
    threatCoords,
    targetCoords,
    pvCoords,
    attackFlow: attackFlow.map((step) => ({
      coord: formatMove(step.position),
      shape: step.shape,
    })),
    scoreDiff: intervention.scoreDiff,
    hasSequence: sequence !== undefined,
    hasLosingMove: intervention.losingMoveIndex !== undefined,
    losingMoveNumber,
    losingMoveNearBest: intervention.losingMoveNearBest ?? false,
    losingMoveWasSuggested: intervention.losingMoveWasSuggested ?? false,
    playedWasSuggested: opts?.playedWasSuggested ?? false,
    prospectGains,
    prospectRemovals,
    prospectDefenseFirst,
  };

  // この解説が「自分がこれから打つ手」として名指しする座標。
  // 次の手番で同じ点が指摘対象になったときの一言（playedWasSuggested）用。
  const mentionedTargets = [
    ...new Set([
      // PV の自分の手（偶数番目。奇数番目は相手の受け）。
      ...(intervention.principalVariation ?? [])
        .slice(0, MAX_PV_MOVES)
        .filter((_, i) => i % 2 === 0)
        .map((p) => formatMove(p)),
      ...attackFlow.map((step) => formatMove(step.position)),
      ...(prospectGains ?? []).map((m) => m.coord),
      ...targetCoords,
    ]),
  ];

  const baseMessages = buildDialogueMessages(
    intervention.category,
    charKey,
    ctx,
  );
  const [leadMessage, ...detailMessages] = baseMessages;
  const baseMarks = buildMarks(intervention, sequence, targetPositions);

  const views: CoachExplanationView[] = [];

  // 既定ビュー（この手の狙い / 受け方 / 勝ち筋…）。
  // betterMove で prospect が語れず攻めの流れがあるときは、PV 座標を並べるだけの
  // 既定ビューは流れビューと役割が重なるので作らない。
  const hasProspect =
    (prospectGains?.length ?? 0) > 0 || (prospectRemovals?.length ?? 0) > 0;
  const skipAim =
    intervention.category === "betterMove" &&
    !hasProspect &&
    attackFlow.length > 0;
  if (!skipAim) {
    views.push({
      id: "aim",
      label: DEFAULT_VIEW_LABEL[intervention.category],
      messages: detailMessages,
      marks: baseMarks,
    });
  }

  // 「攻めの流れ」ビュー: 数手先の筋を盤の番号で見せる（06, 07）。
  if (intervention.category === "betterMove" && attackFlow.length > 0) {
    views.push({
      id: "flow",
      label: "攻めの流れ",
      messages: buildFlowViewMessages(
        charKey,
        attackFlow.map((step) => ({
          coord: formatMove(step.position),
          shape: step.shape,
        })),
        attackFlow.some((step) => step.reply !== undefined),
      ),
      // 起点（提示手）に青丸。手順そのものは仮石で見せる。
      marks: attackFlow[0]
        ? [{ positions: [attackFlow[0].position], markType: "circle" }]
        : [],
      stones: buildFlowStones(attackFlow, opts?.playerColor ?? "black"),
    });
  }

  // 「相手の攻め」ビュー: 相手がどう攻めてくるかを盤の番号で見せる（07 §5）。
  if (intervention.category === "allowedLoss" && threatPositions.length > 0) {
    views.push({
      id: "threat",
      label: "相手の攻め",
      messages: [
        buildThreatViewMessage(
          charKey,
          threatLabel,
          threatPositions.map((p) => formatMove(p)),
        ),
      ],
      marks: buildNumberedMarks(threatPositions, intervention.playedMove),
    });
  }

  return {
    lead: leadMessage ?? { text: "", emotion: 0 },
    views,
    sequence,
    mentionedTargets,
  };
}
