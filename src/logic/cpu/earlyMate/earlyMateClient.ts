/**
 * 序盤即詰み問題の探索の窓口（worker との受け渡し）
 *
 * 判定（`src/logic/earlyMate/attackJudge`）が使う探索の口（`EarlyMateSearcher`）を、
 * worker 越しに実装する。
 *
 * - 局面の勝ち手順（`findWin`）は、局面（棋譜）をキーに覚える。第 2 段に入る前に
 *   先読みしておけば、入ったときにはもう手元にある。覚えるのは見つかった手順だけ
 *   （「無い」は、探索の失敗や打ち切りと区別が付かないので覚えない）
 * - WASM の探索は途中で止められない。問題を変える・やり直すときに探索が走って
 *   いたら、worker ごと止めて作り直す（`reset`）。残すと、次の要求がその後ろで待つ
 *
 * 打ち切られた要求は null で終わる（「手順が無い」と同じ値）。`reset` をまたいで
 * 結果を待っている呼び出し側は、自分が古くなっていないかを確かめてから結果を使うこと
 * （null を「詰みが見つからない」として画面に出さない）。
 *
 * Vue には依らない。
 */
import type {
  EarlyMateSearcher,
  EarlyMateWorkerRequest,
  EarlyMateWorkerResponse,
} from "@/types/earlyMate";
import type { Position } from "@/types/game";

import type { WorkerLike } from "../workerLike";

export interface EarlyMateClient extends EarlyMateSearcher {
  /** worker を作り、WASM を読み込ませる（画面を開いたときに呼ぶ）。 */
  warmup: () => void;
  /**
   * 問題を変える・やり直すとき。走っている探索があれば worker ごと止め、待っている
   * 要求は null で終える。終わっている探索の結果は残す。
   */
  reset: () => void;
  /** worker を止める（画面を離れるとき）。 */
  dispose: () => void;
}

type Line = Position[] | null;
/** 要求から番号を除いたもの。 */
type Search =
  | { earlyMate: "findWin"; history: string }
  | { earlyMate: "findWinFrom"; history: string; move: Position };

function isLineResponse(
  data: unknown,
): data is Extract<EarlyMateWorkerResponse, { mode: "earlyMateLine" }> {
  return (
    typeof data === "object" &&
    data !== null &&
    "mode" in data &&
    data.mode === "earlyMateLine"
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
  const pending = new Map<number, (line: Line) => void>();
  /** 局面ごとの勝ち手順（探索中のものと、見つかったもの） */
  const wins = new Map<string, Promise<Line>>();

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
      if (!isLineResponse(event.data)) {
        return;
      }
      const resolve = pending.get(event.data.requestId);
      pending.delete(event.data.requestId);
      resolve?.(event.data.line);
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

  function request(search: Search): Promise<Line> {
    if (disposed) {
      return Promise.resolve(null);
    }
    const requestId = nextId++;
    return new Promise<Line>((resolve) => {
      pending.set(requestId, resolve);
      (worker ?? startWorker()).postMessage({ ...search, requestId });
    });
  }

  return {
    warmup(): void {
      if (!worker && !disposed) {
        startWorker();
      }
    },
    findWin(history): Promise<Line> {
      const known = wins.get(history);
      if (known) {
        return known;
      }
      const promise = request({ earlyMate: "findWin", history }).then(
        (line) => {
          // 見つからなかった（または打ち切られた・失敗した）結果は覚えない
          if (line === null && wins.get(history) === promise) {
            wins.delete(history);
          }
          return line;
        },
      );
      wins.set(history, promise);
      return promise;
    },
    findWinFrom(history, move): Promise<Line> {
      return request({ earlyMate: "findWinFrom", history, move });
    },
    reset(): void {
      if (pending.size > 0) {
        stopWorker();
        failPending();
      }
    },
    dispose(): void {
      disposed = true;
      stopWorker();
      failPending();
    },
  };
}
