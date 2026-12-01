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
 * worker は最初の要求が来るまで作らない（指導オフの対局では作られない）。
 *
 * Vue には依らない（`useCoachEvaluator` が包む）。
 */

import type {
  CoachEvalResult,
  CoachPrecomputeResult,
  CoachWorkerRequest,
} from "@/types/coach";

/** この窓口が使う worker の最小の形（テストで偽物に差し替える）。 */
export interface WorkerLike {
  postMessage: (request: CoachWorkerRequest) => void;
  terminate: () => void;
  onmessage: ((event: { data: unknown }) => void) | null;
  /** worker が異常終了したとき（読み込みの失敗、捕まえられなかった例外） */
  onerror: (() => void) | null;
}

export interface CoachEvalClient {
  /**
   * 局面（プレイヤーの着手前の棋譜）の先読みを始める。同じ局面の結果を持っているか、
   * 既に走っていれば何もしない。
   *
   * @param options.checkReply 最後の手（相手の手）が相手の詰みの初手かも調べる。
   *   同じ局面の先読みは 1 回だけなので、その局面の最初の呼び出しで指定すること
   *   （指定なしで先に呼ぶと、後からの指定は無視される）
   */
  precompute: (
    positionHistory: string,
    options?: { checkReply?: boolean },
  ) => void;
  /**
   * 最終手（直前のプレイヤーの着手）を評価する。打ち切られたら null。
   *
   * @param options.skipDefense 受けの検査を省く（結果の `safeDefense` は null）
   */
  evaluateMove: (
    moveHistory: string,
    options?: { skipDefense?: boolean },
  ) => Promise<CoachEvalResult | null>;
  /**
   * 評価を打ち切る（締切の超過）。評価が待っている先読みも含め、走っている探索は
   * worker ごと止める。終わっている先読みの結果は残す。
   */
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

function splitMoves(history: string): string[] {
  return history.trim().split(/\s+/).filter(Boolean);
}

/**
 * 先読みが終わったときの通知。評価の応答待ちとは別に、結果が届いたその場で呼ぶ
 * （着手前に詰みを知らせるヒントが使う）。保持済みの結果を使い回すときは呼ばない。
 */
export type CoachPrecomputedListener = (
  positionHistory: string,
  result: CoachPrecomputeResult,
) => void;

export function createCoachEvalClient(
  createWorker: () => WorkerLike,
  onPrecomputed?: CoachPrecomputedListener,
): CoachEvalClient {
  let worker: WorkerLike | null = null;
  let nextId = 0;
  let pre: Precompute | null = null;
  let pendingEval: PendingEval | null = null;

  function startWorker(): WorkerLike {
    const created = createWorker();
    created.onmessage = (event): void => {
      handleMessage(event.data);
    };
    created.onerror = (): void => {
      // 作り直した後に、止めた古い worker のエラーが届いても無視する。
      if (worker === created) {
        handleWorkerError();
      }
    };
    created.postMessage({ coachMode: "warmup" });
    worker = created;
    return created;
  }

  function stopWorker(): void {
    worker?.terminate();
    worker = null;
  }

  function post(request: CoachWorkerRequest): void {
    (worker ?? startWorker()).postMessage(request);
  }

  function isPrecomputeRunning(): boolean {
    return pre !== null && pre.result === undefined;
  }

  /** worker が探索中か（先読みが走っている、または評価を送って応答待ち）。 */
  function isWorkerBusy(): boolean {
    return isPrecomputeRunning() || pendingEval?.sent === true;
  }

  function dropPendingEval(): void {
    pendingEval?.resolve(null);
    pendingEval = null;
  }

  /** 走っている先読みを捨てる（終わっている結果は残す）。 */
  function dropRunningPrecompute(): void {
    if (isPrecomputeRunning()) {
      pre = null;
    }
  }

  /**
   * worker が探索中なら止める。次の要求で作り直される。
   * 呼ぶ側は、止めた探索に対応する待ち（評価・先読み）を先に片付けておく。
   */
  function stopIfBusy(wasBusy: boolean): void {
    if (wasBusy) {
      stopWorker();
    }
  }

  function handleWorkerError(): void {
    // 応答はもう来ない。待っているものを「結果なし」で片付け、次の要求で作り直す。
    dropPendingEval();
    dropRunningPrecompute();
    stopWorker();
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
      if (pre.result) {
        onPrecomputed?.(pre.key, pre.result);
      }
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

  function precompute(
    positionHistory: string,
    options?: { checkReply?: boolean },
  ): void {
    const key = splitMoves(positionHistory).join(" ");
    if (pre?.key === key) {
      return;
    }
    // 別の局面に変わった。古い探索（先読み・評価）が走っていれば止める。
    const wasBusy = isWorkerBusy();
    dropPendingEval();
    stopIfBusy(wasBusy);
    pre = { key, id: ++nextId, result: undefined, waiters: [] };
    post({
      coachMode: "precompute",
      requestId: pre.id,
      moveHistory: key,
      ...(options?.checkReply ? { checkReply: true } : {}),
    });
  }

  function evaluateMove(
    moveHistory: string,
    options?: { skipDefense?: boolean },
  ): Promise<CoachEvalResult | null> {
    const moves = splitMoves(moveHistory);
    const history = moves.join(" ");
    const moveIndex = moves.length - 1;
    const prefix = moves.slice(0, -1).join(" ");

    // 先行する評価は捨てる（走っていれば worker ごと止める）。
    if (pendingEval) {
      const wasSent = pendingEval.sent;
      dropPendingEval();
      stopIfBusy(wasSent);
    }
    // 着手前の局面の先読みでなければ使えない。走っていれば止める。
    if (pre && pre.key !== prefix) {
      stopIfBusy(isPrecomputeRunning());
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
          coachMode: "eval",
          requestId: id,
          moveHistory: history,
          moveIndex,
          precomputed: pre?.result ?? undefined,
          ...(options?.skipDefense ? { skipDefense: true } : {}),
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
    // 評価そのものか、評価が待っている先読みが走っている。どちらも止める。
    const wasBusy = isWorkerBusy();
    dropPendingEval();
    dropRunningPrecompute();
    stopIfBusy(wasBusy);
  }

  function cancel(): void {
    const wasBusy = isWorkerBusy();
    dropPendingEval();
    pre = null;
    stopIfBusy(wasBusy);
  }

  function dispose(): void {
    dropPendingEval();
    pre = null;
    stopWorker();
  }

  return { precompute, evaluateMove, abortEvaluation, cancel, dispose };
}
