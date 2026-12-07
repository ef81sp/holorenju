/**
 * CPU Player Composable
 *
 * Web Workerを使用してCPUの着手を非同期で取得
 */

import { ref, onUnmounted, type Ref } from "vue";

import type { CpuRequest, CpuResponse, CpuDifficulty } from "@/types/cpu";
import type { BoardState } from "@/types/game";

import { fallbackPosition } from "@/logic/cpu/core/boardUtils";
// Viteの?workerサフィックスでWorkerをインポート
import CpuWorker from "@/logic/cpu/cpu.worker?worker";

/** 決して解決しない Promise の executor（破棄した画面からの要求に使う） */
function neverSettle(): void {
  // 何もしない
}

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
    /** 要求した盤（worker が失敗したとき、代わりの手を空点から選ぶ） */
    board: BoardState;
    resolve: (response: CpuResponse) => void;
  }[] = [];
  /** 画面を離れた後。要求に応えず、worker も作らない */
  let disposed = false;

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

      // エラー時は空いている点を返す（埋まった点を返すと、置けずに対局が止まる）
      const defaultResponse: CpuResponse = {
        position: (pending[0] && fallbackPosition(pending[0].board)) ?? {
          row: 7,
          col: 7,
        },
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
    if (disposed) {
      // 応えない（破棄した画面の呼び出し側は、もう結果を使わない）
      return new Promise<CpuResponse>(neverSettle);
    }
    const workerPromise = new Promise<CpuResponse>((resolve) => {
      const w = initWorker();
      isThinking.value = true;

      // この呼び出しに世代トークンを割り振る（呼び出し側が解決時に照合できる）
      generation.value += 1;
      pending.push({ generation: generation.value, board, resolve });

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
    disposed = true;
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
