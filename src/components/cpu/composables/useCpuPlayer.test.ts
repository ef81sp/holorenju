/**
 * useCpuPlayer Composable Tests
 *
 * Web Workerをモックしてテスト
 */

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { nextTick } from "vue";

import type { CpuResponse } from "@/types/cpu";
import type { BoardState } from "@/types/game";

import { createEmptyBoard } from "@/logic/renjuRules";

// Web Workerのモック
class MockWorker {
  /** 作られた数 */
  static created = 0;
  /** true なら次の要求で onerror を起こす */
  static failNext = false;

  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((error: ErrorEvent) => void) | null = null;

  constructor() {
    MockWorker.created++;
  }

  postMessage(_data: unknown): void {
    if (MockWorker.failNext) {
      MockWorker.failNext = false;
      setTimeout(() => this.onerror?.(new Event("error") as ErrorEvent), 10);
      return;
    }
    // 非同期でレスポンスを返す
    setTimeout(() => {
      const response: CpuResponse = {
        position: { row: 7, col: 7 },
        score: 100,
        thinkingTime: 50,
        depth: 2,
      };
      if (this.onmessage) {
        this.onmessage({ data: response } as MessageEvent);
      }
    }, 10);
  }

  // eslint-disable-next-line class-methods-use-this
  terminate(): void {
    // No-op for mock
  }
}

// Workerモジュールをモック
vi.mock("@/logic/cpu/cpu.worker?worker", () => ({
  default: MockWorker,
}));

// onUnmountedをモック（composable外でテストするため）
vi.mock("vue", async () => {
  const actual = await vi.importActual("vue");
  return {
    ...actual,
    onUnmounted: vi.fn(),
  };
});

// useCpuPlayerをモックの後にインポート
const { useCpuPlayer } = await import("./useCpuPlayer");
const { onUnmounted } = await import("vue");

