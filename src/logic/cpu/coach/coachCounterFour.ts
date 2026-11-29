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

import { detectForcedWin } from "../review/forcedWinDetection";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import {
  COACH_COUNTER_FOUR_BUDGET_MS,
  COACH_COUNTER_FOUR_LIMITS,
} from "./coachEvalLimits";

type Color = "black" | "white";

function opponentOf(color: Color): Color {
  return color === "black" ? "white" : "black";
}

function emptyPoints(board: BoardState): Position[] {
  const points: Position[] = [];
  for (let row = 0; row < board.length; row++) {
    for (let col = 0; col < (board[row]?.length ?? 0); col++) {
      if (board[row]?.[col] === null) {
        points.push({ row, col });
      }
    }
  }
  return points;
}

function withStone<T>(
  board: BoardState,
  position: Position,
  color: Color,
  run: () => T,
): T {
  const line = board[position.row]!;
  line[position.col] = color;
  try {
    return run();
  } finally {
    line[position.col] = null;
  }
}

/** `color` が打てば五になる空点（黒は禁手の点を除く。五は禁手に優先するので長連だけ外れる）。 */
export function fivePoints(board: BoardState, color: Color): Position[] {
  return emptyPoints(board).filter((point) =>
    withStone(board, point, color, () => checkWin(board, point, color)),
  );
}

/**
 * `firstMove` から始まる詰みが、相手の反撃の四で崩れる（または確かめ切れない）か。
 *
 * @param board 着手前の盤面（探索中に一時的に石を置くが、戻して返す）
 */
export function isBrokenByCounterFour(
  board: BoardState,
  firstMove: Position,
  color: Color,
  engine: WasmSearchEngine,
): boolean {
  const opponent = opponentOf(color);
  const deadline = performance.now() + COACH_COUNTER_FOUR_BUDGET_MS;

  return withStone(board, firstMove, color, () => {
    // 初手が五ならそこで勝ち。四なら、相手は止めるしかない（反撃の四を打つ暇が無い）。
    if (
      checkWin(board, firstMove, color) ||
      fivePoints(board, color).length > 0
    ) {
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
        const blocks = fivePoints(board, opponent);
        if (blocks.length === 0) {
          return false; // 四にならない手
        }
        if (performance.now() >= deadline) {
          return true; // 確かめ切れない
        }
        const [block] = blocks;
        if (
          blocks.length > 1 ||
          !block ||
          (color === "black" &&
            isForbiddenForBlack(board, block.row, block.col))
        ) {
          return true; // 止められない四
        }
        // 四を止めた後の盤で、まだ詰みが残るか（初手の石は外して、自分の手番として読む）。
        return withStone(board, block, color, () => {
          if (checkWin(board, block, color)) {
            return false;
          }
          board[firstMove.row]![firstMove.col] = null;
          try {
            return !detectForcedWin(
              board,
              color,
              false,
              false,
              engine,
              COACH_COUNTER_FOUR_LIMITS,
            ).forcedWin;
          } finally {
            board[firstMove.row]![firstMove.col] = color;
          }
        });
      });
      if (broken) {
        return true;
      }
    }
    return false;
  });
}
