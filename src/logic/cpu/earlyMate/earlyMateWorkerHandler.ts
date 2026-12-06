/**
 * worker 側の序盤即詰み問題の要求の処理
 *
 * worker は状態を持たない。局面は棋譜の文字列で受け、要求のたびに盤を作る
 * （勝ち手順の使い回しは、画面側の `earlyMateClient` が持つ）。
 */
import type {
  EarlyMateWorkerRequest,
  EarlyMateWorkerResponse,
} from "@/types/earlyMate";
import type { BoardState } from "@/types/game";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import { encodeEvalOptions, type WasmSearchEngine } from "../wasm/searchEngine";
import { EARLY_MATE_REPLY, isLostScore } from "./earlyMateLimits";
import { findHintLine } from "./findWin";
import { prolongLostReply } from "./prolongReply";

/**
 * 棋譜の局面（次に打つ側）で探す。失敗は null で返す（対局 CPU の worker のように
 * 中央を返さない。画面は null を「手が取れない」「示せない」として扱う）。
 */
async function atPosition<T>(
  history: string,
  getEngine: () => Promise<WasmSearchEngine>,
  search: (
    board: BoardState,
    color: "black" | "white",
    engine: WasmSearchEngine,
  ) => T | null,
): Promise<T | null> {
  try {
    const engine = await getEngine();
    const { board, nextColor } = createBoardFromRecord(history);
    return search(board, nextColor as "black" | "white", engine);
  } catch (error) {
    console.error("Early Mate Worker error:", error);
    return null;
  }
}

/**
 * @param getEngine WASM を読み込んで探索エンジンを返す（worker 側でキャッシュする）
 */
export async function handleEarlyMateRequest(
  request: EarlyMateWorkerRequest,
  getEngine: () => Promise<WasmSearchEngine>,
): Promise<EarlyMateWorkerResponse> {
  if (request.earlyMate === "warmup") {
    try {
      await getEngine();
    } catch (error) {
      console.error("Early Mate Worker warmup error:", error);
    }
    return { mode: "earlyMateWarmup" };
  }

  const { requestId } = request;
  switch (request.earlyMate) {
    case "reply": {
      const { depth, timeLimitMs, maxNodes, evaluationOptions, prolongMs } =
        EARLY_MATE_REPLY;
      const threat = request.history.trim().split(/\s+/).at(-1);
      const move = await atPosition(
        request.history,
        getEngine,
        (board, color, engine) => {
          const { position, score } = engine.findBestMoveWithParams(
            board,
            color,
            depth,
            timeLimitMs,
            maxNodes,
            encodeEvalOptions(evaluationOptions),
          );
          // 負けと読んだ CPU は粘りの長さを比べないので、いちばん粘る受けに差し替える
          if (!position || !threat || !isLostScore(score)) {
            return position;
          }
          return prolongLostReply({
            board,
            defender: color,
            threat: parseMove(threat),
            fallback: position,
            engine,
            budgetMs: prolongMs,
          });
        },
      );
      return { mode: "earlyMateReply", requestId, move };
    }
    case "findWin": {
      const line = await atPosition(request.history, getEngine, findHintLine);
      return { mode: "earlyMateLine", requestId, line };
    }
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}
