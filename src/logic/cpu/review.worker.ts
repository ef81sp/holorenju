/**
 * 振り返り評価用 Web Worker
 *
 * 1手を受け取り、その局面でhard準拠の探索を実行して評価結果を返す
 *
 * Viteの?workerサフィックスでインポートして使用:
 * import ReviewWorker from './review.worker?worker'
 */

import type { CoachEvalResponse, CoachPrecomputeResponse } from "@/types/coach";
import type {
  FullEvalResult,
  LightEvalResult,
  ProspectSummaryResult,
  ReviewEvalRequest,
  VCTCheckResult,
  WarmupResult,
} from "@/types/review";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import type { WasmModuleContext } from "./wasm/types";

import { isWithinBookRange } from "./bookGate";
import { executeCoachEval, precomputeCoachEval } from "./coach/coachEval";
import { countStones } from "./core/boardUtils";
// 注釈専用API（isBookMove）のみを import する。着手API（getBookMove）は
// import しない（opening-book-2026-07-16.md §3: 振り返りの着手選択には
// ブックを使わない構造を保つ）。
import { isBookMove, preloadOpeningBook } from "./openingBook";
import { checkForcedLossVCTOnly } from "./review/forcedLossCheck";
import { detectForcedWin } from "./review/forcedWinDetection";
import { executeFullEval } from "./review/fullEval";
import { preloadForbiddenWasm } from "./wasm/forbiddenAdapter";
import { loadWasmModule } from "./wasm/loader";
import { WasmSearchEngine } from "./wasm/searchEngine";
// #37 P3 PR4: 脅威検出も Zig 単一ソース経由に。#43 PR-6 で pure-wasm 化（フォールバックなし）。
import { detectOpponentThreats, preloadThreatWasm } from "./wasm/threatAdapter";

/** WASM モジュール（初回ロード後にキャッシュ） */
let cachedWasm: WasmModuleContext | null = null;

/** prospectSummaryOnly の既定取得点数（docs/coach-mode/04 §3.1）。 */
const DEFAULT_PROSPECT_MAX_POINTS = 16;

async function getWasmModule(): Promise<WasmModuleContext> {
  if (cachedWasm) {
    return cachedWasm;
  }
  // #43 PR-6: 判定アダプタは pure-wasm 化済み。threat（四/活三/ミセ）と forbidden（禁手）の
  // 両 thin wasm を mount/利用前に await でロードする（フォールバックが無いため必須）。
  cachedWasm = await loadWasmModule();
  await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  return cachedWasm;
}

