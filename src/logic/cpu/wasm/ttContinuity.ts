/**
 * 置換表（TT）を手をまたいで残してよいかの判定。
 *
 * 前回の探索の続きの局面（同じ色・同じ設定で、前の局面の石をすべて含み、ちょうど 2 手
 * 進んだ局面）なら前回の探索結果を再利用できる。それ以外（初回・待った・新しい対局・
 * 設定の変更）はクリアする。
 *
 * 現在は commit-bench の `--keep-tt-a/b` だけが使う。2026-12-14 の固定ノード 300 局では
 * 中立（−3.5 Elo [−38.6, +31.6]）で、対局 CPU には適用していない
 * （docs/plans/cpu-cleanup-and-strength-2026-12-14.md）。
 *
 * TT のスコアは探索の根の手番から見た値なので、色が変わったら必ずクリアする。
 */

import type { BoardState, StoneColor } from "@/types/game";

interface Snapshot {
  board: StoneColor[][];
  stones: number;
  color: "black" | "white";
  tag: string;
}

function countStones(board: BoardState): number {
  let n = 0;
  for (const row of board) {
    for (const cell of row) {
      if (cell !== null) {
        n++;
      }
    }
  }
  return n;
}

function containsAll(prev: BoardState, next: BoardState): boolean {
  for (let r = 0; r < prev.length; r++) {
    const prevRow = prev[r];
    const nextRow = next[r];
    if (!prevRow || !nextRow) {
      return false;
    }
    for (let c = 0; c < prevRow.length; c++) {
      const cell = prevRow[c];
      if (cell !== null && nextRow[c] !== cell) {
        return false;
      }
    }
  }
  return true;
}

export class TTContinuity {
  private prev: Snapshot | null = null;

  /**
   * 今回の探索が前回の探索の続きか（true なら TT を残してよい）。今回の局面を記録する。
   *
   * @param tag 探索設定の識別子（難易度など）。違えば続きとみなさない
   */
  next(board: BoardState, color: "black" | "white", tag: string): boolean {
    const stones = countStones(board);
    const { prev } = this;
    const continues =
      prev !== null &&
      prev.color === color &&
      prev.tag === tag &&
      stones === prev.stones + 2 &&
      containsAll(prev.board, board);
    this.prev = {
      board: board.map((row) => [...row]),
      stones,
      color,
      tag,
    };
    return continues;
  }

  /** 記録を捨てる（次の探索は必ずクリアから）。 */
  reset(): void {
    this.prev = null;
  }
}
