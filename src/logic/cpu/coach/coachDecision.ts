/**
 * 指導対局モードの介入判定（純関数）
 *
 * docs/coach-mode/08-forced-win-only.md §2。
 *
 * 入力は詰み探索だけの評価（`coachEval.executeCoachEval`）が返す事実の列。この関数は
 * 「事実 → 介入要否・カテゴリ」への写像だけを行い、探索も盤面の操作もしない。
 */

import type { CoachEvalResult, CoachIntervention } from "@/types/coach";
import type { Position } from "@/types/game";

/**
 * 詰み探索だけの評価（`coachEval`）から介入カテゴリを決める（docs/coach-mode/08 §2）。
 *
 * 入力は事実の列で、ここでは探索も盤面の操作もしない。自分の詰みがあるとき評価は
 * 相手の詰みを調べないので、見逃し（missedWin / missedDoubleMise）と allowedLoss が
 * 同時に成立することは無い。
 */
export function decideIntervention(
  result: CoachEvalResult,
  playedMove: Position,
): CoachIntervention | null {
  const { ownWin, opponentWin, safeDefense } = result;

  if (ownWin) {
    if (result.playedWins) {
      return null;
    }
    const base = { bestMove: ownWin.firstMove, playedMove };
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
      category: "allowedLoss",
      opponentThreat: opponentWin.type,
      opponentThreatSequence: opponentWin.sequence,
    };
  }

  return null;
}
