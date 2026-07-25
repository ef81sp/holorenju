/**
 * coachImmediateWin（五の見逃し即時チェック）のテスト
 */

import { describe, expect, test } from "vitest";

import type { BoardState, StoneColor } from "@/types/game";

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { findImmediateWin, findMissedImmediateWin } from "./coachImmediateWin";

/** 棋譜から盤面を作る（黒=奇数手、白=偶数手）。 */
function boardOf(record: string): BoardState {
  return createBoardFromRecord(record).board;
}

const BLACK: StoneColor = "black";

describe("findImmediateWin", () => {
  test("四が伸びる空点を五の点として返す", () => {
    // 黒 H8-H9-H10-H11 の縦四（白は無関係な位置）。H12 で五。
    const board = boardOf("H8 A1 H9 A2 H10 A3 H11 A4");
    expect(findImmediateWin(board, BLACK)).toEqual({ row: 3, col: 7 }); // H12
  });

  test("五の点が無ければ null", () => {
    const board = boardOf("H8 A1 H9 A2 H10 A3");
    expect(findImmediateWin(board, BLACK)).toBeNull();
  });

  test("盤面を破壊しない", () => {
    const board = boardOf("H8 A1 H9 A2 H10 A3 H11 A4");
    const before = JSON.stringify(board);
    findImmediateWin(board, BLACK);
    expect(JSON.stringify(board)).toBe(before);
  });
});

describe("findMissedImmediateWin", () => {
  const board = boardOf("H8 A1 H9 A2 H10 A3 H11 A4");
  const winPoint = { row: 3, col: 7 }; // H12

  test("五の点を外した手は見逃しとして検出する", () => {
    expect(findMissedImmediateWin(board, BLACK, { row: 14, col: 1 })).toEqual(
      winPoint,
    );
  });

  test("五の点そのものを打っていれば見逃しではない", () => {
    expect(findMissedImmediateWin(board, BLACK, winPoint)).toBeNull();
  });

  test("そもそも五の点が無ければ null", () => {
    const quiet = boardOf("H8 A1 H9 A2");
    expect(findMissedImmediateWin(quiet, BLACK, { row: 5, col: 5 })).toBeNull();
  });
});
