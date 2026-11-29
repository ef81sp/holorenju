/**
 * 探索の上限を WASM の引数に変換する規則のテスト
 */

import { describe, expect, test } from "vitest";

import { toWasmLimit } from "./wasmAdapters";

describe("toWasmLimit", () => {
  test("Infinity・undefined・0 は 0（無制限）", () => {
    expect(toWasmLimit(Infinity)).toBe(0);
    expect(toWasmLimit(undefined)).toBe(0);
    expect(toWasmLimit(0)).toBe(0);
  });

  test("整数はそのまま", () => {
    expect(toWasmLimit(5000)).toBe(5000);
  });

  test("小数点以下は切り捨てる", () => {
    expect(toWasmLimit(41.67)).toBe(41);
  });

  test("1 未満の端数は 0（無制限）にせず 1 にする", () => {
    expect(toWasmLimit(0.4)).toBe(1);
  });

  test("負の値（残り時間なし）は 1 にする", () => {
    expect(toWasmLimit(-250)).toBe(1);
  });
});
