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
  CoachIntervention,
  CoachMark,
} from "@/types/coach";
import type { Position } from "@/types/game";
import type {
  ForcedLossType,
  ForcedWinNode,
  ForcedWinType,
} from "@/types/review";

import { formatMove } from "@/logic/gameRecordParser";

import {
  buildDialogueMessages,
  type CoachCharacter,
  type CoachDialogueContext,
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

/** 盤に出す手順マークの上限（見づらさ回避） */
const MAX_SEQUENCE_MARKS = 6;

/** betterMove の予想手順で示す手数の上限 */
const MAX_PV_MOVES = 4;

/** 両ミセ標的のラベル */
const TARGET_LABELS = ["A", "B"];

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

/** narration は指導役にならないため fubuki を既定にする。 */
function toCoachCharacter(character: CharacterType): CoachCharacter {
  return character === "miko" ? "miko" : "fubuki";
}

/** bestMove / 実手 / 手順番号 / 両ミセ標的の盤面マークを組み立てる。 */
function buildMarks(
  intervention: CoachIntervention,
  sequence: Position[] | undefined,
  targets: Position[],
): CoachMark[] {
  const marks: CoachMark[] = [
    {
      positions: [intervention.bestMove],
      markType: "circle",
      // 手順があるなら先頭手として番号を振る。
      label: sequence ? "1" : "ここ！",
    },
    { positions: [intervention.playedMove], markType: "cross" },
  ];

  if (sequence) {
    const limit = Math.min(sequence.length, MAX_SEQUENCE_MARKS);
    for (let i = 1; i < limit; i++) {
      const pos = sequence[i];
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
 * @param opts Phase 4 で prospect 内訳を受け取り betterMove を深掘りする拡張点。今回は未使用。
 */
export function buildExplanation(
  intervention: CoachIntervention,
  character: CharacterType,
  _opts?: CoachExplanationOptions,
): CoachExplanation {
  const charKey = toCoachCharacter(character);
  const bestCoord = formatMove(intervention.bestMove);
  const playedCoord = formatMove(intervention.playedMove);

  let sequence: Position[] | undefined = undefined;
  let winTypeLabel = "";
  let threatLabel = "";
  let targetCoords: string[] = [];
  let pvCoords: string[] = [];
  let targetPositions: Position[] = [];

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
      break;
    case "missedDoubleMise":
      targetPositions = (intervention.doubleMiseTargets ?? []).slice(0, 2);
      targetCoords = targetPositions.map((p) => formatMove(p));
      break;
    case "betterMove":
      pvCoords = (intervention.principalVariation ?? [])
        .slice(0, MAX_PV_MOVES)
        .map((p) => formatMove(p));
      break;
    default:
      break;
  }

  const ctx: CoachDialogueContext = {
    bestCoord,
    playedCoord,
    winTypeLabel,
    threatLabel,
    targetCoords,
    pvCoords,
    scoreDiff: intervention.scoreDiff,
    hasSequence: sequence !== undefined,
  };

  const messages = buildDialogueMessages(intervention.category, charKey, ctx);
  const marks = buildMarks(intervention, sequence, targetPositions);

  return { messages, marks, sequence };
}
