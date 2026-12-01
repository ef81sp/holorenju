/**
 * worker 側の指導対局の要求の処理
 *
 * `review.worker` は `coachMode` を持つ要求をここへ渡すだけにして、指導対局の
 * 都合を振り返りの worker 本体に持ち込まない。worker は状態を持たない（先読みの
 * 結果は画面側の `coachEvalClient` が持ち、評価の要求に添えて送ってくる）。
 */

import type { CoachWorkerRequest, CoachWorkerResponse } from "@/types/coach";
import type { Position } from "@/types/game";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import type { WasmSearchEngine } from "../wasm/searchEngine";

import { executeCoachEval, precomputeCoachEval } from "./coachEval";

function splitMoves(history: string): string[] {
  return history.trim().split(/\s+/).filter(Boolean);
}

/**
 * @param getEngine WASM を読み込んで探索エンジンを返す（worker 側でキャッシュする）
 */
/** 棋譜の最後の手（無ければ undefined）。 */
function lastMoveOf(moves: string[]): Position | undefined {
  const last = moves[moves.length - 1];
  return last ? parseMove(last) : undefined;
}

export async function handleCoachRequest(
  request: CoachWorkerRequest,
  getEngine: () => Promise<WasmSearchEngine>,
): Promise<CoachWorkerResponse> {
  if (request.coachMode === "warmup") {
    try {
      await getEngine();
    } catch (error) {
      console.error("Review Worker coach warmup error:", error);
    }
    return { mode: "coachWarmup" };
  }

  const { requestId } = request;
  try {
    const engine = await getEngine();
    const moves = splitMoves(request.moveHistory);
    if (request.coachMode === "precompute") {
      const { board, nextColor } = createBoardFromRecord(moves.join(" "));
      return {
        mode: "coachPrecompute",
        requestId,
        result: precomputeCoachEval(
          board,
          nextColor as "black" | "white",
          engine,
          request.checkReply ? lastMoveOf(moves) : undefined,
        ),
      };
    }
    const played = moves[request.moveIndex];
    if (!played) {
      throw new Error(`実手がありません: moveIndex=${request.moveIndex}`);
    }
    const { board, nextColor } = createBoardFromRecord(
      moves.slice(0, request.moveIndex).join(" "),
    );
    return {
      mode: "coachEval",
      requestId,
      result: executeCoachEval(
        board,
        nextColor as "black" | "white",
        parseMove(played),
        engine,
        request.precomputed,
        // 予算 0 なら、受けの候補を 1 つも検査せずに「受け無し」で返る。
        request.skipDefense ? 0 : undefined,
      ),
    };
  } catch (error) {
    // 評価の失敗は「結果なし」で返す（指導が対局を壊さないこと最優先）。
    console.error("Review Worker coach error:", error);
    return request.coachMode === "precompute"
      ? { mode: "coachPrecompute", requestId, result: null }
      : { mode: "coachEval", requestId, result: null };
  }
}
