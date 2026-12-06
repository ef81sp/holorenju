/**
 * 対局の進行（useCpuGameFlow）: CPU の手を待つ間の「待った」「もう一度」で、
 * CPU が 2 手続けて打たないこと。
 */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";

import type { Position } from "@/types/game";

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
});
vi.mock("@/logic/cpu/wasm/forbiddenAdapter", () => ({
  isForbiddenForBlack: () => false,
}));
vi.mock("./useCoachEvaluator", () => ({
  useCoachEvaluator: () => ({
    precompute: vi.fn(),
    evaluateMove: () => new Promise(vi.fn()),
    abortEvaluation: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock("@/stores/audioStore", () => ({
  useAudioStore: () => ({ playSfx: vi.fn() }),
}));
vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onUnmounted: vi.fn(),
}));
// 速い CPU（50ms で応答）。盤の石の数で決まる点（最下段）に打つ
vi.mock("@/logic/cpu/cpu.worker?worker", () => ({
  default: class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: unknown = null;
    postMessage(request: { board: (string | null)[][] }): void {
      const stones = request.board.flat().filter((c) => c !== null).length;
      setTimeout(() => {
        this.onmessage?.({
          data: {
            position: { row: 14, col: stones },
            score: 0,
            thinkingTime: 50,
            depth: 1,
          },
        });
      }, 50);
    }
    terminate = vi.fn();
  },
}));

const { useAppStore } = await import("@/stores/appStore");
const { useCpuGameStore } = await import("@/stores/cpuGameStore");
const { useCpuGameFlow } = await import("./useCpuGameFlow");
const { useCpuPlayer } = await import("./useCpuPlayer");

function setup(): {
  flow: ReturnType<typeof useCpuGameFlow>;
  store: ReturnType<typeof useCpuGameStore>;
} {
  const app = useAppStore();
  app.cpuDifficulty = "beginner";
  app.cpuPlayerFirst = true;
  const { isThinking, generation, requestMove } = useCpuPlayer();
  const flow = useCpuGameFlow({
    requestMove,
    isThinking,
    cpuGeneration: generation,
    showDialogue: vi.fn(),
    showCoachMessage: vi.fn(),
    clearDialogue: vi.fn(),
    cpuCharacter: ref("fubuki") as never,
    initCharacter: vi.fn(),
    showForbiddenMark: vi.fn(),
    clearForbiddenMark: vi.fn(),
    showCutin: vi.fn(),
    hideCutin: vi.fn(),
    isCutinVisible: ref(false),
    getBoardAnnouncer: () => undefined,
  });
  return { flow, store: useCpuGameStore() };
}

function hasDuplicate(history: Position[]): boolean {
  const keys = history.map((p) => `${p.row},${p.col}`);
  return new Set(keys).size !== keys.length;
}

describe("CPU の手を待つ間の操作", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function playTwoMoves(
    flow: ReturnType<typeof useCpuGameFlow>,
  ): Promise<void> {
    flow.startGame();
    flow.handlePlaceStone({ row: 7, col: 7 });
    await vi.advanceTimersByTimeAsync(3000);
    flow.handlePlaceStone({ row: 7, col: 8 });
  }

  it.each([
    ["思考の演出待ち（100ms）", 50],
    ["最小待機（応答の後、2 秒まで）", 1000],
  ])("%s の待ったは効かず、CPU は 1 手だけ打つ", async (_label, waitMs) => {
    const { flow, store } = setup();
    await playTwoMoves(flow);
    await vi.advanceTimersByTimeAsync(waitMs);
    expect(flow.canUndoNow.value).toBe(false);
    flow.handleUndo();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.moveHistory).toHaveLength(4);
    expect(hasDuplicate(store.moveHistory)).toBe(false);
    expect(store.isPlayerTurn).toBe(true);
    expect(flow.canUndoNow.value).toBe(true);
  });

  it("CPU の手を待つ間に「もう一度」を押すと、前の対局への CPU の手は捨てる", async () => {
    const { flow, store } = setup();
    await playTwoMoves(flow);
    await vi.advanceTimersByTimeAsync(1000);
    flow.handleRematch();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.moveHistory).toHaveLength(0);
    expect(store.isPlayerTurn).toBe(true);
  });

  it("CPU の手が埋まった点でも、空いている点に打って手番をプレイヤーに返す", async () => {
    const { flow, store } = setup();
    flow.startGame();
    // 偽の CPU は「石の数」列の最下段に打つ。プレイヤーがそこを先に埋める
    flow.handlePlaceStone({ row: 14, col: 1 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.moveHistory).toHaveLength(2);
    expect(hasDuplicate(store.moveHistory)).toBe(false);
    expect(store.isPlayerTurn).toBe(true);
  });
});
