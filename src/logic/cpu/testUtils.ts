/**
 * CPUテスト用ユーティリティ
 */

import type { BoardState, StoneColor } from "@/types/game";

/**
 * テスト用の盤面にパターンを配置するヘルパー
 *
 * @param board 盤面（変更される）
 * @param stones 配置する石の配列
 */
export function placeStonesOnBoard(
  board: BoardState,
  stones: { row: number; col: number; color: StoneColor }[],
): void {
  for (const stone of stones) {
    const row = board[stone.row];
    if (row) {
      row[stone.col] = stone.color;
    }
  }
}
