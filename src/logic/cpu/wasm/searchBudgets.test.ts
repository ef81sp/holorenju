/**
 * 難易度ごとの探索予算（DifficultyParams.searchBudgets）の配線テスト
 *
 * - searchBudgetArgs は wasm findBestMove の末尾 4 引数（0 = 既定のまま）を作る。
 * - 対戦 CPU の経路（WasmSearchEngine.findBestMove）は難易度の予算を wasm まで届ける。
 * - medium は #266 / #268 の前の値に固定する（エンジンの既定が変わっても強さが動かないように）。
 *
 * wasm はモック（WebAssembly.Memory + DataView）で、実機 ABI には依存しない。
 */

import { describe, expect, it, vi } from "vitest";

import { createEmptyBoard } from "@/logic/renjuRules";
import { DIFFICULTY_PARAMS } from "@/types/cpu";

import type { WasmModuleContext } from "./types";

import { searchBudgetArgs } from "./searchBudgets";
import { WasmSearchEngine, WASM_NO_FORCED_MOVE } from "./searchEngine";

const RESULT_PTR = 1024;

function createMockWasm(): WasmModuleContext {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const view = new DataView(memory.buffer);
  view.setUint8(RESULT_PTR, 7);
  view.setUint8(RESULT_PTR + 1, 7);
  return {
    memory,
    boardInit: vi.fn(),
    boardSet: vi.fn(),
    findBestMove: vi.fn(),
    getResultBuffer: () => RESULT_PTR,
    ttClear: vi.fn(),
  } as unknown as WasmModuleContext;
}

describe("searchBudgetArgs", () => {
  it("未指定は全部 0（wasm 側の既定のまま）", () => {
    expect(searchBudgetArgs(undefined)).toEqual([0, 0, 0, 0]);
  });

  it("指定した項目だけを wasm の引数順（walk-in λ2, walk-in 予約, 事前 λ2, 事前 λ2 時間）に並べる", () => {
    expect(
      searchBudgetArgs({
        walkinLambda2Nodes: 50_000,
        walkinTimeReserveMs: 400,
      }),
    ).toEqual([50_000, 400, 0, 0]);
    expect(
      searchBudgetArgs({ preLambda2Nodes: 200_000, preLambda2TimeMs: 300 }),
    ).toEqual([0, 0, 200_000, 300]);
  });
});

describe("対戦 CPU の経路は難易度の探索予算を wasm に渡す", () => {
  it("medium は walk-in 検証の予算を #266 / #268 の前の値（5 万ノード・400ms）に固定する", () => {
    expect(DIFFICULTY_PARAMS.medium.searchBudgets).toEqual({
      walkinLambda2Nodes: 50_000,
      walkinTimeReserveMs: 400,
    });
  });

  it("medium の予算が findBestMove の末尾 4 引数に届く（振り返り用の 3 引数は既定）", () => {
    const wasm = createMockWasm();
    new WasmSearchEngine(wasm).findBestMove(
      createEmptyBoard(),
      "black",
      "medium",
    );
    const [call] = vi.mocked(wasm.findBestMove).mock.calls;
    expect(call?.slice(7)).toEqual([
      0,
      WASM_NO_FORCED_MOVE,
      WASM_NO_FORCED_MOVE,
      50_000,
      400,
      0,
      0,
    ]);
  });

  it("予算を持たない難易度（hard）は従来どおり末尾引数を渡さない", () => {
    const wasm = createMockWasm();
    new WasmSearchEngine(wasm).findBestMove(
      createEmptyBoard(),
      "black",
      "hard",
    );
    const [call] = vi.mocked(wasm.findBestMove).mock.calls;
    expect(call).toHaveLength(7);
  });
});
