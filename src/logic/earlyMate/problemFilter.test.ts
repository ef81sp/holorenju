import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import { EMPTY_RECORD, type EarlyMateRecord } from "./earlyMateRecord";
import { filterProblems, NO_FILTER, pickRandom } from "./problemFilter";

function problem(
  id: number,
  over: Partial<EarlyMateProblem> = {},
): EarlyMateProblem {
  return {
    id,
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
        mate: 11,
        seq: "F10 E9 H10",
        line: "F10 E9 H10",
      },
    ],
    losing: [],
    ...over,
  };
}

const none = (): EarlyMateRecord => EMPTY_RECORD;
const ids = (ps: EarlyMateProblem[]): number[] => ps.map((p) => p.id);

describe("filterProblems", () => {
  const all = [
    problem(1),
    problem(2, { jushu: "浦月", moves: "H8 I9 I7 G8" }),
    problem(3, {
      shape: "トビ三",
      mistakes: [
        { move: "G13", kind: "VCF", mate: 5, seq: "F10", line: "F10" },
      ],
    }),
  ];

  it("絞り込みなしなら全部", () => {
    expect(ids(filterProblems(all, NO_FILTER, none))).toEqual([1, 2, 3]);
  });

  it("珠形", () => {
    expect(
      ids(filterProblems(all, { ...NO_FILTER, jushu: "浦月" }, none)),
    ).toEqual([2]);
  });

  it("手番（受ける側）", () => {
    expect(
      ids(filterProblems(all, { ...NO_FILTER, side: "black" }, none)),
    ).toEqual([2]);
    expect(
      ids(filterProblems(all, { ...NO_FILTER, side: "white" }, none)),
    ).toEqual([1, 3]);
  });

  it("詰みの長さ（いちばん短い誤着の詰み手数。短い = 7 手以内、長い = 9 手以上）", () => {
    expect(
      ids(filterProblems(all, { ...NO_FILTER, mate: "short" }, none)),
    ).toEqual([3]);
    expect(
      ids(filterProblems(all, { ...NO_FILTER, mate: "long" }, none)),
    ).toEqual([1, 2]);
  });

  it("詰みの長さの境界: 7 手は短い、9 手は長い", () => {
    const seven = problem(4, {
      mistakes: [
        {
          move: "G13",
          kind: "VCT",
          mate: 7,
          seq: "F10 E9 H10",
          line: "F10 E9 H10",
        },
      ],
    });
    const nine = problem(5, {
      mistakes: [
        {
          move: "G13",
          kind: "VCT",
          mate: 9,
          seq: "F10 E9 H10",
          line: "F10 E9 H10",
        },
      ],
    });
    expect(
      ids(filterProblems([seven, nine], { ...NO_FILTER, mate: "short" }, none)),
    ).toEqual([4]);
    expect(
      ids(filterProblems([seven, nine], { ...NO_FILTER, mate: "long" }, none)),
    ).toEqual([5]);
  });

  it("止める形", () => {
    expect(
      ids(filterProblems(all, { ...NO_FILTER, shape: "トビ三" }, none)),
    ).toEqual([3]);
  });

  it("記録: 未挑戦のみ・受けが未正解のみ・詰みが未達成のみ", () => {
    const records: Record<number, EarlyMateRecord> = {
      // 1: 受けを当て、詰みも自力で達成
      1: { defenseTried: 1, defenseRight: 1, mateTried: 1, mateSolved: 1 },
      // 2: 受けを外し、詰みは始めたが未達成
      2: { defenseTried: 2, defenseRight: 0, mateTried: 1, mateSolved: 0 },
      // 3: 未挑戦
    };
    const get = (p: EarlyMateProblem): EarlyMateRecord =>
      records[p.id] ?? EMPTY_RECORD;
    expect(
      ids(filterProblems(all, { ...NO_FILTER, progress: "untried" }, get)),
    ).toEqual([3]);
    expect(
      ids(
        filterProblems(all, { ...NO_FILTER, progress: "defenseUnsolved" }, get),
      ),
    ).toEqual([2, 3]);
    expect(
      ids(filterProblems(all, { ...NO_FILTER, progress: "mateUnsolved" }, get)),
    ).toEqual([2, 3]);
  });

  it("条件は重ねて掛かる", () => {
    expect(
      ids(
        filterProblems(all, { ...NO_FILTER, side: "white", shape: "三" }, none),
      ),
    ).toEqual([1]);
  });
});

describe("pickRandom", () => {
  const pool = [problem(1), problem(2), problem(3)];

  it("いまの問題を除いた中から、乱数の位置の問題を選ぶ", () => {
    expect(pickRandom(pool, 2, () => 0)?.id).toBe(1);
    expect(pickRandom(pool, 2, () => 0.99)?.id).toBe(3);
  });

  it("いまの問題が無ければ全体から選ぶ", () => {
    expect(pickRandom(pool, null, () => 0.5)?.id).toBe(2);
  });

  it("ほかに候補が無ければ null", () => {
    expect(pickRandom([problem(1)], 1, () => 0)).toBeNull();
    expect(pickRandom([], null, () => 0)).toBeNull();
  });
});