self.onmessage = async (event: MessageEvent<ReviewEvalRequest>) => {
  const {
    moveHistory,
    moveIndex,
    playerFirst: _playerFirst,
    isLightEval,
    vctCheckOnly,
    skipStoneThreshold,
    candidatePosition,
    preciseAnalysis,
    coach,
    coachMode,
    coachPrecomputed,
    warmup,
    requestId,
    prospectSummaryOnly,
    prospectMaxPoints,
  } = event.data;

  // warmup（docs/coach-mode/01 §2.2）: WASM・thin wasm・ブックを preload するだけ。
  // 探索はせず、初回評価にロードコストが乗らないようにする。
  if (warmup) {
    try {
      await getWasmModule();
      await preloadOpeningBook();
    } catch (error) {
      console.error("Review Worker warmup error:", error);
    }
    const response: WarmupResult = { mode: "warmup", requestId };
    self.postMessage(response);
    return;
  }

  // 指導対局の評価（詰み探索だけ。docs/coach-mode/08 §3）。中身は coach/coachEval。
  if (coachMode) {
    try {
      const searchEngine = new WasmSearchEngine(await getWasmModule());
      const moves = moveHistory.trim().split(/\s+/).filter(Boolean);
      if (coachMode === "precompute") {
        const { board, nextColor } = createBoardFromRecord(moves.join(" "));
        const response: CoachPrecomputeResponse = {
          mode: "coachPrecompute",
          requestId,
          result: precomputeCoachEval(
            board,
            nextColor as "black" | "white",
            searchEngine,
          ),
        };
        self.postMessage(response);
        return;
      }
      const played = moves[moveIndex];
      if (!played) {
        throw new Error(`実手がありません: moveIndex=${moveIndex}`);
      }
      const { board, nextColor } = createBoardFromRecord(
        moves.slice(0, moveIndex).join(" "),
      );
      const response: CoachEvalResponse = {
        mode: "coachEval",
        requestId,
        result: executeCoachEval(
          board,
          nextColor as "black" | "white",
          parseMove(played),
          searchEngine,
          coachPrecomputed,
        ),
      };
      self.postMessage(response);
    } catch (error) {
      // 評価の失敗は「介入なし」で進める（指導が対局を壊さないこと最優先）。
      console.error("Review Worker coach error:", error);
      const response: CoachPrecomputeResponse | CoachEvalResponse =
        coachMode === "precompute"
          ? { mode: "coachPrecompute", requestId, result: null }
          : { mode: "coachEval", requestId, result: null };
      self.postMessage(response);
    }
    return;
  }

  try {
    const wasm = await getWasmModule();
    const searchEngine = new WasmSearchEngine(wasm);
    const moves = moveHistory.trim().split(/\s+/);

    // Phase 4: 空点プロスペクト内訳サマリのみ取得（docs/coach-mode/04 §3.1）。探索なし。
    if (prospectSummaryOnly) {
      // candidatePosition 指定時は実手の代わりにその手を置いた盤面（= 最善手後の局面）。
      const boardRecord = candidatePosition
        ? moves.slice(0, moveIndex).join(" ")
        : moves.slice(0, moveIndex + 1).join(" ");
      const { board: boardAfter } = createBoardFromRecord(boardRecord);
      const color = moveIndex % 2 === 0 ? "black" : "white";
      if (candidatePosition) {
        const row = boardAfter[candidatePosition.row];
        if (row) {
          row[candidatePosition.col] = color;
        }
      }
      // 着手直後は相手手番のため stm=opponent。視点は着手した色。
      const maxPoints = prospectMaxPoints ?? DEFAULT_PROSPECT_MAX_POINTS;
      const points = searchEngine.getProspectSummary(
        boardAfter,
        color,
        "opponent",
        maxPoints,
      );
      const response: ProspectSummaryResult = {
        mode: "prospectSummary",
        moveIndex,
        requestId,
        perspective: color,
        points,
        // 上限まで埋まっている＝入りきらなかった点があるかもしれない。
        truncated: points.length >= maxPoints,
      };
      self.postMessage(response);
      return;
    }

    // Phase 2/3: VCTチェックのみ実行
    if (vctCheckOnly) {
      // candidatePosition 指定時: 実際の着手の代わりに候補手を置いた盤面を構築
      const boardRecord = candidatePosition
        ? moves.slice(0, moveIndex).join(" ")
        : moves.slice(0, moveIndex + 1).join(" ");
      const { board: boardAfter } = createBoardFromRecord(boardRecord);
      const color = moveIndex % 2 === 0 ? "black" : "white";
      if (candidatePosition) {
        const row = boardAfter[candidatePosition.row];
        if (row) {
          row[candidatePosition.col] = color;
        }
      }
      const opponentColor = color === "black" ? "white" : "black";
      const stoneCountAfter = countStones(boardAfter);

      // selfHasFourチェック・石数閾値ゲート・strict VCT探索は
      // forcedLossCheck.ts の checkForcedLossVCTOnly に集約（worker とテストの
      // 両方から利用する SSoT、#70）
      const loss = checkForcedLossVCTOnly(
        boardAfter,
        color,
        opponentColor,
        stoneCountAfter,
        searchEngine,
        { skipStoneThreshold },
      );

      const response: VCTCheckResult = {
        mode: "vctCheck",
        moveIndex,
        requestId,
        forcedLossType: loss?.type,
        forcedLossSequence: loss?.sequence,
        forcedLossTree: loss?.tree,
      };
      self.postMessage(response);
      return;
    }

    // moveIndex時点の盤面を再構築（lightEval用に強制勝ち検出）
    if (isLightEval) {
      const { board, nextColor } = createBoardFromRecord(
        moves.slice(0, moveIndex).join(" "),
      );
      const color = nextColor as "black" | "white";
      const opponentColor = color === "black" ? "white" : "black";
      const opponentThreats = detectOpponentThreats(board, opponentColor);
      const opponentHasFour =
        opponentThreats.fours.length > 0 ||
        opponentThreats.openFours.length > 0;

      const { forcedWin, forcedWinType, doubleMiseBestMove } = detectForcedWin(
        board,
        color,
        opponentHasFour,
        true,
        searchEngine,
      );

      const response: LightEvalResult = {
        mode: "lightEval",
        moveIndex,
        requestId,
        bestMove: forcedWin?.firstMove ??
          doubleMiseBestMove ?? { row: 7, col: 7 },
        forcedWinType,
      };
      self.postMessage(response);
      return;
    }

    // fullEval: 共通ロジックに委譲
    const result = executeFullEval({
      moveHistory,
      moveIndex,
      preciseAnalysis,
      coach,
      wasmSearchEngine: searchEngine,
    });

    // オープニングブック注釈（§3）: 着手選択には使わない。打たれた手が
    // ブック手（対象は白番 ply4〜8・黒番 ply5〜7）と一致するかどうかだけを判定する。
    const moveColor = moveIndex % 2 === 0 ? "black" : "white";
    let isBookMoveAnnotation: boolean | undefined = undefined;
    if (isWithinBookRange(moveColor, moveIndex) && moves[moveIndex]) {
      await preloadOpeningBook();
      const { board: boardBeforeMove } = createBoardFromRecord(
        moves.slice(0, moveIndex).join(" "),
      );
      const played = parseMove(moves[moveIndex]!);
      isBookMoveAnnotation = isBookMove(boardBeforeMove, moveColor, played);
    }

    // timings は Worker の結果には不要なので除外
    const { timings: _timings, ...response } = result;
    self.postMessage({
      ...response,
      requestId,
      isBookMove: isBookMoveAnnotation,
    } as FullEvalResult);
  } catch (error) {
    console.error("Review Worker error:", error);
    // エラー時はデフォルト結果を返す
    const response: FullEvalResult = {
      mode: "fullEval",
      moveIndex,
      requestId,
      bestMove: { row: 7, col: 7 },
      bestScore: 0,
      playedScore: 0,
      candidates: [],
      completedDepth: 0,
    };
    self.postMessage(response);
  }
};

export type {
  FullEvalResult,
  LightEvalResult,
  ReviewEvalRequest,
  VCTCheckResult,
};
