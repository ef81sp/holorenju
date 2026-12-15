/**
 * 指導対局の評価が、壁時計に依らず盤面と予算だけで決まること
 *
 * 評価はノード時計（`WasmSearchEngine.withNodeClock`）の中で走る。探索の上限も、
 * 予算の配分（受けの候補・詰み木・反撃の四の検査）に使う経過時間も、ノード数で数える。
 * ここでは時間の安全網を外し、壁時計を極端に速く進めても結果が変わらないことを見る。
 */

import { describe, expect, test, vi } from "vitest";

import type { CoachEvalResult, CoachPrecomputeResult } from "@/types/coach";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import type { NodeClock } from "../wasm/nodeClock";

import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { executeCoachEval, precomputeCoachEval } from "./coachEval";
import { COACH_NODE_CLOCK } from "./coachEvalLimits";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();

vi.setConfig({ testTimeout: 60_000 });

/** 本番の換算のまま、時間では打ち切らない（負荷のかかった環境でも結果が揺れない）。 */
const NO_TIME_LIMIT: NodeClock = {
  ...COACH_NODE_CLOCK,
  timeSafetyFactor: Infinity,
};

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

function evaluate(record: string, played: string): CoachEvalResult {
  const { board, nextColor } = createBoardFromRecord(record);
  return engine.withNodeClock(NO_TIME_LIMIT, () =>
    executeCoachEval(
      board,
      nextColor as "black" | "white",
      parseMove(played),
      engine,
    ),
  );
}

function precomputeWithReply(record: string): CoachPrecomputeResult {
  const moves = record.split(" ");
  const { board, nextColor } = createBoardFromRecord(record);
  return engine.withNodeClock(NO_TIME_LIMIT, () =>
    precomputeCoachEval(
      board,
      nextColor as "black" | "white",
      engine,
      parseMove(moves.at(-1)!),
    ),
  );
}

// coachEval.wasm.test.ts の局面から、予算の配分を通るものを選ぶ。
const CASES: [label: string, record: string, played: string][] = [
  // 自分の追い詰め（詰み木の取り直し・反撃の四の検査）
  [
    "自分の追い詰め",
    "H8 I9 I8 H7 G10 H9 F9 E8 F10 F7 G9 I7 G7 G8 I10 E10 H10 J10",
    "O1",
  ],
  // 相手の追い詰めと、手順に無い受けの検査（石の近くの候補まで回る）
  [
    "手順に無い受け",
    "G8 I8 H8 G7 F7 G6 I7 H9 J7 G9 F9 H7 J9 F8 J8 J10 H6 K9 H10 J6 K8 L8 M7 L7 L6 F5 E4 H12 I11",
    "A15",
  ],
  // 受けが無い局面（受けの予算を使い切る）
  ["受けが無い", "H8 I8 F7 H9 G10 I9 G9 I7 I10 I6 I5 H10 G11 G8 F9", "G12"],
  // 深い追い詰め（深さ 6）
  ["深い追い詰め", "H8 H7 J10 G7 I7 G9", "J8"],
];

describe("指導対局の評価は、壁時計に依らない", () => {
  test.each(CASES)(
    "%s: 壁時計を速く進めても結果が同じ",
    (_, record, played) => {
      const normal = evaluate(record, played);
      const fast = withFastWallClock(1_000, () => evaluate(record, played));
      expect(fast).toEqual(normal);
    },
  );

  test("相手が打った手の確認（先読み）も同じ", () => {
    const record = "H8 H7 J10 G7 I7 G9 J8 G8";
    const normal = precomputeWithReply(record);
    expect(normal.opponentLine).not.toBeNull();
    const fast = withFastWallClock(1_000, () => precomputeWithReply(record));
    expect(fast).toEqual(normal);
  });

  test("呼び出し側が時計を立てなければ、評価は本番のノード時計で走る", () => {
    const spy = vi.spyOn(engine, "withNodeClock");
    try {
      const { board, nextColor } = createBoardFromRecord("H8 A1 I8 A15 J8 O1");
      executeCoachEval(
        board,
        nextColor as "black" | "white",
        parseMove("C3"),
        engine,
      );
      expect(spy).toHaveBeenCalledWith(COACH_NODE_CLOCK, expect.any(Function));
    } finally {
      spy.mockRestore();
    }
  });
});
