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

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { encodeEvalOptions, type WasmSearchEngine } from "../wasm/searchEngine";
import { EARLY_MATE_REPLY } from "./earlyMateLimits";
import { findHintLine } from "./findWin";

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
    case "reply":
      try {
        const engine = await getEngine();
        const { board, nextColor } = createBoardFromRecord(request.history);
        const { depth, timeLimitMs, maxNodes, evaluationOptions } =
          EARLY_MATE_REPLY;
        const found = engine.findBestMoveWithParams(
          board,
          nextColor as "black" | "white",
          depth,
          timeLimitMs,
          maxNodes,
          encodeEvalOptions(evaluationOptions),
        );
        return { mode: "earlyMateReply", requestId, move: found.position };
      } catch (error) {
        // 失敗は「手なし」で返す（対局 CPU の worker のように中央を返さない）
        console.error("Early Mate Worker error:", error);
        return { mode: "earlyMateReply", requestId, move: null };
      }
    case "findWin":
      try {
        const engine = await getEngine();
        const { board, nextColor } = createBoardFromRecord(request.history);
        const line = findHintLine(
          board,
          nextColor as "black" | "white",
          engine,
        );
        return { mode: "earlyMateLine", requestId, line };
      } catch (error) {
        console.error("Early Mate Worker error:", error);
        return { mode: "earlyMateLine", requestId, line: null };
      }
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}
