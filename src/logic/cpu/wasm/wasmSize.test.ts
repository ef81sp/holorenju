import { describe, expect, it } from "vitest";

import { loadWasmBuffer } from "./loader";

/**
 * 配信する wasm の大きさの上限。
 *
 * 大域変数に非ゼロの初期値を持たせると、その領域がデータとして wasm に丸ごと書き出される。
 * 置換表（48MB）の初期値に番兵値 255 が入っていたために、wasm が 51MB になっていた。
 * 全ゼロの初期値はファイルに含まれないので、巨大な配列は全ゼロで初期化すること。
 */
const MAX_BYTES = 4 * 1024 * 1024;

describe("cpu-engine.wasm の大きさ", () => {
  it("4MB を超えない", async () => {
    const buffer = await loadWasmBuffer(
      new URL("../../../../zig/zig-out/bin/cpu-engine.wasm", import.meta.url),
    );
    expect(buffer.byteLength).toBeLessThan(MAX_BYTES);
  });
});
