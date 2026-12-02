import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import {
  attackSideOf,
  defenseSideOf,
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
    { move: "G13", kind: "VCT", mate: 9, seq: "F10 E9 H10" },
    { move: "G14", kind: "VCT", mate: 11, seq: "F11 E9 H10" },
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
});
