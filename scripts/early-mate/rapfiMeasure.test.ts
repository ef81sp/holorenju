import { describe, expect, it, vi } from "vitest";

import {
  MATE_VALUE,
  measurePosition,
  type RapfiAnswer,
  rapfiValue,
  toLineEntry,
  winRateLoss,
} from "./rapfiMeasure";

describe("rapfiValue", () => {
  it("詰みは ±(MATE_VALUE − 手数)、数値の評価はそのまま（手番側視点）", () => {
    expect(rapfiValue({ evalStm: 120, mate: 21 })).toBe(MATE_VALUE - 21);
    expect(rapfiValue({ evalStm: 120, mate: -14 })).toBe(-(MATE_VALUE - 14));
    expect(rapfiValue({ evalStm: -250, mate: null })).toBe(-250);
  });
});

describe("toLineEntry", () => {
  it("打つ前の局面と打った後の局面（相手の手番）から、打つ側の視点の項目を作る", () => {
    const entry = toLineEntry(
      { ply: 6, best: "G9" },
      { evalStm: 0, mate: 21 },
      { evalStm: 0, mate: 22 },
    );
    expect(entry).toEqual({
      ply: 6,
      best: "G9",
      before: 21,
      // 打った後は相手の 22 手の勝ち = 打つ側の 22 手の負け
      after: -22,
      beforeEval: MATE_VALUE - 21,
      afterEval: -(MATE_VALUE - 22),
    });
  });

  it("片方が詰み、片方が数値の評価でも、それぞれ写す", () => {
    expect(
      toLineEntry(
        { ply: 7, best: "J8" },
        { evalStm: 600, mate: null },
        { evalStm: 0, mate: 18 },
      ),
    ).toEqual({
      ply: 7,
      best: "J8",
      before: null,
      after: -18,
      beforeEval: 600,
      afterEval: -(MATE_VALUE - 18),
    });
  });

  it("数値の評価だけなら、詰み手数は null で評価だけ持つ", () => {
    expect(
      toLineEntry(
        { ply: 4, best: "I9" },
        { evalStm: -250, mate: null },
        { evalStm: 276, mate: null },
      ),
    ).toEqual({
      ply: 4,
      best: "I9",
      before: null,
      after: null,
      beforeEval: -250,
      afterEval: -276,
    });
  });
});

describe("winRateLoss", () => {
  it("打つ前と打った後の評価を勝率に直した差", () => {
    expect(winRateLoss({ ply: 4, beforeEval: 0, afterEval: 0 })).toBe(0);
    expect(winRateLoss({ ply: 4, beforeEval: 400, afterEval: 0 })).toBeCloseTo(
      1 / (1 + Math.exp(-2)) - 0.5,
    );
  });

  it("勝ちを手放す手は 1 に近く、良くなる手は負", () => {
    expect(
      winRateLoss({
        ply: 6,
        beforeEval: MATE_VALUE - 21,
        afterEval: -(MATE_VALUE - 22),
      }),
    ).toBeCloseTo(1);
    expect(
      winRateLoss({ ply: 4, beforeEval: -100, afterEval: 100 }),
    ).toBeLessThan(0);
  });

  it("勝ちのまま遅れる手は損 0 に近い（遅れは舐めプの判定に任せる）", () => {
    expect(
      winRateLoss({
        ply: 6,
        beforeEval: MATE_VALUE - 21,
        afterEval: MATE_VALUE - 23,
      }),
    ).toBeCloseTo(0);
  });

  it("負けている側の悪手は、勝率が張り付いて損が小さく出る（係数を決めるときの注意）", () => {
    expect(
      winRateLoss({ ply: 6, beforeEval: -800, afterEval: -(MATE_VALUE - 30) }),
    ).toBeLessThan(0.02);
  });

  it("評価を測っていない手は誤りとして止める", () => {
    expect(() => winRateLoss({ ply: 5 })).toThrow("5 手目");
  });
});

describe("measurePosition", () => {
  it("評価が返れば、そのまま使う", async () => {
    const analyze = vi.fn(() =>
      Promise.resolve({ best: "G9", evalStm: 120, mate: null, evalSeen: true }),
    );
    expect(await measurePosition(analyze, "H8 H9 I9")).toEqual({
      best: "G9",
      evalStm: 120,
      mate: null,
    });
  });

  it("受けが 1 つに決まる局面（相手の四）は評価が返らないので、受けた後の局面の評価を 1 手戻して使う", async () => {
    const analyze = vi.fn((moves: string) =>
      Promise.resolve(
        moves === "A B"
          ? { best: "C", evalStm: 0, mate: null, evalSeen: false }
          : { best: "D", evalStm: -300, mate: null, evalSeen: true },
      ),
    );
    expect(await measurePosition(analyze, "A B")).toEqual({
      best: "C",
      evalStm: 300,
      mate: null,
    });
    expect(analyze).toHaveBeenLastCalledWith("A B C");
  });

  it("受けた後の局面に詰みがあれば、手数を 1 足して符号を返す", async () => {
    const reply = (mate: number): ((moves: string) => Promise<RapfiAnswer>) =>
      vi.fn((moves: string) =>
        Promise.resolve(
          moves === "A"
            ? { best: "C", evalStm: 0, mate: null, evalSeen: false }
            : { best: "D", evalStm: 0, mate, evalSeen: true },
        ),
      );
    expect((await measurePosition(reply(12), "A")).mate).toBe(-13);
    expect((await measurePosition(reply(-12), "A")).mate).toBe(13);
  });
});
