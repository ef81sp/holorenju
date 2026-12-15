import { describe, expect, test } from "vitest";

import { nodeClockLimits } from "./nodeClock";

const CLOCK = { nodesPerMs: 1_000, timeSafetyFactor: 2 };

describe("nodeClockLimits", () => {
  test("時間上限 T ms を、ノード数 T × 毎 ms のノード数に置き換え、時間は係数倍の安全網にする", () => {
    expect(nodeClockLimits(CLOCK, 150, 0)).toEqual({
      timeLimitMs: 300,
      maxNodes: 150_000,
    });
  });

  test("元のノード上限の方が小さければ、それを残す", () => {
    expect(nodeClockLimits(CLOCK, 150, 50_000)).toEqual({
      timeLimitMs: 300,
      maxNodes: 50_000,
    });
  });

  test("時間上限 0（無制限）はそのまま（ノード上限も変えない）", () => {
    expect(nodeClockLimits(CLOCK, 0, 50_000)).toEqual({
      timeLimitMs: 0,
      maxNodes: 50_000,
    });
  });

  test("ノード数は 1 以上の整数に丸める（0 は無制限の意味になる）", () => {
    expect(nodeClockLimits({ ...CLOCK, nodesPerMs: 0.1 }, 1, 0)).toEqual({
      timeLimitMs: 2,
      maxNodes: 1,
    });
    expect(nodeClockLimits(CLOCK, 1.7, 0).maxNodes).toBe(1_700);
  });

  test("安全網の係数が Infinity なら、時間では打ち切らない（0 = 無制限）", () => {
    expect(
      nodeClockLimits({ ...CLOCK, timeSafetyFactor: Infinity }, 150, 0),
    ).toEqual({ timeLimitMs: 0, maxNodes: 150_000 });
  });
});
