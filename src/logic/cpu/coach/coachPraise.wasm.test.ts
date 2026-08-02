/**
 * coachPraise（好手の称賛判定）の形判定テスト
 *
 * 形の判定は Zig/WASM（threatAdapter 経由の shapeOf）に委ねているので
 * wasm テスト扱い（coachAttackFlow.wasm.test.ts と同じ理由）。
 */

import { beforeAll, describe, expect, test } from "vitest";

import type { BoardState, Position } from "@/types/game";

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { preloadThreatWasm } from "../wasm/threatAdapter";
import { praiseShape } from "./coachPraise";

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

describe("praiseShape", () => {
  test("活三を作る手は「活三」を返す", () => {
    const board = boardOf("H8 A1 I8 A2");
    expect(praiseShape(board, pos("J8"), "black")).toBe("活三");
  });

  test("達四（両端が開く四）を作る手は「達四」を返す", () => {
    const board = boardOf("I8 A1 J8 A2 K8 A3");
    expect(praiseShape(board, pos("H8"), "black")).toBe("達四");
  });

  test("四三を作る手は「四三」を返す", () => {
    // prospect.zig の setupFourThreeFixture と同一局面（(7,7) が黒の四三点）。
    const board: BoardState = Array.from({ length: 15 }, () =>
      Array<null>(15).fill(null),
    );
    board[7]![3] = "white";
    board[7]![4] = "black";
    board[7]![5] = "black";
    board[7]![6] = "black";
    board[5]![7] = "black";
    board[6]![7] = "black";
    expect(praiseShape(board, { row: 7, col: 7 }, "black")).toBe("四三");
  });

  test("単独の止め四（片側が塞がれた四）は理由として褒めない（undefined）", () => {
    // 連珠では単独の四は受けられて終わる悪癖。攻めカテゴリ語彙で「四」を
    // 攻めとして語らないのと同じ判断（04 §3.2）。黒 I8-J8-K8 三に白 H8 で
    // 左を塞ぎ、L8 で右だけが開く止め四を作る。
    const board = boardOf("I8 H8 J8 A1 K8 A2");
    expect(praiseShape(board, pos("L8"), "black")).toBeUndefined();
  });

  test("何も作らない手は undefined", () => {
    const board = boardOf("H8 A1");
    expect(praiseShape(board, pos("O15"), "black")).toBeUndefined();
  });
});
