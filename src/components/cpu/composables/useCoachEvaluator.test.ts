/**
 * useCoachEvaluator の抽出ユーティリティテスト
 *
 * worker 統合は Phase 2 の実機確認で担保する（docs/coach-mode/01 §4）。
 * ここでは request 構築と世代トークンによる stale 判定を検証する。
 */

import { describe, expect, test } from "vitest";

import {
  buildCoachEvalRequest,
  buildProspectRequest,
  buildWarmupRequest,
  isStaleResponse,
} from "./useCoachEvaluator";

describe("buildCoachEvalRequest", () => {
  test("coach フラグと requestId を付けた fullEval リクエストを作る", () => {
    const req = buildCoachEvalRequest("H8 H9 I8", 2, false, 7);
    expect(req).toEqual({
      moveHistory: "H8 H9 I8",
      moveIndex: 2,
      playerFirst: false,
      coach: true,
      requestId: 7,
    });
    expect(req.warmup).toBeUndefined();
  });
});

describe("buildWarmupRequest", () => {
  test("warmup フラグのみのリクエストで探索パラメータを持たない", () => {
    const req = buildWarmupRequest();
    expect(req.warmup).toBe(true);
    expect(req.coach).toBeUndefined();
    expect(req.requestId).toBeUndefined();
  });
});

describe("buildProspectRequest", () => {
  test("candidatePosition 省略時は実手後の局面（prospectSummaryOnly）", () => {
    const req = buildProspectRequest("H8 H9 I8", 2, false, 9);
    expect(req).toEqual({
      moveHistory: "H8 H9 I8",
      moveIndex: 2,
      playerFirst: false,
      prospectSummaryOnly: true,
      requestId: 9,
      candidatePosition: undefined,
      // 全空点取得（上位N切り詰めは拮抗点を隠すため。2026-08-02）
      prospectMaxPoints: 225,
    });
    expect(req.coach).toBeUndefined();
  });

  test("candidatePosition 指定時は最善手後の局面を構築する", () => {
    const best = { row: 7, col: 7 };
    const req = buildProspectRequest("H8 H9 I8", 2, true, 10, best);
    expect(req.prospectSummaryOnly).toBe(true);
    expect(req.candidatePosition).toEqual(best);
    expect(req.requestId).toBe(10);
  });
});

describe("isStaleResponse", () => {
  test("世代が一致すれば stale ではない", () => {
    expect(isStaleResponse(5, 5)).toBe(false);
  });

  test("世代が異なれば stale", () => {
    expect(isStaleResponse(4, 5)).toBe(true);
  });

  test("requestId 未設定（coach 以外の応答）は stale 扱い", () => {
    expect(isStaleResponse(undefined, 5)).toBe(true);
  });
});
