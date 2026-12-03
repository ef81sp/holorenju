import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import { judgeDefense } from "./judgeDefense";

const problem: EarlyMateProblem = {
  id: 1,
  moves: "H8 H9 I9 I8 G10 G7 G11 H7 G12",
  jushu: "花月",
  shape: "三",
  right: ["G9"],
  rightNatsu: [],
  rightMate: { G9: 19 },
  mistakes: [
    {
      move: "G13",
      kind: "VCT",
      mate: 11,
      seq: "F10 E9 H10",
      line: "F10 E9 H10",
    },
  ],
  losing: [{ move: "G14", mate: null }],
};

describe("judgeDefense", () => {
  it("正着: 詰み手数と夏止めかどうかを返す", () => {
    expect(judgeDefense(problem, "G9", false)).toEqual({
      kind: "right",
      mate: 19,
      natsu: false,
    });
    const natsu: EarlyMateProblem = {
      ...problem,
      rightNatsu: ["G9"],
      rightMate: { G9: null },
    };
    expect(judgeDefense(natsu, "G9", false)).toEqual({
      kind: "right",
      mate: null,
      natsu: true,
    });
  });

  it("誤着: その誤着を返す", () => {
    expect(judgeDefense(problem, "G13", false)).toEqual({
      kind: "mistake",
      mistake: problem.mistakes[0],
    });
  });

  it("出題しない負ける止め手", () => {
    expect(judgeDefense(problem, "G14", false)).toEqual({
      kind: "losing",
      mate: null,
    });
  });

  it("活三を止めない手", () => {
    expect(judgeDefense(problem, "A1", false)).toEqual({ kind: "notStopped" });
  });

  it("禁手は、どの手であっても禁手として返す", () => {
    expect(judgeDefense(problem, "A1", true)).toEqual({ kind: "forbidden" });
    expect(judgeDefense(problem, "G9", true)).toEqual({ kind: "forbidden" });
  });
});