describe("useCpuPlayer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("初期状態ではisThinkingはfalse", () => {
    const { isThinking } = useCpuPlayer();
    expect(isThinking.value).toBe(false);
  });

  it("初期状態ではlastResponseはnull", () => {
    const { lastResponse } = useCpuPlayer();
    expect(lastResponse.value).toBeNull();
  });

  it("requestMoveを呼び出すとisThinkingがtrueになる", async () => {
    const { isThinking, requestMove } = useCpuPlayer();
    const board: BoardState = createEmptyBoard();

    const promise = requestMove(board, "black", "beginner", true);

    // リクエスト直後はthinking中
    expect(isThinking.value).toBe(true);

    // タイマーを進めてレスポンスを受け取る
    await vi.advanceTimersByTimeAsync(20);
    await promise;
    await nextTick();

    // レスポンス後はthinking終了
    expect(isThinking.value).toBe(false);
  });

  it("requestMoveはCpuResponseを返す", async () => {
    const { requestMove } = useCpuPlayer();
    const board: BoardState = createEmptyBoard();

    const promise = requestMove(board, "black", "easy", true);
    await vi.advanceTimersByTimeAsync(20);
    const response = await promise;

    expect(response).toEqual({
      position: { row: 7, col: 7 },
      score: 100,
      thinkingTime: 50,
      depth: 2,
    });
  });

  it("レスポンス後にlastResponseが更新される", async () => {
    const { lastResponse, requestMove } = useCpuPlayer();
    const board: BoardState = createEmptyBoard();

    const promise = requestMove(board, "black", "medium", true);
    await vi.advanceTimersByTimeAsync(20);
    await promise;

    expect(lastResponse.value).not.toBeNull();
    expect(lastResponse.value?.position).toEqual({ row: 7, col: 7 });
  });

  it("terminateを呼び出すとisThinkingがfalseになる", () => {
    const { isThinking, requestMove, terminate } = useCpuPlayer();
    const board: BoardState = createEmptyBoard();

    // リクエスト開始（Promiseは無視）
    requestMove(board, "black", "hard", true).catch(() => {
      // Workerが終了されるためエラーになる可能性がある
    });
    expect(isThinking.value).toBe(true);

    // 終了
    terminate();
    expect(isThinking.value).toBe(false);
  });

  it("複数回のrequestMoveを正しく処理する", async () => {
    const { requestMove, lastResponse } = useCpuPlayer();
    const board: BoardState = createEmptyBoard();

    // 1回目
    const promise1 = requestMove(board, "black", "beginner", true);
    await vi.advanceTimersByTimeAsync(20);
    await promise1;

    expect(lastResponse.value?.depth).toBe(2);

    // 2回目
    const promise2 = requestMove(board, "white", "medium", true);
    await vi.advanceTimersByTimeAsync(20);
    await promise2;

    expect(lastResponse.value?.depth).toBe(2);
  });

  describe("最小待機時間", () => {
    it("skipMinWait=trueの場合、思考完了後すぐに結果が返る", async () => {
      const { requestMove } = useCpuPlayer();
      const board: BoardState = createEmptyBoard();

      const startTime = Date.now();
      const promise = requestMove(board, "black", "beginner", true);

      // Workerのレスポンス時間（10ms）だけ進める
      await vi.advanceTimersByTimeAsync(20);
      await promise;

      // 2.5秒待機しないことを確認（タイマーを進めた時間が短い）
      const elapsed = Date.now() - startTime;
      expect(elapsed).toBeLessThan(100);
    });

    it("skipMinWait=falseの場合、最小2秒待機する", async () => {
      const { requestMove } = useCpuPlayer();
      const board: BoardState = createEmptyBoard();

      const promise = requestMove(board, "black", "beginner", false);

      // Workerは10msで完了するが、まだPromiseは解決しない
      await vi.advanceTimersByTimeAsync(20);

      let resolved = false;
      promise.then(() => {
        resolved = true;
      });

      // 1秒経過時点ではまだ解決しない
      await vi.advanceTimersByTimeAsync(1000);
      expect(resolved).toBe(false);

      // 2秒経過すると解決する
      await vi.advanceTimersByTimeAsync(1000);
      await promise;
      expect(resolved).toBe(true);
    });

    it("デフォルトでskipMinWait=falseとして動作する", async () => {
      const { requestMove } = useCpuPlayer();
      const board: BoardState = createEmptyBoard();

      const promise = requestMove(board, "black", "beginner");

      // Workerは10msで完了するが、まだPromiseは解決しない
      await vi.advanceTimersByTimeAsync(20);

      let resolved = false;
      promise.then(() => {
        resolved = true;
      });

      // 1秒経過時点ではまだ解決しない
      await vi.advanceTimersByTimeAsync(1000);
      expect(resolved).toBe(false);

      // 2秒経過すると解決する
      await vi.advanceTimersByTimeAsync(1000);
      await promise;
      expect(resolved).toBe(true);
    });
  });

  describe("失敗と破棄", () => {
    it("worker が失敗したら、空いている点を返す（埋まった天元を返さない）", async () => {
      const { requestMove } = useCpuPlayer();
      const board: BoardState = createEmptyBoard();
      board[7]![7] = "black";
      MockWorker.failNext = true;
      const promise = requestMove(board, "white", "beginner", true);
      await vi.advanceTimersByTimeAsync(20);
      const { position } = await promise;
      expect(board[position.row]![position.col]).toBeNull();
    });

    it("画面を離れた後の要求では worker を作らず、応答もしない", async () => {
      vi.mocked(onUnmounted).mockClear();
      const { requestMove } = useCpuPlayer();
      const unmount = vi.mocked(onUnmounted).mock.calls[0]?.[0];
      unmount?.();
      const before = MockWorker.created;
      const resolved = vi.fn();
      requestMove(createEmptyBoard(), "black", "beginner", true)
        .then(resolved)
        .catch(resolved);
      await vi.advanceTimersByTimeAsync(3000);
      expect(MockWorker.created).toBe(before);
      expect(resolved).not.toHaveBeenCalled();
    });
  });
});
