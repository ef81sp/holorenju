/**
 * coachPlayedAssessment（実手の対比評価）のテスト
 *
 * 形の判定・相手脅威検出は Zig/WASM（threatAdapter）に委ねているので wasm テスト扱い
 * （coachAttackFlow.wasm.test.ts と同じ理由）。
 */

import { beforeAll, describe, expect, test } from "vitest";

import type { BoardState, Position } from "@/types/game";

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { preloadThreatWasm } from "../wasm/threatAdapter";
import { assessPlayedMove } from "./coachPlayedAssessment";

/** 棋譜から盤面を作る（黒=奇数手、白=偶数手）。 */
function boardOf(record: string): BoardState {
  return createBoardFromRecord(record).board;
}

function pos(coord: string): Position {
  const col = coord.charCodeAt(0) - 65;
  const row = 15 - Number.parseInt(coord.slice(1), 10);
  return { row, col };
}

beforeAll(async () => {
  await preloadThreatWasm();
});

describe("assessPlayedMove", () => {
  test("形も作らず相手の脅威も消さない手は浮いた手（aimless）", () => {
    const board = boardOf("A1 B1");
    expect(assessPlayedMove(board, pos("O15"), "black")).toEqual({
      kind: "aimless",
    });
  });

  test("活三を作る手は shapeButWrongTiming（形は作ったが優先順位の判定は呼び出し側）", () => {
    const board = boardOf("H8 A1 I8 A2");
    expect(assessPlayedMove(board, pos("J8"), "black")).toEqual({
      kind: "shapeButWrongTiming",
      shape: "活三",
    });
  });

  test("四三を作る手も shapeButWrongTiming", () => {
    // prospect.zig の setupFourThreeFixture と同一局面（(7,7) が黒の四三点。
    // coachPraise.wasm.test.ts と同じ盤面）。
    const board: BoardState = Array.from({ length: 15 }, () =>
      Array<null>(15).fill(null),
    );
    board[7]![3] = "white";
    board[7]![4] = "black";
    board[7]![5] = "black";
    board[7]![6] = "black";
    board[5]![7] = "black";
    board[6]![7] = "black";
    expect(assessPlayedMove(board, { row: 7, col: 7 }, "black")).toEqual({
      kind: "shapeButWrongTiming",
      shape: "四三",
    });
  });

  test("止め四（片端しか開いていない四）は「形」として持ち上げない（null）", () => {
    // 黒 I8-J8-K8 の三に白 H8 で左を塞ぎ、L8 で右だけが開く止め四を作る
    // （coachPraise.wasm.test.ts と同じ盤面）。
    const board = boardOf("I8 H8 J8 A1 K8 A2");
    expect(assessPlayedMove(board, pos("L8"), "black")).toBeNull();
  });

  test("相手の活三を止める手は形が無くても null（受けに働いた）", () => {
    // 白 F8-G8-H8 の活三（両端 E8/I8 とも開いている）。黒 I8 で片端を止める。
    const board = boardOf("A1 F8 A2 G8 A3 H8");
    expect(assessPlayedMove(board, pos("I8"), "black")).toBeNull();
  });

  test("盤面を破壊しない", () => {
    const board = boardOf("H8 A1 I8 A2");
    const before = JSON.stringify(board);
    assessPlayedMove(board, pos("J8"), "black");
    expect(JSON.stringify(board)).toBe(before);
  });
});
