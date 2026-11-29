/**
 * CPU Player Composable
 *
 * Web Workerを使用してCPUの着手を非同期で取得
 */

import { ref, onUnmounted, type Ref } from "vue";

import type { CpuRequest, CpuResponse, CpuDifficulty } from "@/types/cpu";
import type { BoardState } from "@/types/game";

// Viteの?workerサフィックスでWorkerをインポート
import CpuWorker from "@/logic/cpu/cpu.worker?worker";

/** CPUの着手を待つ最小時間（ミリ秒） */
const MIN_CPU_WAIT_MS = 2000;

/**
 * useCpuPlayerの戻り値
 */
export interface UseCpuPlayerReturn {
  /** 思考中かどうか */
  isThinking: Ref<boolean>;
  /** 最後のレスポンス */
  lastResponse: Ref<CpuResponse | null>;
  /**
   * 最新の requestMove 呼び出しに割り振られた世代トークン。
   *
   * requestMove は Promise executor 内で同期的にこの値を更新するため、
   * 呼び出し直後に `generation.value` を読めばその呼び出しの世代が得られる。
   * 呼び出し側は解決時に世代を照合することで、undo 等で無効化された
   * 古い盤面への応手（stale 応答）を破棄できる。
   */
  generation: Ref<number>;
  /** 着手をリクエスト */
  requestMove: (
    board: BoardState,
    currentTurn: "black" | "white",
    difficulty: CpuDifficulty,
    skipMinWait?: boolean,
  ) => Promise<CpuResponse>;
  /** Workerを終了 */
  terminate: () => void;
}

/**
 * CPU Player Composable
 *
 * @returns Worker管理とCPU着手リクエスト機能
 */
export function useCpuPlayer(): UseCpuPlayerReturn {
  const isThinking = ref(false);
  const lastResponse = ref<CpuResponse | null>(null);
  const generation = ref(0);

  let worker: Worker | null = null;

  // 未解決リクエストの FIFO キュー。Worker はメッセージを投入順に処理するため、
  // 到着したレスポンスは最古の resolver に対応する。単一の pendingResolve を
  // 上書きする旧構造では、requestMove 連投時に古い盤面への応手が新しい呼び出しの
  // Promise を解決してしまう（応手が「化ける」）レースがあった。世代付きキューで
  // 各 Promise を必ず自身のリクエスト結果で解決する。
  const pending: {
    generation: number;
    resolve: (response: CpuResponse) => void;
  }[] = [];

  /** キュー先頭のリクエストを与えられたレスポンスで解決する */
  function resolveNext(response: CpuResponse): void {
    lastResponse.value = response;
    const entry = pending.shift();
    isThinking.value = pending.length > 0;
    entry?.resolve(response);
  }

  /**
   * Workerを初期化
   */
  function initWorker(): Worker {
    if (worker) {
      return worker;
    }

    worker = new CpuWorker();
    worker.onmessage = (event: MessageEvent<CpuResponse>) => {
      resolveNext(event.data);
    };

    worker.onerror = (error) => {
      console.error("CPU Worker error:", error);

      // エラー時はデフォルト位置を返す
      const defaultResponse: CpuResponse = {
        position: { row: 7, col: 7 },
        score: 0,
        thinkingTime: 0,
        depth: 0,
      };
      resolveNext(defaultResponse);
    };

    return worker;
  }

  /**
   * CPUに着手をリクエスト
   * @param skipMinWait trueの場合、最小待機時間をスキップして即座に結果を返す
   */
  function requestMove(
    board: BoardState,
    currentTurn: "black" | "white",
    difficulty: CpuDifficulty,
    skipMinWait = false,
  ): Promise<CpuResponse> {
    const workerPromise = new Promise<CpuResponse>((resolve) => {
      const w = initWorker();
      isThinking.value = true;

      // この呼び出しに世代トークンを割り振る（呼び出し側が解決時に照合できる）
      generation.value += 1;
      pending.push({ generation: generation.value, resolve });

      const request: CpuRequest = {
        board,
        currentTurn,
        difficulty,
      };

      w.postMessage(request);
    });

    // 設定で待機スキップ時はWorkerの結果のみ待つ
    if (skipMinWait) {
      return workerPromise;
    }

    // 両方完了するまで待つ = 遅い方まで待つ
    const minWaitPromise = new Promise<void>((resolve) => {
      setTimeout(resolve, MIN_CPU_WAIT_MS);
    });

    return Promise.all([workerPromise, minWaitPromise]).then(
      ([response]) => response,
    );
  }

  /**
   * Workerを終了
   */
  function terminate(): void {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    pending.length = 0;
    isThinking.value = false;
  }

  // コンポーネントのアンマウント時にWorkerを終了
  onUnmounted(() => {
    terminate();
  });

  return {
    isThinking,
    lastResponse,
    generation,
    requestMove,
    terminate,
  };
}
