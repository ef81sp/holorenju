/**
 * 指導対局モードの評価Composable
 *
 * docs/coach-mode/08-forced-win-only.md §3。
 *
 * 評価の中身は `review.worker` の `coachMode`（詰み探索だけ。`coach/coachEval`）、
 * 先読みと評価の順序・突き合わせは `coach/coachEvalClient` が持つ。ここは worker の
 * 生成と、画面を離れるときの後始末だけを担う。
 */

import { onUnmounted } from "vue";

import {
  createCoachEvalClient,
  type CoachEvalClient,
  type CoachPrecomputedListener,
  type WorkerLike,
} from "@/logic/cpu/coach/coachEvalClient";
import ReviewWorker from "@/logic/cpu/review.worker?worker";

export type UseCoachEvaluatorReturn = Omit<CoachEvalClient, "dispose">;

/** ブラウザの Worker を、窓口が使う最小の形に合わせる。 */
function createReviewWorker(): WorkerLike {
  const worker = new ReviewWorker();
  const adapter: WorkerLike = {
    postMessage: (request) => {
      worker.postMessage(request);
    },
    terminate: () => {
      worker.terminate();
    },
    onmessage: null,
    onerror: null,
  };
  worker.onmessage = (event: MessageEvent): void => {
    adapter.onmessage?.({ data: event.data });
  };
  worker.onerror = (): void => {
    adapter.onerror?.();
  };
  return adapter;
}

export function useCoachEvaluator(
  onPrecomputed?: CoachPrecomputedListener,
): UseCoachEvaluatorReturn {
  const { dispose, ...client } = createCoachEvalClient(
    createReviewWorker,
    onPrecomputed,
  );

  onUnmounted(dispose);

  return client;
}
