/**
 * 振り返りの評価: 評価中に別の棋譜を読み込む（cancel の直後に evaluate）とき、
 * 前の評価の結果が新しい評価に混ざらないこと。
 */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
});

/** 作られた worker。terminate されなかったものを数える */
const created: { terminated: boolean }[] = [];

vi.mock("@/logic/cpu/review.worker?worker", () => ({
  default: class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: unknown = null;
    terminated = false;
    constructor() {
      created.push(this);
    }
    postMessage(request: { moveIndex: number }): void {
      setTimeout(() => {
        if (!this.terminated) {
          this.onmessage?.({
            data: {
              mode: "fullEval",
              moveIndex: request.moveIndex,
              candidates: [],
              playedMove: null,
              score: 0,
              bestScore: 0,
            },
          });
        }
      }, 1000);
    }
    terminate(): void {
      this.terminated = true;
    }
  },
}));
vi.mock("@/logic/cpu/review/forcedLossPropagation", () => ({
  findPreciseTargets: (): number[] => [],
  propagateForcedLossBackward: vi.fn(),
  propagateForcedLossToCandidates: vi.fn(),
}));
vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onUnmounted: vi.fn(),
}));

const { useReviewEvaluator } = await import("./useReviewEvaluator");

const GAME_A =
  "H8 H9 I8 G8 I9 I10 F7 G7 G9 H10 F9 J11 K12 L13 M14 N15 A1 A2 A3 A4 A5 A6 A7 A8 A9 A10 A11 A12";
const GAME_B = "H8 I9 J10 K11";

describe("評価中に別の棋譜を読み込む", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    created.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("前の評価は空で終わり、結果を流さず、新しい評価の途中で評価中を落とさない", async () => {
    const evaluator = useReviewEvaluator();
    const lateA = vi.fn();
    let importing = false;
    const runA = evaluator.evaluate(GAME_A, true, true, () => {
      if (importing) {
        lateA();
      }
    });
    await vi.advanceTimersByTimeAsync(1500);

    evaluator.cancel();
    importing = true;
    const runB = evaluator.evaluate(GAME_B, true, true);

    expect(await runA).toEqual([]);
    expect(evaluator.isEvaluating.value).toBe(true);

    // watchdog（120 秒）が過ぎても、前の評価のための worker は作り直さない
    await vi.advanceTimersByTimeAsync(130_000);
    await runB;
    expect(lateA).not.toHaveBeenCalled();
    evaluator.cancel();
    expect(created.filter((worker) => !worker.terminated)).toEqual([]);
  });
});
