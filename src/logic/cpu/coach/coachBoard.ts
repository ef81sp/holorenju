/**
 * 指導対局の評価で使う盤の補助（石を仮に置く・五の点・四を止める点）。
 *
 * 四かどうかは「打てば五になる空点があるか」で見る（`fivePoints`）。止める点の
 * 座標が要るので、有無だけを返す `hasOwnFour`（脅威の検出）とは別に持つ。
 */

import type { BoardState, Position } from "@/types/game";

import { checkWin } from "@/logic/renjuRules";

import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";

export type Color = "black" | "white";

export function opponentOf(color: Color): Color {
  return color === "black" ? "white" : "black";
}

/** `position` に `color` の石を置いた状態で `fn` を実行し、必ず元に戻す。 */
export function withStone<T>(
  board: BoardState,
  position: Position,
  color: Color,
  fn: () => T,
): T {
  const row = board[position.row];
  if (!row) {
    throw new Error(`盤外の座標: ${position.row},${position.col}`);
  }
  const before = row[position.col] ?? null;
  row[position.col] = color;
  try {
    return fn();
  } finally {
    row[position.col] = before;
  }
}

/** `position` の石を外した状態で `fn` を実行し、必ず元に戻す。 */
export function withoutStone<T>(
  board: BoardState,
  position: Position,
  fn: () => T,
): T {
  const row = board[position.row];
  if (!row) {
    throw new Error(`盤外の座標: ${position.row},${position.col}`);
  }
  const before = row[position.col] ?? null;
  row[position.col] = null;
  try {
    return fn();
  } finally {
    row[position.col] = before;
  }
}

export function emptyPoints(board: BoardState): Position[] {
  const points: Position[] = [];
  for (const [row, line] of board.entries()) {
    for (const [col, cell] of line.entries()) {
      if (cell === null) {
        points.push({ row, col });
      }
    }
  }
  return points;
}

/** `color` が打てば五になる空点（黒の長連は五でないので含まない）。 */
export function fivePoints(board: BoardState, color: Color): Position[] {
  return emptyPoints(board).filter((point) =>
    withStone(board, point, color, () => checkWin(board, point, color)),
  );
}

/**
 * `color` の四に対して、相手が止める点。
 *
 * - none: 四が無い
 * - unstoppable: 五の点が 2 つ以上、または止める点が相手（黒）の禁手
 * - block: 相手はこの 1 点に止めるしかない
 */
export type FourBlock =
  | { kind: "none" }
  | { kind: "unstoppable" }
  | { kind: "block"; block: Position };

export function fourBlock(board: BoardState, color: Color): FourBlock {
  const fives = fivePoints(board, color);
  const [block] = fives;
  if (!block) {
    return { kind: "none" };
  }
  if (
    fives.length > 1 ||
    (opponentOf(color) === "black" &&
      isForbiddenForBlack(board, block.row, block.col))
  ) {
    return { kind: "unstoppable" };
  }
  return { kind: "block", block };
}

/** 打てば四になる手と、その四に対する相手の止め。 */
export interface FourMove {
  point: Position;
  four: Exclude<FourBlock, { kind: "none" }>;
}

/**
 * `color` が打てば四になる手（反撃の四の候補）。黒の禁手の点は除く。
 * 指導対局の反撃の四の検査と、序盤即詰み問題の手順の焼き込みで使う。
 */
export function fourMoves(board: BoardState, color: Color): FourMove[] {
  const moves: FourMove[] = [];
  for (const point of emptyPoints(board)) {
    if (color === "black" && isForbiddenForBlack(board, point.row, point.col)) {
      continue;
    }
    const four = withStone(board, point, color, () => fourBlock(board, color));
    if (four.kind !== "none") {
      moves.push({ point, four });
    }
  }
  return moves;
}
