import { describe, expect, it } from "vitest";

import type { UnbakedProblem } from "../types/earlyMate.ts";

import { isNearDuplicate, pickProblems } from "./pickProblems";

type Problem = Omit<UnbakedProblem, "id">;

const problem = (over: Partial<Problem> = {}): Problem => ({
  moves: "H8 H9 I8 J9 I9 I10 G11 F7 G8",
  jushu: "雨月",
  shape: "三",
  right: ["J8"],
  rightNatsu: [],
  rightMate: { J8: null },
  mistakes: [{ move: "F8", kind: "VCF", mate: 7, seq: "E8" }],
  losing: [],
  ...over,
});

describe("isNearDuplicate", () => {
  it("同じ珠形・正着・誤着で、石の違いが 2 個以内なら、ほぼ同じ形", () => {
    // 8 手目だけが違う（石 1 個の違い）
    expect(
      isNearDuplicate(
        problem(),
        problem({ moves: "H8 H9 I8 J9 I9 I10 G11 K12 G8" }),
      ),
    ).toBe(true);
  });

  it("石の違いがちょうど 2 個まで、ほぼ同じ形（境界）", () => {
    // 7 手目と 9 手目の 2 個が違う
    expect(
      isNearDuplicate(
        problem(),
        problem({ moves: "H8 H9 I8 J9 I9 I10 G12 F7 G7" }),
      ),
    ).toBe(true);
  });

  it("正着の並び順は問わない", () => {
    expect(
      isNearDuplicate(
        problem({ right: ["J8", "K7"] }),
        problem({ right: ["K7", "J8"] }),
      ),
    ).toBe(true);
  });

  it("石の違いが 3 個以上なら、別の形", () => {
    expect(
      isNearDuplicate(
        problem(),
        problem({ moves: "H8 H9 I8 J9 I9 I10 G12 K12 G7" }),
      ),
    ).toBe(false);
  });

  it("珠形・正着・誤着のどれかが違えば、別の形", () => {
    const near = "H8 H9 I8 J9 I9 I10 G11 K12 G8";
    expect(
      isNearDuplicate(problem(), problem({ moves: near, jushu: "花月" })),
    ).toBe(false);
    expect(
      isNearDuplicate(problem(), problem({ moves: near, right: ["K7"] })),
    ).toBe(false);
    expect(
      isNearDuplicate(
        problem(),
        problem({
          moves: near,
          mistakes: [{ move: "E9", kind: "VCF", mate: 7, seq: "E8" }],
        }),
      ),
    ).toBe(false);
  });
});

describe("pickProblems", () => {
  const a = problem();
  const b = problem({ moves: "H8 H9 I8 J9 I9 I10 G11 K12 G8" });
  const c = problem({ moves: "H8 H9 I8 J9 I9 I10 G12 L12 G7" });

  it("ほぼ同じ形は、損の小さいほうだけを残す", () => {
    const picked = pickProblems(
      [
        { problem: a, loss: 0.1 },
        { problem: b, loss: 0.02 },
        { problem: c, loss: 0.05 },
      ],
      { perJushu: 10, perMate: {} },
    );
    expect(picked.map((p) => p.moves)).toEqual([b.moves, c.moves]);
  });

  it("珠形ごとに、損の小さい順に上限まで採る", () => {
    const other = problem({ jushu: "花月" });
    const picked = pickProblems(
      [
        { problem: a, loss: 0.1 },
        { problem: c, loss: 0.05 },
        { problem: other, loss: 0.12 },
      ],
      { perJushu: 1, perMate: {} },
    );
    expect(picked.map((p) => [p.jushu, p.moves])).toEqual([
      ["雨月", c.moves],
      ["花月", other.moves],
    ]);
  });

  it("詰み手数ごとの上限を損の小さい順に当て、落ちた問題は珠形の枠を使わない", () => {
    const three = (moves: string, jushu: string): Problem =>
      problem({
        moves,
        jushu,
        mistakes: [{ move: "F8", kind: "VCF", mate: 3, seq: "E8" }],
      });
    const picked = pickProblems(
      [
        { problem: three(a.moves, "雨月"), loss: 0.1 },
        { problem: three(a.moves, "花月"), loss: 0.01 },
        { problem: c, loss: 0.2 },
      ],
      { perJushu: 1, perMate: { 3: 1 } },
    );
    // 雨月の 3 手詰めは詰み手数の上限で落ちるので、雨月の枠は 7 手詰めの c が使う
    expect(picked.map((p) => [p.jushu, shortest(p)])).toEqual([
      ["花月", 3],
      ["雨月", 7],
    ]);
  });
});

function shortest(p: Problem): number {
  return Math.min(...p.mistakes.map((m) => m.mate));
}
