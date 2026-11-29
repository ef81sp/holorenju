/**
 * 自分の詰みが、相手の反撃の四で崩れないかの検査（docs/coach-mode/08 §3.1）
 *
 * 詰み探索（追い詰め・ミセ手からの四追い）は、三やミセ手に対する相手の受けとして
 * 「その脅威を止める点」しか読まない。相手が別の場所で四を打ち、こちらに止めさせて
 * から受ける手順（反撃の四）は読まないので、四の石が要点を埋める局面を詰みと誤る
 * （実対局 2026-11-29: 白 D6 のミセ手に、黒 D7 の四が白の四三の点を埋める）。
 *
 * 指導対局では、誤った「勝ちがあった」は見逃しより害が大きい。初手が四でない詰みは、
 * 相手の反撃の四を 1 つずつ打たせ、こちらが止めた後の盤でまだ詰みが残るかを確かめる。
 * 残らない、または時間内に確かめ切れないなら、詰みとは扱わない（介入しない側に倒す）。
 *
 * 見るのは反撃の四 1 回ぶんだけ。四を続けて打つ反撃までは追わない。
 */

import type { BoardState, Position } from "@/types/game";

import { checkWin } from "@/logic/renjuRules";

import type { WasmSearchEngine } from "../wasm/searchEngine";

import { isSamePosition } from "../core/boardUtils";
import { findPlayedForcedWin } from "../review/evaluatePlayedMove";
import { detectForcedWin } from "../review/forcedWinDetection";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import {
  type Color,
  emptyPoints,
  fivePoints,
  fourBlock,
  opponentOf,
  withStone,
  withoutStone,
} from "./coachBoard";
import {
  COACH_COUNTER_FOUR_BUDGET_MS,
  COACH_COUNTER_FOUR_LIMITS,
  COACH_COUNTER_FOUR_PLAYED_LIMITS,
} from "./coachEvalLimits";

/**
 * `firstMove` から始まる詰みが、相手の反撃の四で崩れる（または確かめ切れない）か。
 *
 * @param board 着手前の盤面（探索中に一時的に石を置くが、戻して返す）
 * @param budgetMs 検査の予算（テストで時間切れを避けるために変えられる）
 */
export function isBrokenByCounterFour(
  board: BoardState,
  firstMove: Position,
  color: Color,
  engine: WasmSearchEngine,
  budgetMs = COACH_COUNTER_FOUR_BUDGET_MS,
): boolean {
  const opponent = opponentOf(color);
  const deadline = performance.now() + budgetMs;

  return withStone(board, firstMove, color, () => {
    // 五は四に優先する: 初手が五ならそこで勝ち。相手に止まっていない四が残って
    // いれば詰みではない。初手が四なら、相手は止めるしかない（反撃の四を打つ暇が無い）。
    if (checkWin(board, firstMove, color)) {
      return false;
    }
    if (fivePoints(board, opponent).length > 0) {
      return true;
    }
    if (fivePoints(board, color).length > 0) {
      return false;
    }
    for (const counter of emptyPoints(board)) {
      if (
        opponent === "black" &&
        isForbiddenForBlack(board, counter.row, counter.col)
      ) {
        continue;
      }
      const broken = withStone(board, counter, opponent, () => {
        const four = fourBlock(board, opponent);
        if (four.kind === "none") {
          return false; // 四にならない手
        }
        if (performance.now() >= deadline) {
          return true; // 確かめ切れない
        }
        if (four.kind === "unstoppable") {
          return true;
        }
        const { block } = four;
        // 四を止めた後の盤で、まだ詰みが残るか（初手の石は外して、自分の手番として読む）。
        return withStone(board, block, color, () => {
          if (checkWin(board, block, color)) {
            return false;
          }
          // 見つかった詰みの初手が提示手と同じことまで確かめる。別の手の詰みでは、
          // 提示手を打った実際の盤（相手の手番）で詰みが残るとは言えない。
          return withoutStone(board, firstMove, () => {
            const { forcedWin, doubleMiseMoves } = detectForcedWin(
              board,
              color,
              false,
              false,
              engine,
              COACH_COUNTER_FOUR_LIMITS,
            );
            if (
              (forcedWin !== null &&
                isSamePosition(forcedWin.firstMove, firstMove)) ||
              doubleMiseMoves.some((move) => isSamePosition(move, firstMove))
            ) {
              return false;
            }
            // 詰みが無ければ崩れている。別の初手の詰みが見つかったときは、探索が
            // 選んだ初手が違うだけのことが多いので、提示手が詰みの手かを確かめる。
            const stillWins =
              forcedWin !== null &&
              findPlayedForcedWin(
                board,
                color,
                firstMove,
                engine,
                COACH_COUNTER_FOUR_PLAYED_LIMITS,
              ).wins;
            return !stillWins;
          });
        });
      });
      if (broken) {
        return true;
      }
    }
    return false;
  });
}
