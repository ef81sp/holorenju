/**
 * coachDecision の介入判定テスト（docs/coach-mode/01 §4）
 */

import { describe, expect, test } from "vitest";

import type { EvaluatedMove, ReviewCandidate } from "@/types/review";

import { PATTERN_SCORES } from "@/logic/cpu/evaluation/patternScores";

import { decideIntervention } from "./coachDecision";

const { FIVE } = PATTERN_SCORES;

/** テスト用 EvaluatedMove を組み立てる（既定は「最善手を打った静かな好手」） */
function makeMove(partial: Partial<EvaluatedMove> = {}): EvaluatedMove {
  return {
    moveIndex: 5,
    position: { row: 7, col: 8 },
    isPlayerMove: true,
    quality: "excellent",
    playedScore: 0,
    bestScore: 0,
    scoreDiff: 0,
    bestMove: { row: 7, col: 8 },
    candidates: [],
    ...partial,
  };
}

/** opponentForcedWin 付き候補（= この手を打つと負ける） */
function losingCandidate(row: number, col: number): ReviewCandidate {
  return {
    position: { row, col },
    searchScore: -100_000,
    opponentForcedWin: "vcf",
  };
}

/** 安全な候補（opponentForcedWin なし） */
function safeCandidate(row: number, col: number, score = 100): ReviewCandidate {
  return { position: { row, col }, searchScore: score };
}

describe("decideIntervention", () => {
  test("着手前に自分の詰みがあり実手が逃した → missedWin", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      forcedWinType: "vcf",
      bestScore: FIVE,
      playedScore: 200,
      scoreDiff: FIVE - 200,
      quality: "blunder",
    });
    const result = decideIntervention(move);
    expect(result?.category).toBe("missedWin");
    expect(result?.bestMove).toEqual({ row: 7, col: 7 });
    expect(result?.forcedWinType).toBe("vcf");
  });

  test("実手で相手詰みが生じ着手前は回避可能 → allowedLoss", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 8, col: 8 },
      forcedLossType: "vcf",
      candidates: [safeCandidate(8, 8), losingCandidate(3, 3)],
      bestScore: 100,
      playedScore: -100_000,
      scoreDiff: 100_100,
      quality: "blunder",
    });
    const result = decideIntervention(move);
    expect(result?.category).toBe("allowedLoss");
    expect(result?.opponentThreat).toBe("vcf");
    expect(result?.bestMove).toEqual({ row: 8, col: 8 });
  });

  test("着手前から被詰みが確定（全候補が負け）→ null", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      forcedLossType: "vcf",
      candidates: [losingCandidate(3, 3), losingCandidate(4, 4)],
      quality: "blunder",
    });
    expect(decideIntervention(move)).toBeNull();
  });

  test("両ミセ見逃し → missedDoubleMise", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 9, col: 9 },
      forcedWinType: "double-mise",
      missedDoubleMise: [{ row: 9, col: 9 }],
      doubleMiseTargets: [
        { row: 9, col: 10 },
        { row: 10, col: 9 },
      ],
      bestScore: FIVE,
      playedScore: 100,
      scoreDiff: FIVE - 100,
      quality: "good",
    });
    const result = decideIntervention(move);
    expect(result?.category).toBe("missedDoubleMise");
    expect(result?.doubleMiseTargets).toHaveLength(2);
  });

  test("scoreDiff 400 超・詰みなし → betterMove", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      bestScore: 800,
      playedScore: 100,
      scoreDiff: 700,
      quality: "mistake",
    });
    const result = decideIntervention(move);
    expect(result?.category).toBe("betterMove");
    expect(result?.scoreDiff).toBe(700);
  });

  test("inaccuracy → 既定で介入（betterMove。最善以外は全部指摘の方針）", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      bestScore: 300,
      playedScore: 100,
      scoreDiff: 200,
      quality: "inaccuracy",
    });
    const result = decideIntervention(move);
    expect(result?.category).toBe("betterMove");
  });

  test("inaccuracy は interveneOnInaccuracy: false で介入を抑止できる", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      bestScore: 300,
      playedScore: 100,
      scoreDiff: 200,
      quality: "inaccuracy",
    });
    expect(
      decideIntervention(move, { interveneOnInaccuracy: false }),
    ).toBeNull();
  });

  test("good 域（scoreDiff < 150）はノイズ扱いで介入しない", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      bestScore: 200,
      playedScore: 100,
      scoreDiff: 100,
      quality: "good",
    });
    expect(decideIntervention(move)).toBeNull();
  });

  test("実手 = 補正後 bestMove → null", () => {
    const move = makeMove({
      position: { row: 7, col: 7 },
      bestMove: { row: 7, col: 7 },
      quality: "mistake",
      scoreDiff: 700,
    });
    expect(decideIntervention(move)).toBeNull();
  });

  test("実手が勝着 → null", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      forcedWinType: "vcf",
      bestScore: FIVE,
      playedScore: FIVE,
      scoreDiff: 0,
      quality: "excellent",
    });
    expect(decideIntervention(move)).toBeNull();
  });

  test("複数該当（詰み逃し + blunder）→ 最上位 missedWin", () => {
    const move = makeMove({
      position: { row: 3, col: 3 },
      bestMove: { row: 7, col: 7 },
      forcedWinType: "vct",
      forcedLossType: "vcf",
      candidates: [safeCandidate(7, 7), losingCandidate(3, 3)],
      bestScore: FIVE,
      playedScore: -100_000,
      scoreDiff: FIVE + 100_000,
      quality: "blunder",
    });
    expect(decideIntervention(move)?.category).toBe("missedWin");
  });

  test("静かな好手（最善一致・詰みなし）→ null", () => {
    expect(decideIntervention(makeMove())).toBeNull();
  });
});
