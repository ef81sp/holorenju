/**
 * 反撃の四で崩れる詰みの検査のテスト（docs/coach-mode/08 §3.1）
 *
 * 評価を通したテスト（coachEval.wasm.test.ts）は、時間切れの「確かめ切れない」でも
 * 同じ結果になる。ここでは予算を大きく取り、時間切れによらない判定を確かめる。
 */

import { describe, expect, test, vi } from "vitest";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { isBrokenByCounterFour } from "./coachCounterFour";
import { counterFourSearchLimitsWithTime } from "./coachEvalLimits";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();

// 内側の探索を時間で打ち切らないので、マシンの負荷で既定の 5 秒を超えうる
vi.setConfig({ testTimeout: 60_000 });

/** 時間切れにならない予算。 */
const AMPLE_MS = 60_000;
/** 反撃の四ごとの内側の探索も、時間切れにしない（高負荷時に結果が揺れないように）。 */
const AMPLE_SEARCH = counterFourSearchLimitsWithTime(AMPLE_MS);

function broken(record: string, firstMove: string, budgetMs: number): boolean {
  const { board, nextColor } = createBoardFromRecord(record);
  const before = JSON.stringify(board);
  const result = isBrokenByCounterFour(
    board,
    parseMove(firstMove),
    nextColor as "black" | "white",
    engine,
    budgetMs,
    AMPLE_SEARCH,
  );
  expect(JSON.stringify(board)).toBe(before);
  return result;
}

// 実対局（2026-11-29）: 白番。白 D6 のミセ手に、黒 D7 の四が白の四三の点を埋める。
const MISE_BROKEN =
  "H8 I8 I7 H7 G6 I6 F5 H9 G8 J7 K6 G9 G5 I9 J9 F8 F11 G7 H6 F4 K8 K9 E7 D10 E9 E5 E10 E8 C8 D9 L7 I10 B9";
// 実対局（2026-11-29）: 黒番。黒 F12 の追い詰め。白は E6 に四を打てるが、止めた後も詰む。
const VCT_HOLDS = "H8 I9 I8 H7 G10 H9 F9 E8 F10 F7 G9 I7 G7 G8 I10 E10 H10 J10";

describe("isBrokenByCounterFour", () => {
  test("反撃の四で要点を埋められる詰みは崩れる", () => {
    expect(broken(MISE_BROKEN, "D6", AMPLE_MS)).toBe(true);
  });

  test("反撃の四を止めた後も提示手の詰みが残るなら崩れない", () => {
    expect(broken(VCT_HOLDS, "F12", AMPLE_MS)).toBe(false);
  });

  test("反撃の四があるのに予算が尽きたら、確かめ切れないので崩れる扱い", () => {
    expect(broken(VCT_HOLDS, "F12", 0)).toBe(true);
  });

  test("初手が四なら、相手は反撃の四を打つ暇が無い", () => {
    // 黒 H8 I8 J8 に K8 で四（白 G8 が片側を止めている）。白は A1〜 に四の種がある。
    expect(broken("H8 G8 I8 A1 J8 B1 O15 C1", "K8", 0)).toBe(false);
  });
});
