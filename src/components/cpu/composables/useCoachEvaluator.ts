/**
 * 指導対局モードの単発評価Composable
 *
 * docs/coach-mode/01-phase1-evaluator.md §2.2。
 *
 * `useReviewEvaluator` はバッチ解析（全手キュー + worker プール + 進捗）特化のため、
 * coach は別 composable とする。worker（review.worker.ts）とメッセージ型は共有する。
 *
 * - worker は対局開始時に1つ生成して常駐し、生成直後に warmup を送る
 * - `evaluateMove` は最終手を coach プロファイルの fullEval で評価し、reviewLogic の
 *   補正を通した `EvaluatedMove`（被詰み候補を除外して bestMove を再計算済み）を返す
 * - `cancel` のセマンティクスは「terminate + 即再生成 + warmup」。worker の同期 WASM
 *   探索はメッセージでは中断できないため、結果無視だけでは次の評価が詰まる
 * - リクエストに世代トークン（requestId）を付け、stale な応答（打ち直し前の局面への
 *   評価結果）を捨てる
 */

import { onUnmounted } from "vue";

import type { EvaluatedMove, ReviewEvalRequest } from "@/types/review";

import ReviewWorker from "@/logic/cpu/review.worker?worker";
import { buildEvaluatedMove } from "@/logic/reviewLogic";

/**
 * coach 単発評価のリクエストを構築する（テスト可能な純関数）。
 *
 * 最終手（直前のプレイヤー着手 = moveIndex）を coach プロファイルで評価する。
 */
export function buildCoachEvalRequest(
  moveHistory: string,
  moveIndex: number,
  playerFirst: boolean,
  requestId: number,
): ReviewEvalRequest {
  return {
    moveHistory,
    moveIndex,
    playerFirst,
    coach: true,
    requestId,
  };
}

/** warmup リクエストを構築する（探索はせず preload のみ）。 */
export function buildWarmupRequest(): ReviewEvalRequest {
  return {
    moveHistory: "",
    moveIndex: 0,
    playerFirst: true,
    warmup: true,
  };
}

/**
 * 応答が stale（現世代と一致しない）かどうか（テスト可能な純関数）。
 *
 * requestId が undefined（coach 以外の応答）も stale 扱いにする。
 */
export function isStaleResponse(
  responseId: number | undefined,
  currentId: number,
): boolean {
  return responseId !== currentId;
}

/** 棋譜文字列の最終手インデックス（= 直前の着手）。 */
function lastMoveIndex(moveHistory: string): number {
  return moveHistory.trim().split(/\s+/).length - 1;
}

export interface UseCoachEvaluatorReturn {
  /**
   * 最終手（直前のプレイヤー着手）を評価し、補正済み EvaluatedMove を返す。
   * 途中で cancel / 新しい評価に置き換えられた場合は null を解決する。
   */
  evaluateMove: (
    moveHistory: string,
    playerFirst: boolean,
  ) => Promise<EvaluatedMove | null>;
  /** 進行中の評価を破棄する（terminate + 再生成 + warmup）。 */
  cancel: () => void;
}

/**
 * 指導対局モードの単発評価Composable
 */
export function useCoachEvaluator(): UseCoachEvaluatorReturn {
  let worker: Worker | null = null;
  let generation = 0;
  let pending: {
    id: number;
    resolve: (move: EvaluatedMove | null) => void;
    moveHistory: string;
    playerFirst: boolean;
  } | null = null;

  function handleMessage(data: unknown): void {
    if (!data || typeof data !== "object" || !("mode" in data)) {
      return;
    }
    const message = data as { mode: string; requestId?: number };
    // warmup 応答は評価結果ではないため無視する。
    if (message.mode === "warmup") {
      return;
    }
    if (!pending || isStaleResponse(message.requestId, pending.id)) {
      return;
    }
    const current = pending;
    pending = null;
    if (message.mode === "fullEval") {
      current.resolve(
        buildEvaluatedMove(
          data as Parameters<typeof buildEvaluatedMove>[0],
          current.moveHistory,
          current.playerFirst,
        ),
      );
    } else {
      // coach は fullEval のみ要求する。想定外のモードは null で解決（防御）。
      current.resolve(null);
    }
  }

  function createWorker(): void {
    worker = new ReviewWorker();
    worker.onmessage = (event: MessageEvent): void => {
      handleMessage(event.data);
    };
    worker.postMessage(buildWarmupRequest());
  }

  function ensureWorker(): Worker {
    if (!worker) {
      createWorker();
    }
    return worker!;
  }

  function evaluateMove(
    moveHistory: string,
    playerFirst: boolean,
  ): Promise<EvaluatedMove | null> {
    // 先行する評価は stale とみなして破棄する。
    if (pending) {
      pending.resolve(null);
      pending = null;
    }
    const id = ++generation;
    const moveIndex = lastMoveIndex(moveHistory);
    const w = ensureWorker();
    return new Promise<EvaluatedMove | null>((resolve) => {
      pending = { id, resolve, moveHistory, playerFirst };
      w.postMessage(
        buildCoachEvalRequest(moveHistory, moveIndex, playerFirst, id),
      );
    });
  }

  function cancel(): void {
    // 進行中の評価を stale 化して破棄する。
    generation++;
    if (pending) {
      pending.resolve(null);
      pending = null;
    }
    // 同期 WASM 探索はメッセージで止められないため terminate + 再生成する。
    worker?.terminate();
    worker = null;
    createWorker();
  }

  // 対局開始時に常駐 worker を1つ生成し warmup する。
  createWorker();

  onUnmounted(() => {
    if (pending) {
      pending.resolve(null);
      pending = null;
    }
    worker?.terminate();
    worker = null;
  });

  return {
    evaluateMove,
    cancel,
  };
}
