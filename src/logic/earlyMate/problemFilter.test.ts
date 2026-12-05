import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import { EMPTY_RECORD, type EarlyMateRecord } from "./earlyMateRecord";
import {
  filterProblems,
  jushuCounts,
  NO_FILTER,
  pickNext,
  pickResume,
} from "./problemFilter";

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
      1: {
        defenseTried: 1,
        defenseRight: 1,
        mateTried: 1,
        mateSolved: 1,
        mateShortest: 0,
      },
      // 2: 受けを外し、詰みは始めたが未達成
      2: {
        defenseTried: 2,
        defenseRight: 0,
        mateTried: 1,
        mateSolved: 0,
        mateShortest: 0,
      },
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

describe("pickNext", () => {
  const pool = [problem(1), problem(3), problem(5)];

  it("いまの問題の次（問番号が次に大きい問題）を選ぶ", () => {
    expect(pickNext(pool, 1)?.id).toBe(3);
    expect(pickNext(pool, 3)?.id).toBe(5);
  });

  it("いまの問題が絞り込みに合わなくても、問番号が次に大きい問題を選ぶ", () => {
    expect(pickNext(pool, 2)?.id).toBe(3);
  });

  it("最後の問題の次は、最初の問題に戻る", () => {
    expect(pickNext(pool, 5)?.id).toBe(1);
    expect(pickNext(pool, 9)?.id).toBe(1);
  });

  it("いまの問題が無ければ最初の問題。1 問だけならその問題", () => {
    expect(pickNext(pool, null)?.id).toBe(1);
    expect(pickNext([problem(1)], 1)?.id).toBe(1);
  });

  it("候補が無ければ null", () => {
    expect(pickNext([], null)).toBeNull();
  });
});

describe("pickResume", () => {
  const pool = [
    problem(1, { moves: "H8 H9" }),
    problem(3, { moves: "H8 I9" }),
    problem(5, { moves: "H8 G9" }),
  ];
  const keyOf = (p: EarlyMateProblem): string => p.moves;

  it("初めて（最後に開いた問題が無い）なら 1 問目", () => {
    expect(pickResume(pool, null, keyOf)?.id).toBe(1);
  });

  it("最後に開いた問題を終えていなければ、その問題", () => {
    expect(pickResume(pool, { key: "H8 I9", finished: false }, keyOf)?.id).toBe(
      3,
    );
  });

  it("最後に開いた問題を終えていれば、その次の問題（最後の次は最初）", () => {
    expect(pickResume(pool, { key: "H8 I9", finished: true }, keyOf)?.id).toBe(
      5,
    );
    expect(pickResume(pool, { key: "H8 G9", finished: true }, keyOf)?.id).toBe(
      1,
    );
  });

  it("最後に開いた問題が問題集に無ければ（選別のやり直しなど）1 問目", () => {
    expect(pickResume(pool, { key: "A1", finished: true }, keyOf)?.id).toBe(1);
  });

  it("候補が無ければ null", () => {
    expect(pickResume([], null, keyOf)).toBeNull();
  });

  it("URL の問題があれば、その問題（最後に開いた問題と違えば）", () => {
    const [, , linked] = pool;
    expect(
      pickResume(pool, { key: "H8 I9", finished: true }, keyOf, linked)?.id,
    ).toBe(5);
    expect(pickResume(pool, null, keyOf, linked)?.id).toBe(5);
  });

  it("URL の問題が最後に開いた問題なら（リロードなど）、続きとして扱う", () => {
    const [, linked] = pool;
    expect(
      pickResume(pool, { key: "H8 I9", finished: true }, keyOf, linked)?.id,
    ).toBe(5);
    expect(
      pickResume(pool, { key: "H8 I9", finished: false }, keyOf, linked)?.id,
    ).toBe(3);
  });
});

describe("jushuCounts", () => {
  it("問題のある珠形を、珠形名の順に問題数つきで返す（問題の並びに依らない）", () => {
    const pool = [
      { ...problem(1), jushu: "花月" },
      { ...problem(2), jushu: "雨月" },
      { ...problem(3), jushu: "花月" },
    ];
    expect(jushuCounts(pool)).toEqual([
      { name: "雨月", count: 1 },
      { name: "花月", count: 2 },
    ]);
  });
});
