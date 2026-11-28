/**
 * 指導対局モードの介入判定（純関数）
 *
 * docs/coach-mode/01-phase1-evaluator.md §2.4。
 *
 * 入力は `reviewLogic.buildEvaluatedMove` を通した補正済み `EvaluatedMove`
 * （被詰みを許す候補を除外して bestMove を再計算済み・品質分類済み）である前提。
 * 生の `FullEvalResult` から判定を再実装しない（reviewLogic.ts が SSoT）。
 * この関数は「補正済み評価 → 介入要否・カテゴリ」への写像だけを行う。
 */

import type {
  CoachDecisionContext,
  CoachEvalResult,
  CoachIntervention,
} from "@/types/coach";
import type { Position } from "@/types/game";
import type { EvaluatedMove } from "@/types/review";

import { PATTERN_SCORES } from "@/logic/cpu/evaluation/patternScores";
import { allCandidatesLose } from "@/logic/reviewLogic";

function isSamePosition(
  a: { row: number; col: number },
  b: { row: number; col: number },
): boolean {
  return a.row === b.row && a.col === b.col;
}

/** 実手自体が勝ち（勝った手に説教しない） */
function isPlayedWinning(move: EvaluatedMove): boolean {
  return move.playedScore >= PATTERN_SCORES.FIVE;
}

/**
 * 補正済み評価から介入カテゴリを決める。
 *
 * 介入しない条件を先に弾き、残りを優先度順（missedWin → allowedLoss →
 * missedDoubleMise → betterMove）に判定する。複数該当時は最上位のみ。
 */
export function decideIntervention(
  move: EvaluatedMove,
  context: CoachDecisionContext = {},
): CoachIntervention | null {
  // ── 介入しない条件 ──────────────────────────────
  // 着手前から被詰みが確定している（どう打っても負け。介入すると打ち直しの
  // 無限ループになり、それを消す受けも存在しない）。
  if (allCandidatesLose(move)) {
    return null;
  }
  // 実手自体が勝ち。
  if (isPlayedWinning(move)) {
    return null;
  }
  // 実手が補正後 bestMove と一致（= 最善を打っている）。
  if (isSamePosition(move.position, move.bestMove)) {
    return null;
  }

  const base = {
    bestMove: move.bestMove,
    playedMove: move.position,
    scoreDiff: move.scoreDiff,
  } as const;

  // ── 1. missedWin（最高）: 四追い/追い詰めの詰み逃し ──
  // double-mise は専用の missedDoubleMise で扱うため除外する（両者は優先度が
  // 異なるカテゴリのため。01 §2.4 の表を参照）。
  if (
    move.forcedWinType &&
    move.forcedWinType !== "double-mise" &&
    move.scoreDiff > 0
  ) {
    return {
      ...base,
      category: "missedWin",
      forcedWinType: move.forcedWinType,
      forcedWinTree: move.forcedWinTree,
    };
  }

  // ── 2. allowedLoss（最高）: 実手で相手に詰みが生じ、回避可能だった ──
  // 初期リリースは VCF/両ミセVCF 被詰みのみ対象（VCT 被詰みは fullEval では
  // needsVCTCheck 止まりで確定しないため。01 §2.4 の割り切り）。
  // allCandidatesLose を上で弾いているため、ここに来る時点で安全な代替手が
  // 存在する（= 回避可能だった）。
  if (move.forcedLossType) {
    return {
      ...base,
      category: "allowedLoss",
      opponentThreat: move.forcedLossType,
      opponentThreatSequence: move.forcedLossSequence,
    };
  }

  // ── 3. missedDoubleMise（高）: 両ミセ見逃し ──
  if (move.missedDoubleMise?.length) {
    return {
      ...base,
      category: "missedDoubleMise",
      doubleMiseTargets: move.doubleMiseTargets,
    };
  }

  // ── 4. betterMove（通常）: quality が inaccuracy 以上 ──
  // しきい値の再実装をせず reviewLogic の品質分類（SSoT）に従う。
  // ボス方針（2026-07-20）: 最善以外は全部指摘してよい。ただし good 域
  // （scoreDiff < 150）は探索ノイズと区別できず「本当に良い」と保証できない
  // ため同等扱いとし介入しない。inaccuracy 帯の介入は context で無効化可能。
  const interveneAsBetter =
    move.quality === "mistake" ||
    move.quality === "blunder" ||
    ((context.interveneOnInaccuracy ?? true) && move.quality === "inaccuracy");
  if (interveneAsBetter) {
    // 最善手の予想手順を解説用に引き継ぐ（bestMove に対応する候補の PV）。
    const bestCandidate = move.candidates.find((c) =>
      isSamePosition(c.position, move.bestMove),
    );
    return {
      ...base,
      category: "betterMove",
      principalVariation: bestCandidate?.principalVariation,
    };
  }

  return null;
}

/**
 * 詰み探索だけの評価（`coachEval`）から介入カテゴリを決める（docs/coach-mode/08 §2）。
 *
 * 入力は事実の列で、ここでは探索も盤面の操作もしない。自分の詰みがあるとき評価は
 * 相手の詰みを調べないので、見逃し（missedWin / missedDoubleMise）と allowedLoss が
 * 同時に成立することは無い。
 */
export function decideFromCoachEval(
  result: CoachEvalResult,
  playedMove: Position,
): CoachIntervention | null {
  const { ownWin, opponentWin, safeDefense } = result;

  if (ownWin) {
    if (result.playedWins) {
      return null;
    }
    const base = { bestMove: ownWin.firstMove, playedMove, scoreDiff: 0 };
    if (ownWin.type === "double-mise") {
      return {
        ...base,
        category: "missedDoubleMise",
        forcedWinTree: ownWin.tree,
        doubleMiseTargets: ownWin.doubleMiseTargets,
      };
    }
    return {
      ...base,
      category: "missedWin",
      forcedWinType: ownWin.type,
      forcedWinTree: ownWin.tree,
    };
  }

  // 検査を通った受けが無いときは介入しない: 受けが無い（着手前から負け）か、
  // 見つけられなかったかで、どちらも「ここに受ければ消せた」とは言えない。
  if (opponentWin && safeDefense) {
    return {
      bestMove: safeDefense,
      playedMove,
      scoreDiff: 0,
      category: "allowedLoss",
      opponentThreat: opponentWin.type,
      opponentThreatSequence: opponentWin.sequence,
    };
  }

  return null;
}
