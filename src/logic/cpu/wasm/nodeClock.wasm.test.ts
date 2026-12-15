/**
 * ノード時計（`WasmSearchEngine.withNodeClock`）の実探索テスト
 */

import { describe, expect, test, vi } from "vitest";

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { loadWasmModule } from "./loader";
import { WasmSearchEngine } from "./searchEngine";

const engine = new WasmSearchEngine(await loadWasmModule());

/** 白番。黒に深い追い詰めがあり、上限なしでは数十万ノード読む局面。 */
const { board: HEAVY } = createBoardFromRecord("H8 H7 J10 G7 I7 G9 J8 G8 G6");

/** 時間では打ち切らないノード時計（毎 ms 100 ノード）。 */
const CLOCK = { nodesPerMs: 100, timeSafetyFactor: Infinity };

/** 壁時計を `rate` 倍の速さで進める（遅いマシン・負荷の模擬）。 */
function withFastWallClock<T>(rate: number, run: () => T): T {
  const realNow = performance.now.bind(performance);
  const origin = realNow();
  const spy = vi
    .spyOn(performance, "now")
    .mockImplementation(() => origin + (realNow() - origin) * rate);
  try {
    return run();
  } finally {
    spy.mockRestore();
  }
}

function searchHeavy(timeLimitMs: number): {
  found: boolean;
  nodes: number;
  elapsed: number;
} {
  const nodesBefore = engine.searchedNodes();
  const startedAt = engine.now();
  const result = engine.findVCTSequence(
    HEAVY,
    "black",
    6,
    timeLimitMs,
    2_000_000,
    false,
  );
  return {
    found: result !== null,
    nodes: engine.nodesSince(nodesBefore),
    elapsed: engine.now() - startedAt,
  };
}

describe("WasmSearchEngine.withNodeClock", () => {
  test("時間上限 T ms の探索を、T × 毎 ms のノード数で打ち切る", () => {
    const { nodes } = engine.withNodeClock(CLOCK, () => searchHeavy(5));
    expect(nodes).toBeGreaterThanOrEqual(500);
    // 打ち切りの判定はノードごとなので、超過はわずか。
    expect(nodes).toBeLessThan(600);
  });

  test("経過時間は、探索が数えたノード数を毎 ms のノード数で割った値", () => {
    const { nodes, elapsed } = engine.withNodeClock(CLOCK, () =>
      searchHeavy(5),
    );
    expect(elapsed).toBeCloseTo(nodes / CLOCK.nodesPerMs);
  });

  test("壁時計が速く進んでも、結果と消費ノードは変わらない", () => {
    const normal = engine.withNodeClock(CLOCK, () => searchHeavy(50));
    const fast = withFastWallClock(1_000, () =>
      engine.withNodeClock(CLOCK, () => searchHeavy(50)),
    );
    expect(fast).toEqual(normal);
  });

  test("入れ子では外側の設定を使う", () => {
    const { nodes } = engine.withNodeClock(CLOCK, () =>
      engine.withNodeClock({ ...CLOCK, nodesPerMs: 1_000 }, () =>
        searchHeavy(5),
      ),
    );
    expect(nodes).toBeLessThan(600);
  });

  test("外では壁時計を返し、上限も変えない", () => {
    engine.withNodeClock(CLOCK, () => searchHeavy(5));
    const before = performance.now();
    const now = engine.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(performance.now());
  });
});
