/**
 * 出題局面までの棋譜から、実戦では打たない手（不自然な手）を見つける
 *
 * 採掘は序盤の上位の手の列挙なので、盤の離れた所に打つ手や、連と関係の無い手が
 * 混じる。そうした手を含む局面は、実戦的な問題にならないので出題しない
 * （ボス指示 2026-12-03。docs/plans/early-mate-problems-2026-12-02.md の決定事項 16）。
 *
 * 不自然な手（4 手目以降。1〜3 手目は珠形なので調べない）:
 *   1. 打つ前の盤のどの石からも 3 路以上離れている（縦・横・斜めの差の大きいほうで測る）
 *   2. どの石とも接しておらず、縦横斜めの線上 2 路以内（間は空点）に、
 *      自分の石も、相手の二（自分の石の無い 5 路の並びにある相手の 2 石以上）も無い
 *
 * 1 に当たらず石とも接しない手は、最寄りの石がちょうど 2 路先にある。2 はその手だけを
 * 線の上で調べる。石の並びだけで決まるので、禁手や四・三の判定は使わない。
 */
import type { BoardState, StoneColor } from "@/types/game";

import { BOARD_SIZE } from "@/constants/board";
import { isNearExistingStone } from "@/logic/cpu/moveGenerator";
import { parseMove } from "@/logic/gameRecordParser";
import { createEmptyBoard, DIRECTIONS } from "@/logic/renjuRules/core";

type Stone = Exclude<StoneColor, null>;

/** 珠形（1〜3 手目）。調べない。 */
const JUSHU_MOVES = 3;
/** 連を作る・止めると見なす、線上の距離（路）の上限。これより遠い手は、それだけで不自然。 */
const NEAR = 2;
const WINDOW = 5;

/** 棋譜のうち、不自然な手の手数（1 始まり）を返す。 */
export function unnaturalMoves(moves: string): number[] {
  const board = createEmptyBoard();
  const found: number[] = [];
  for (const [index, text] of moves.trim().split(/\s+/).entries()) {
    const { row, col } = parseMove(text);
    const me: Stone = index % 2 === 0 ? "black" : "white";
    if (index >= JUSHU_MOVES && isUnnatural(board, row, col, me)) {
      found.push(index + 1);
    }
    const cells = board[row];
    if (cells) {
      cells[col] = me;
    }
  }
  return found;
}

function isUnnatural(
  board: BoardState,
  row: number,
  col: number,
  me: Stone,
): boolean {
  // 石と接する手は、連と関係が無くても実戦で打つ
  if (isNearExistingStone(board, row, col, 1)) {
    return false;
  }
  if (!isNearExistingStone(board, row, col, NEAR)) {
    return true;
  }
  const opponent: Stone = me === "black" ? "white" : "black";
  return !DIRECTIONS.some(({ dr, dc }) => {
    const nearest = nearestOnLine(board, row, col, dr, dc);
    return (
      nearest !== null &&
      (nearest.stone === me ||
        blocksTwo(board, row, col, dr, dc, nearest.step, opponent))
    );
  });
}

/** 盤の点（盤外は "out"）。 */
function cellAt(
  board: BoardState,
  row: number,
  col: number,
): StoneColor | "out" {
  return row < 0 || col < 0 || row >= BOARD_SIZE || col >= BOARD_SIZE
    ? "out"
    : (board[row]?.[col] ?? null);
}

/** 線上 NEAR 路以内で、間が空点の最初の石（無ければ null）。 */
function nearestOnLine(
  board: BoardState,
  row: number,
  col: number,
  dr: number,
  dc: number,
): { stone: Stone; step: number } | null {
  for (let step = 1; step <= NEAR; step++) {
    const cell = cellAt(board, row + dr * step, col + dc * step);
    if (cell === "out") {
      return null;
    }
    if (cell !== null) {
      return { stone: cell, step };
    }
  }
  return null;
}

/**
 * 打った点と、線上 step 路先の相手の石を、ともに含む 5 路の並びのうち、
 * 盤内で自分の石が無く、相手の石が 2 つ以上あるものがあるか。
 */
function blocksTwo(
  board: BoardState,
  row: number,
  col: number,
  dr: number,
  dc: number,
  step: number,
  opponent: Stone,
): boolean {
  for (let start = step - (WINDOW - 1); start <= 0; start++) {
    let opponents = 0;
    let clean = true;
    for (let i = start; i < start + WINDOW && clean; i++) {
      if (i === 0) {
        continue;
      }
      const cell = cellAt(board, row + dr * i, col + dc * i);
      if (cell === opponent) {
        opponents++;
      } else if (cell !== null) {
        clean = false;
      }
    }
    if (clean && opponents >= 2) {
      return true;
    }
  }
  return false;
}
