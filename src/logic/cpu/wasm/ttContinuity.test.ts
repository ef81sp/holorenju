import { describe, expect, test } from "vitest";

import type { BoardState } from "@/types/game";

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { TTContinuity } from "./ttContinuity";

function board(record: string): BoardState {
  return createBoardFromRecord(record).board;
}

describe("TTContinuity", () => {
  test("最初の探索は続きではない", () => {
    const c = new TTContinuity();
    expect(c.next(board("H8 I9 I8"), "white", "hard")).toBe(false);
  });

  test("同じ色で、前の局面に 2 手足した局面なら続き", () => {
    const c = new TTContinuity();
    c.next(board("H8 I9 I8"), "white", "hard");
    expect(c.next(board("H8 I9 I8 G8 J8"), "white", "hard")).toBe(true);
  });

  test("色や設定が違えば続きではない", () => {
    const c = new TTContinuity();
    c.next(board("H8 I9 I8"), "white", "hard");
    expect(c.next(board("H8 I9 I8 G8 J8"), "white", "medium")).toBe(false);
    c.next(board("H8 I9 I8"), "white", "hard");
    expect(c.next(board("H8 I9 I8 G8"), "black", "hard")).toBe(false);
  });

  test("前の石が消えた（待った・新しい対局）なら続きではない", () => {
    const c = new TTContinuity();
    c.next(board("H8 I9 I8 G8 J8"), "white", "hard");
    expect(c.next(board("H8 I9 I8"), "white", "hard")).toBe(false);
    c.next(board("H8 I9 I8"), "white", "hard");
    expect(c.next(board("H8 J9 I8 G8 J8"), "white", "hard")).toBe(false);
  });

  test("2 手より多く進んだ局面は続きではない", () => {
    const c = new TTContinuity();
    c.next(board("H8 I9 I8"), "white", "hard");
    expect(c.next(board("H8 I9 I8 G8 J8 G9 G10"), "white", "hard")).toBe(false);
  });

  test("reset 後は続きではない", () => {
    const c = new TTContinuity();
    c.next(board("H8 I9 I8"), "white", "hard");
    c.reset();
    expect(c.next(board("H8 I9 I8 G8 J8"), "white", "hard")).toBe(false);
  });
});
