/**
 * 追い詰め本体（全体の探索）の時間上限 `vctDirectTimeLimitMs` が本体にだけ効くことの検査
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createEmptyBoard } from "@/logic/renjuRules";

import type { VCTSearchOptions } from "../search/types";
import type { Lambda2Result } from "../wasm/lambda2";
import type { WasmSearchEngine } from "../wasm/searchEngine";

const directCalls: VCTSearchOptions[] = [];
const firstMoveCalls: VCTSearchOptions[] = [];
let firstMoveResult: {
  firstMove: { row: number; col: number };
  sequence: { row: number; col: number }[];
  isForbiddenTrap: boolean;
} | null = null;

vi.mock("../wasm/threatAdapter", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findThreatMoves: (): { row: number; col: number }[] => [{ row: 7, col: 7 }],
}));
vi.mock("../search/vctValidation", () => ({
  validateVCTSequence: (): boolean => true,
}));

vi.mock("./wasmAdapters", () => ({
  wasmFindVCFSequence: (): null => null,
  wasmFindMiseVCFSequence: (): null => null,
  wasmFindVCTSequence: (
    _engine: unknown,
    _board: unknown,
    _color: unknown,
    options: VCTSearchOptions,
  ): null => {
    directCalls.push(options);
    return null;
  },
  wasmFindVCTSequenceFromFirstMove: (
    _engine: unknown,
    _board: unknown,
    _first: unknown,
    _color: unknown,
    options: VCTSearchOptions,
  ): typeof firstMoveResult => {
    firstMoveCalls.push(options);
    return firstMoveResult;
  },
}));

const { detectForcedWin } = await import("./forcedWinDetection");
const { REVIEW_FORCED_WIN_LIMITS } = await import("./reviewConstants");

// 探索はモックの adapter が受ける。予算の経過時間（`now`）だけ壁時計を返し、
// λ2（VCT で見つからないときの最後の段）は詰みなしを返す。
const engine = {
  now: () => performance.now(),
  solveLambda2: (): Lambda2Result => ({
    status: "disproven",
    firstMove: null,
    sequence: [],
    nodes: 0,
  }),
} as unknown as WasmSearchEngine;

describe("detectForcedWin: 追い詰め本体の時間上限", () => {
  beforeEach(() => {
    directCalls.length = 0;
    firstMoveCalls.length = 0;
    firstMoveResult = null;
  });

  it("振り返りの既定では、本体の探索を vctDirectTimeLimitMs で打ち切る", () => {
    detectForcedWin(createEmptyBoard(), "black", false, false, engine);
    expect(directCalls).toHaveLength(1);
    expect(directCalls[0]?.timeLimit).toBe(
      REVIEW_FORCED_WIN_LIMITS.vctDirectTimeLimitMs,
    );
    // 上限以外（深さ・ノード上限・分岐収集）は元の設定のまま
    expect(directCalls[0]?.maxDepth).toBe(
      REVIEW_FORCED_WIN_LIMITS.vct.maxDepth,
    );
    expect(directCalls[0]?.collectBranches).toBe(true);
  });

  it("vctDirectTimeLimitMs が無ければ vct.timeLimit のまま", () => {
    const { vctDirectTimeLimitMs: _omit, ...limits } = REVIEW_FORCED_WIN_LIMITS;
    detectForcedWin(createEmptyBoard(), "black", false, false, engine, limits);
    expect(directCalls[0]?.timeLimit).toBe(limits.vct.timeLimit);
  });

  it("vct.timeLimit の方が短ければそちらを使う", () => {
    const limits = {
      ...REVIEW_FORCED_WIN_LIMITS,
      vct: { ...REVIEW_FORCED_WIN_LIMITS.vct, timeLimit: 200 },
    };
    detectForcedWin(createEmptyBoard(), "black", false, false, engine, limits);
    expect(directCalls[0]?.timeLimit).toBe(200);
  });

  it("vctDirectTimeLimitMs が 0 なら上限なし扱いで vct.timeLimit のまま", () => {
    const limits = { ...REVIEW_FORCED_WIN_LIMITS, vctDirectTimeLimitMs: 0 };
    detectForcedWin(createEmptyBoard(), "black", false, false, engine, limits);
    expect(directCalls[0]?.timeLimit).toBe(limits.vct.timeLimit);
  });

  it("上限は本体にだけ効き、初手総当たりと詰み木の引き直しの上限は変わらない", () => {
    const move = { row: 7, col: 7 };
    firstMoveResult = {
      firstMove: move,
      sequence: [move],
      isForbiddenTrap: false,
    };
    detectForcedWin(createEmptyBoard(), "black", false, false, engine);
    expect(directCalls[0]?.timeLimit).toBe(1_000);
    // 総当たり（1 手あたり 5 秒）→ 見つかった初手の引き直し（本来の 10 秒）
    expect(firstMoveCalls.map((o) => o.timeLimit)).toEqual([
      5_000,
      REVIEW_FORCED_WIN_LIMITS.vct.timeLimit,
    ]);
  });
});
