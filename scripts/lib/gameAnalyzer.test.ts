import { describe, expect, test } from "vitest";

import type { BenchGameResult } from "../types/analysis.ts";

import { winnerColorOf } from "./gameAnalyzer.ts";

function game(
  winner: BenchGameResult["winner"],
  isABlack: boolean,
): BenchGameResult {
  return {
    playerA: "A",
    playerB: "B",
    winner,
    reason: "five",
    moves: 0,
    moveHistory: [],
    isABlack,
  };
}

describe("winnerColorOf", () => {
  test("A が黒番で A の勝ちなら黒", () => {
    expect(winnerColorOf(game("A", true))).toBe("black");
  });

  test("A が白番で A の勝ちなら白", () => {
    expect(winnerColorOf(game("A", false))).toBe("white");
  });

  test("A が白番で B の勝ちなら黒", () => {
    expect(winnerColorOf(game("B", false))).toBe("black");
  });

  test("引き分けなら null", () => {
    expect(winnerColorOf(game("draw", true))).toBeNull();
  });
});
