/**
 * coachPraise（好手の称賛判定）のテスト
 */

import { describe, expect, test } from "vitest";

import type { Position } from "@/types/game";
import type { EvaluatedMove, ReviewCandidate } from "@/types/review";

import { decidePraise } from "./coachPraise";

const BEST: Position = { row: 7, col: 7 };
const OTHER: Position = { row: 8, col: 8 };

function candidate(position: Position, searchScore: number): ReviewCandidate {
  return { position, searchScore };
}

/** 最善手を打った評価結果（既定は2位と 500 差 = 選ぶ価値のある局面）。 */
function evaluated(overrides: Partial<EvaluatedMove> = {}): EvaluatedMove {
  return {
    moveIndex: 6,
    position: BEST,
    isPlayerMove: true,
    quality: "excellent",
    playedScore: 800,
    bestScore: 800,
    scoreDiff: 0,
    bestMove: BEST,
    candidates: [candidate(BEST, 800), candidate(OTHER, 300)],
    ...overrides,
  };
}

describe("decidePraise", () => {
  test("最善手を打ち、2位と差がある局面なら褒める", () => {
    expect(decidePraise(evaluated())).toEqual({ kind: "bestMove" });
  });

  test("最善手でなければ褒めない", () => {
    expect(decidePraise(evaluated({ position: OTHER }))).toBeNull();
  });

  test("2位と僅差なら褒めない（どれを選んでも同じ局面）", () => {
    expect(
      decidePraise(
        evaluated({
          candidates: [candidate(BEST, 800), candidate(OTHER, 760)],
        }),
      ),
    ).toBeNull();
  });

  test("候補が1つしかない局面は褒めない（選択の余地が無い）", () => {
    expect(
      decidePraise(evaluated({ candidates: [candidate(BEST, 800)] })),
    ).toBeNull();
  });

  test("詰み筋に入る手は僅差でも褒める", () => {
    expect(
      decidePraise(
        evaluated({
          forcedWinType: "vcf",
          candidates: [candidate(BEST, 800), candidate(OTHER, 799)],
        }),
      ),
    ).toEqual({ kind: "forcedWin", winType: "vcf" });
  });

  test("受けを強いられただけの手は褒めない", () => {
    expect(decidePraise(evaluated({ quality: "forcedReply" }))).toBeNull();
  });

  test("定石ブック内の手は褒めない（本人の読みではない）", () => {
    expect(decidePraise(evaluated({ isBookMove: true }))).toBeNull();
  });
});
