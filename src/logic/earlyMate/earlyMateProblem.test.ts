import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import {
  answerIndexOf,
  attackSideOf,
  defenseSideOf,
  isShortestMate,
  jushuTypeOf,
  mateStartOf,
  shortestMateOf,
} from "./earlyMateProblem";

const problem: EarlyMateProblem = {
  id: 1,
  moves: "H8 H9 I9 I8 G10 G7 G11 H7 G12",
  jushu: "花月",
  shape: "三",
  right: ["G9"],
  rightNatsu: [],
  rightMate: { G9: null },
  mistakes: [
    {
      move: "G13",
      kind: "VCT",
      mate: 9,
      seq: "F10 E9 H10",
      line: "F10 E9 H10",
    },
    {
      move: "G14",
      kind: "VCT",
      mate: 11,
      seq: "F11 E9 H10",
      line: "F11 E9 H10",
    },
  ],
  losing: [],
};

describe("問題から導ける属性", () => {
  it("棋譜が奇数手なら白が受けて黒が攻める。偶数手ならその逆", () => {
    expect(defenseSideOf(problem)).toBe("white");
    expect(attackSideOf(problem)).toBe("black");
    const even = { ...problem, moves: "H8 H9 I9 I8" };
    expect(defenseSideOf(even)).toBe("black");
    expect(attackSideOf(even)).toBe("white");
  });

  it("いちばん短い誤着の詰み手数", () => {
    expect(shortestMateOf(problem)).toBe(9);
  });

  it("答えた石の位置と、詰みの最初の局面の棋譜", () => {
    expect(answerIndexOf(problem)).toBe(9);
    const [mistake] = problem.mistakes;
    expect(mistake && mateStartOf(problem, mistake)).toBe(
      "H8 H9 I9 I8 G10 G7 G11 H7 G12 G13",
    );
  });

  it("詰ませた手数が誤着の詰み手数以内なら最短", () => {
    expect(isShortestMate(9, 9)).toBe(true);
    expect(isShortestMate(7, 9)).toBe(true);
    expect(isShortestMate(11, 9)).toBe(false);
  });

  it("珠形の直接・間接", () => {
    expect(jushuTypeOf("花月")).toBe("直接");
    expect(jushuTypeOf("寒星")).toBe("直接");
    expect(jushuTypeOf("浦月")).toBe("間接");
    expect(jushuTypeOf("銀月")).toBe("間接");
  });
});
