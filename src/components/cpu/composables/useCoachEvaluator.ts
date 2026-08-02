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

import type { Position } from "@/types/game";
import type {
  EvaluatedMove,
  ProspectDiff,
  ProspectSummary,
  ProspectSummaryResult,
  ReviewEvalRequest,
} from "@/types/review";

import ReviewWorker from "@/logic/cpu/review.worker?worker";
import { buildEvaluatedMove } from "@/logic/reviewLogic";

/** prospect サマリを全空点ぶん取得する指定（15×15）。 */
const PROSPECT_ALL_POINTS = 225;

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
 * prospect 内訳サマリのリクエストを構築する（テスト可能な純関数）。
 *
 * candidatePosition を渡すと moveIndex の実手の代わりにその手を置いた局面
 * （= 最善手後の盤面）のサマリを取る。省略時は moveIndex の実手を置いた局面。
 */
export function buildProspectRequest(
  moveHistory: string,
  moveIndex: number,
  playerFirst: boolean,
  requestId: number,
  candidatePosition?: Position,
): ReviewEvalRequest {
  return {
    moveHistory,
    moveIndex,
    playerFirst,
    prospectSummaryOnly: true,
    requestId,
    candidatePosition,
    // 全空点を取得する（探索なしの1パスなのでコストは無視できる）。
    // 上位N切り詰めだと「両者に価値がある拮抗点」がネットスコア相殺で
    // リストから消え、相手の脅威が残っているのに「消せる」と誤認する
    // （2026-08-02 の実プレイ: M12 後の L11 活三）。
    prospectMaxPoints: PROSPECT_ALL_POINTS,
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
  /**
   * betterMove 解説用（Phase 3/4）。最善手を打った後の盤面と実手を打った後の
   * 盤面それぞれの空点プロスペクト内訳サマリを取得して返す（解説生成はしない）。
   * cancel/worker 破棄で応答が得られない場合は null を解決する。
   */
  fetchProspectDiff: (
    moveHistory: string,
    playerFirst: boolean,
    bestMove: Position,
  ) => Promise<ProspectDiff | null>;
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
  // prospect サマリ応答を requestId で相関する（fetchProspectDiff は2件並走する）。
  const prospectPending = new Map<
    number,
    (summary: ProspectSummary | null) => void
  >();

  function handleMessage(data: unknown): void {
    if (!data || typeof data !== "object" || !("mode" in data)) {
      return;
    }
    const message = data as { mode: string; requestId?: number };
    // warmup 応答は評価結果ではないため無視する。
    if (message.mode === "warmup") {
      return;
    }
    // prospect サマリ応答は requestId で相関して解決する。
    if (message.mode === "prospectSummary") {
      const { requestId } = message;
      if (requestId === undefined) {
        return;
      }
      const resolve = prospectPending.get(requestId);
      if (resolve) {
        prospectPending.delete(requestId);
        const result = message as ProspectSummaryResult;
        resolve({
          perspective: result.perspective,
          points: result.points,
          truncated: result.truncated,
        });
      }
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

  /** 1局面分の prospect サマリを取得する。worker 破棄時は null。 */
  function requestProspectSummary(
    moveHistory: string,
    moveIndex: number,
    playerFirst: boolean,
    candidatePosition?: Position,
  ): Promise<ProspectSummary | null> {
    const id = ++generation;
    const w = ensureWorker();
    return new Promise<ProspectSummary | null>((resolve) => {
      prospectPending.set(id, resolve);
      w.postMessage(
        buildProspectRequest(
          moveHistory,
          moveIndex,
          playerFirst,
          id,
          candidatePosition,
        ),
      );
    });
  }

  async function fetchProspectDiff(
    moveHistory: string,
    playerFirst: boolean,
    bestMove: Position,
  ): Promise<ProspectDiff | null> {
    const moveIndex = lastMoveIndex(moveHistory);
    // 最善手後（candidatePosition=bestMove）と実手後（candidatePosition 省略）の2局面。
    const [best, played] = await Promise.all([
      requestProspectSummary(moveHistory, moveIndex, playerFirst, bestMove),
      requestProspectSummary(moveHistory, moveIndex, playerFirst),
    ]);
    if (!best || !played) {
      return null;
    }
    return { best, played };
  }

  /** prospect の未解決リクエストを null で解決してクリアする。 */
  function flushProspectPending(): void {
    for (const resolve of prospectPending.values()) {
      resolve(null);
    }
    prospectPending.clear();
  }

  function cancel(): void {
    // 進行中の評価を stale 化して破棄する。
    generation++;
    if (pending) {
      pending.resolve(null);
      pending = null;
    }
    flushProspectPending();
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
    flushProspectPending();
    worker?.terminate();
    worker = null;
  });

  return {
    evaluateMove,
    fetchProspectDiff,
    cancel,
  };
}
