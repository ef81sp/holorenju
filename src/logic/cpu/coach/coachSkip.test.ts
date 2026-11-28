/**
 * shouldSkipCoaching のスキップ判定テスト（docs/coach-mode/01 §2.5）
 */

import { afterEach, describe, expect, test } from "vitest";

import {
  canonicalKeyWithTransform,
  transformPosition,
} from "@/logic/boardSymmetry";
import {
  __setOpeningBookAssetForTesting,
  isBookMove,
} from "@/logic/cpu/openingBook";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import { shouldSkipCoaching, shouldSkipPrecompute } from "./coachSkip";

// 白番 ply6（moveIndex=5）までの棋譜。moveIndex=5 は白手・moveCount=5 で
// ブック対象範囲内（白 3〜7）。
const HISTORY = "H8 I9 I8 J8 H9 H10";

afterEach(() => {
  __setOpeningBookAssetForTesting(null);
});

describe("shouldSkipCoaching", () => {
  test("珠型内（moveIndex < 3）はスキップ", () => {
    expect(shouldSkipCoaching(HISTORY, 0)).toBe(true);
    expect(shouldSkipCoaching(HISTORY, 1)).toBe(true);
    expect(shouldSkipCoaching(HISTORY, 2)).toBe(true);
  });

  test("珠型外・ブック未ロードはスキップしない", () => {
    __setOpeningBookAssetForTesting(null);
    expect(shouldSkipCoaching(HISTORY, 5)).toBe(false);
  });

  test("ブック注釈に含まれる手はスキップ（評価前判定）", () => {
    const { board } = createBoardFromRecord("H8 I9 I8 J8 H9");
    const { key, transformName } = canonicalKeyWithTransform(board, "white");
    // 実盤 H10 を canonical 空間へ変換して annotation に載せる
    const canonicalPlayed = formatMove(
      transformPosition(parseMove("H10"), transformName),
    );
    __setOpeningBookAssetForTesting({
      entries: {
        [key]: {
          play: { move: canonicalPlayed },
          annotation: [canonicalPlayed],
        },
      },
    });

    // 前提の一貫性確認: isBookMove が true を返す局面であること
    expect(isBookMove(board, "white", parseMove("H10"))).toBe(true);
    expect(shouldSkipCoaching(HISTORY, 5)).toBe(true);
  });

  test("ブックにヒットしない珠型外の手はスキップしない", () => {
    __setOpeningBookAssetForTesting({ entries: {} });
    expect(shouldSkipCoaching(HISTORY, 5)).toBe(false);
  });
});

describe("shouldSkipPrecompute", () => {
  test("珠型の手番は先読みしない", () => {
    expect(shouldSkipPrecompute(0)).toBe(true);
    expect(shouldSkipPrecompute(2)).toBe(true);
  });

  test("ブック範囲の手番は先読みしない（白は 3〜7 手目の前、黒は 4・6 手目の前）", () => {
    expect(shouldSkipPrecompute(3)).toBe(true);
    expect(shouldSkipPrecompute(4)).toBe(true);
    expect(shouldSkipPrecompute(7)).toBe(true);
  });

  test("ブック範囲を過ぎた手番は先読みする", () => {
    expect(shouldSkipPrecompute(8)).toBe(false);
    expect(shouldSkipPrecompute(9)).toBe(false);
  });
});
