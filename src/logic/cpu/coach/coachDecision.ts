/**
 * 指導対局モードの介入判定（純関数）
 *
 * docs/coach-mode/08-forced-win-only.md §2。
 *
 * 優先度は missedFive（`decideMissedFive`。探索前の即時判定）→ 評価の結果による
 * 判定（`decideIntervention`）。後者の入力は詰み探索だけの評価
 * （`coachEval.executeCoachEval`）が返す事実の列で、探索も盤面の操作もしない。
 */

import type { CoachEvalResult, CoachIntervention } from "@/types/coach";
import type { BoardState, Position } from "@/types/game";

import { findMissedImmediateWin } from "../core/immediateWin";

/**
 * 五の見逃し（探索前の即時判定）。
 *
 * 五の点は盤 1 枚の全走査で分かるので、評価（worker）を待たずに決める。一番
 * わかりやすい「そこに打てば五だった」を、評価の所要時間に左右させない。
 * 優先度は最上位: これが成立したら評価の結果は見ない。
 *
 * @param boardBeforeMove 実手を打つ前の盤面
 */
export function decideMissedFive(
  boardBeforeMove: BoardState,
  color: "black" | "white",
  playedMove: Position,
): CoachIntervention | null {
  const winPoint = findMissedImmediateWin(boardBeforeMove, color, playedMove);
  return winPoint
    ? { category: "missedFive", bestMove: winPoint, playedMove }
    : null;
}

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
      ownOpenFour: ownWin.openFour,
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
      opponentThreatTree: opponentWin.tree,
      opponentImmediateFive: opponentWin.immediateFive,
      opponentOpenFour: opponentWin.openFour,
      opponentNori: opponentWin.nori,
    };
  }

  return null;
}
