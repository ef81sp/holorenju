/**
 * 指導対局の評価の窓口（worker との受け渡し）
 *
 * docs/coach-mode/08-forced-win-only.md §3.5。評価は 2 種類の要求に分かれる。
 *
 * - 先読み（`precompute`）: プレイヤーの手番が始まったとき、着手前の盤だけで決まる
 *   部分（自分の詰みの検出と初手の検査）を先に走らせる。結果はここで局面をキーに
 *   1 件だけ持つ（worker は状態を持たない。作り直しても結果は消えない）
 * - 評価（`evaluateMove`）: 着手したとき、先読みの結果を添えて残りを走らせる
 *
 * worker の WASM 探索は途中で止められず、要求は届いた順に処理される。そのため
 * - 要求は常に 1 つずつ送る（先読みが走っている間の着手は、その応答を待つ）
 * - 要らなくなった探索が走っていたら worker を止めて作り直す（残すと新しい局面の
 *   先読みや評価がその後ろで待たされる）
 *
 * Vue には依らない（`useCoachEvaluator` が包む）。
 */

import type { CoachEvalResult, CoachPrecomputeResult } from "@/types/coach";
import type { ReviewEvalRequest } from "@/types/review";

/** この窓口が使う worker の最小の形（テストで偽物に差し替える）。 */
export interface WorkerLike {
  postMessage: (request: ReviewEvalRequest) => void;
  terminate: () => void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface CoachEvalClient {
  /**
   * 局面（プレイヤーの着手前の棋譜）の先読みを始める。同じ局面の結果を持っているか、
   * 既に走っていれば何もしない。
   */
  precompute: (positionHistory: string) => void;
  /**
   * 最終手（直前のプレイヤーの着手）を評価する。打ち切られたら null。
   */
  evaluateMove: (moveHistory: string) => Promise<CoachEvalResult | null>;
  /** 走っている評価を打ち切る（締切の超過）。先読みの結果は残す。 */
  abortEvaluation: () => void;
  /** 対局の区切り（中断・再戦・終局）。走っているものを止め、結果も捨てる。 */
  cancel: () => void;
  /** worker を止める（画面を離れるとき）。 */
  dispose: () => void;
}

interface Precompute {
  key: string;
  id: number;
  /** undefined = 走っている。null = 失敗した（先読みなしで評価する） */
  result: CoachPrecomputeResult | null | undefined;
  /** 応答を待っている評価（着手が先読みより先に来た場合） */
  waiters: (() => void)[];
}

interface PendingEval {
  id: number;
  resolve: (result: CoachEvalResult | null) => void;
  /** worker に要求を送ったか（先読みの応答を待っている間は false） */
  sent: boolean;
}

function warmupRequest(): ReviewEvalRequest {
  return { moveHistory: "", moveIndex: 0, playerFirst: true, warmup: true };
}

function splitMoves(history: string): string[] {
  return history.trim().split(/\s+/).filter(Boolean);
}

export function createCoachEvalClient(
  createWorker: () => WorkerLike,
): CoachEvalClient {
  let worker: WorkerLike | null = null;
  let nextId = 0;
  let pre: Precompute | null = null;
  let pendingEval: PendingEval | null = null;

  function startWorker(): void {
    worker = createWorker();
    worker.onmessage = (event): void => {
      handleMessage(event.data);
    };
    worker.postMessage(warmupRequest());
  }

  function restartWorker(): void {
    worker?.terminate();
    startWorker();
  }

  function post(request: ReviewEvalRequest): void {
    worker?.postMessage(request);
  }

  /** worker が探索中か（先読みが走っている、または評価を送って応答待ち）。 */
  function isWorkerBusy(): boolean {
    const precomputeRunning = pre !== null && pre.result === undefined;
    return precomputeRunning || pendingEval?.sent === true;
  }

  function dropPendingEval(): void {
    pendingEval?.resolve(null);
    pendingEval = null;
  }

  function handleMessage(data: unknown): void {
    if (!data || typeof data !== "object" || !("mode" in data)) {
      return;
    }
    const message = data as {
      mode: string;
      requestId?: number;
      result?: unknown;
    };
    if (message.mode === "coachPrecompute") {
      if (!pre || pre.id !== message.requestId) {
        return;
      }
      pre.result = (message.result as CoachPrecomputeResult | null) ?? null;
      const waiters = pre.waiters.splice(0);
      for (const waiter of waiters) {
        waiter();
      }
      return;
    }
    if (message.mode === "coachEval") {
      if (!pendingEval || pendingEval.id !== message.requestId) {
        return;
      }
      const { resolve } = pendingEval;
      pendingEval = null;
      resolve((message.result as CoachEvalResult | null) ?? null);
    }
  }

  function precompute(positionHistory: string): void {
    const key = splitMoves(positionHistory).join(" ");
    if (pre?.key === key) {
      return;
    }
    // 別の局面に変わった。古い探索（先読み・評価）が走っていれば止める。
    const busy = isWorkerBusy();
    dropPendingEval();
    if (busy) {
      restartWorker();
    }
    pre = { key, id: ++nextId, result: undefined, waiters: [] };
    post({
      moveHistory: key,
      moveIndex: 0,
      playerFirst: true,
      coachMode: "precompute",
      requestId: pre.id,
    });
  }

  function evaluateMove(moveHistory: string): Promise<CoachEvalResult | null> {
    const moves = splitMoves(moveHistory);
    const history = moves.join(" ");
    const moveIndex = moves.length - 1;
    const prefix = moves.slice(0, -1).join(" ");

    // 先行する評価は捨てる（走っていれば worker ごと止める）。
    if (pendingEval) {
      const wasSent = pendingEval.sent;
      dropPendingEval();
      if (wasSent) {
        restartWorker();
      }
    }
    // 着手前の局面の先読みでなければ使えない。走っていれば止める。
    if (pre && pre.key !== prefix) {
      if (pre.result === undefined) {
        restartWorker();
      }
      pre = null;
    }

    const id = ++nextId;
    return new Promise<CoachEvalResult | null>((resolve) => {
      const entry: PendingEval = { id, resolve, sent: false };
      pendingEval = entry;
      const send = (): void => {
        if (pendingEval !== entry) {
          return;
        }
        entry.sent = true;
        post({
          moveHistory: history,
          moveIndex,
          playerFirst: true,
          coachMode: "eval",
          coachPrecomputed: pre?.result ?? undefined,
          requestId: id,
        });
      };
      if (pre && pre.result === undefined) {
        // 先読みが走っている。応答を待ってから送る（要求は常に 1 つずつ）。
        pre.waiters.push(send);
      } else {
        send();
      }
    });
  }

  function abortEvaluation(): void {
    if (!pendingEval) {
      return;
    }
    const wasSent = pendingEval.sent;
    dropPendingEval();
    if (wasSent) {
      restartWorker();
    }
  }

  function cancel(): void {
    const busy = isWorkerBusy();
    dropPendingEval();
    pre = null;
    if (busy) {
      restartWorker();
    }
  }

  function dispose(): void {
    dropPendingEval();
    pre = null;
    worker?.terminate();
    worker = null;
  }

  startWorker();

  return { precompute, evaluateMove, abortEvaluation, cancel, dispose };
}
