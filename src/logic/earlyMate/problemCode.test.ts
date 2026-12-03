import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import problemsJson from "@/assets/early-mate-problems.json";

import { positionKeyOf, problemCode } from "./problemCode";

const problems = problemsJson as unknown as EarlyMateProblem[];

/** 棋譜の全座標を、天元を中心に 90 度回す。 */
const rotated = (moves: string): string =>
  moves
    .split(" ")
    .map((move) => {
      const col = move.charCodeAt(0) - 65;
      const row = 15 - Number(move.slice(1));
      return `${String.fromCharCode(65 + (14 - row))}${15 - col}`;
    })
    .join(" ");

describe("problemCode", () => {
  const moves = "H8 H9 I8 J9 I9 I10 G11 F7 G8";

  it("英小文字と数字の 7 文字", () => {
    expect(problemCode(moves)).toMatch(/^[0-9a-z]{7}$/);
  });

  it("符号は変わらない（変わると、配ったパーマリンクと成績の記録が切れる）", () => {
    expect(problemCode(moves)).toBe("0ndpt30");
  });

  it("同じ局面なら、盤の向きに依らず同じ符号", () => {
    expect(problemCode(rotated(moves))).toBe(problemCode(moves));
    expect(positionKeyOf(rotated(moves))).toBe(positionKeyOf(moves));
  });

  it("局面が違えば違う符号", () => {
    expect(problemCode("H8 H9 I8 J9 I9 I10 G11 K12 G8")).not.toBe(
      problemCode(moves),
    );
  });

  it("同梱の問題どうしで符号が重ならない", () => {
    const codes = new Set(problems.map((p) => problemCode(p.moves)));
    expect(codes.size).toBe(problems.length);
  });
});
