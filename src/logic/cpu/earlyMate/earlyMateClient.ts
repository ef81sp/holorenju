/**
 * 序盤即詰み問題の探索の窓口（worker との受け渡し）
 *
 * 第 2 段の探索の口（`EarlyMateEngine`: CPU の受けの手・ヒントの勝ち手順）を、
 * worker 越しに実装する。
 *
 * - WASM の探索は途中で止められない。問題を変える・やり直すときに探索が走って
 *   いたら、worker ごと止めて作り直す（`reset`）。残すと、次の要求がその後ろで待つ
 *
 * 打ち切られた要求は null で終わる（「手が無い」「手順が無い」と同じ値）。`reset` を
 * またいで結果を待っている呼び出し側は、自分が古くなっていないかを確かめてから結果を
 * 使うこと（null を「詰みが見つからない」として画面に出さない）。
 *
 * Vue には依らない。
 */
import type {
  EarlyMateEngine,
  EarlyMateSearcher,
  EarlyMateWorkerRequest,
  EarlyMateWorkerResponse,
} from "@/types/earlyMate";
import type { Position } from "@/types/game";

import type { WorkerLike } from "../workerLike";

export interface EarlyMateClient extends EarlyMateEngine, EarlyMateSearcher {
  /** worker を作り、WASM を読み込ませる（画面を開いたときに呼ぶ）。 */
  warmup: () => void;
  /**
   * 問題を変える・やり直すとき。走っている探索があれば worker ごと止め、待っている
   * 要求は null で終え、新しい worker をその場で作って読み込ませておく（次の要求に
   * 読み込みの時間を乗せない）。終わっている探索の結果は残す。
   */
  reset: () => void;
  /** worker を止める（画面を離れるとき）。 */
  dispose: () => void;
}

/** 探索の要求（番号を除いたもの）。 */
type Search = DistributiveOmit<
  Exclude<EarlyMateWorkerRequest, { earlyMate: "warmup" }>,
  "requestId"
>;
type DistributiveOmit<T, K extends keyof T> = T extends unknown
  ? Omit<T, K>
  : never;
/** 番号つきの応答。 */
type SearchResponse = Exclude<
  EarlyMateWorkerResponse,
  { mode: "earlyMateWarmup" }
>;

function isSearchResponse(data: unknown): data is SearchResponse {
  return (
    typeof data === "object" &&
    data !== null &&
    "mode" in data &&
    (data.mode === "earlyMateLine" || data.mode === "earlyMateReply") &&
    "requestId" in data
  );
}

export function createEarlyMateClient(
  createWorker: () => WorkerLike<EarlyMateWorkerRequest>,
): EarlyMateClient {
  let worker: WorkerLike<EarlyMateWorkerRequest> | null = null;
  let nextId = 0;
  /** 画面を離れた後は、worker を作り直さない */
  let disposed = false;
  /** 応答を待っている要求（番号は使い回さないので、古い worker の応答は当たらない） */
  const pending = new Map<number, (response: SearchResponse | null) => void>();

  /** 待っている要求をすべて null で終える。 */
  function failPending(): void {
    const waiting = [...pending.values()];
    pending.clear();
    for (const resolve of waiting) {
      resolve(null);
    }
  }

  function stopWorker(): void {
    worker?.terminate();
    worker = null;
  }

  function startWorker(): WorkerLike<EarlyMateWorkerRequest> {
    const created = createWorker();
    created.onmessage = (event): void => {
      if (!isSearchResponse(event.data)) {
        return;
      }
      const resolve = pending.get(event.data.requestId);
      pending.delete(event.data.requestId);
      resolve?.(event.data);
    };
    created.onerror = (): void => {
      // 作り直した後に、止めた古い worker のエラーが届いても無視する。
      if (worker === created) {
        stopWorker();
        failPending();
      }
    };
    created.postMessage({ earlyMate: "warmup" });
    worker = created;
    return created;
  }

  /**
   * 要求を送り、応答から値を取り出す。打ち切り・失敗・種類の違う応答は null。
   */
  function request<T>(
    search: Search,
    pick: (response: SearchResponse) => T | null,
  ): Promise<T | null> {
    if (disposed) {
      return Promise.resolve(null);
    }
    const requestId = nextId++;
    return new Promise<T | null>((resolve) => {
      pending.set(requestId, (response) => {
        resolve(response ? pick(response) : null);
      });
      (worker ?? startWorker()).postMessage({ ...search, requestId });
    });
  }

  const lineOf = (response: SearchResponse): Position[] | null =>
    response.mode === "earlyMateLine" ? response.line : null;

  return {
    warmup(): void {
      if (!worker && !disposed) {
        startWorker();
      }
    },
    reply(history): Promise<Position | null> {
      return request({ earlyMate: "reply", history }, (response) =>
        response.mode === "earlyMateReply" ? response.move : null,
      );
    },
    findWin(history): Promise<Position[] | null> {
      return request({ earlyMate: "findWin", history }, lineOf);
    },
    findWinFrom(history, move): Promise<Position[] | null> {
      return request({ earlyMate: "findWinFrom", history, move }, lineOf);
    },
    reset(): void {
      if (pending.size > 0) {
        stopWorker();
        failPending();
        if (!disposed) {
          startWorker();
        }
      }
    },
    dispose(): void {
      disposed = true;
      stopWorker();
      failPending();
    },
  };
}
