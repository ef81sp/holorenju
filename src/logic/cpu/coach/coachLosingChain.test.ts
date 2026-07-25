/**
 * coachLosingChain（敗着の特定）のテスト
 *
 * docs/coach-mode/05-phase5-losing-position.md §3, §6。
 */

import { describe, expect, test } from "vitest";

import type { Position } from "@/types/game";

import { findLosingMove, type CoachMoveRecord } from "./coachLosingChain";

const A: Position = { row: 7, col: 7 };
const B: Position = { row: 8, col: 8 };
/** 実手の既定。最善手（A / B）とは別の点にしておく。 */
const PLAYED: Position = { row: 3, col: 3 };

function record(
  moveIndex: number,
  allCandidatesLose: boolean,
  bestMove: Position = A,
  playedMove: Position = PLAYED,
): CoachMoveRecord {
  return { moveIndex, allCandidatesLose, bestMove, playedMove };
}

describe("findLosingMove", () => {
  test("敗勢でなかった最後の手番を敗着として返す", () => {
    const records = [
      record(0, false),
      record(2, false, B),
      record(4, true),
      record(6, true),
    ];
    expect(findLosingMove(records, 8)).toEqual({
      moveIndex: 2,
      bestMove: B,
      playedMove: PLAYED,
    });
  });

  test("記録が全部敗勢なら null（言えることが無い）", () => {
    expect(findLosingMove([record(0, true), record(2, true)], 4)).toBeNull();
  });

  test("記録が空なら null", () => {
    expect(findLosingMove([], 4)).toBeNull();
  });

  test("現在の手番以降の記録は見ない（打ち直しで無効になった分を拾わない）", () => {
    // moveIndex 6 の記録は、6 手目を打ち直して 4 手目まで戻った局面では無効。
    const records = [record(0, true), record(6, false, B)];
    expect(findLosingMove(records, 4)).toBeNull();
  });

  test("現在の手番と同じ記録は見ない（今まさに評価中の手）", () => {
    const records = [record(0, false), record(4, false, B)];
    expect(findLosingMove(records, 4)).toEqual({
      moveIndex: 0,
      bestMove: A,
      playedMove: PLAYED,
    });
  });

  test("実手が最善手そのものだった手番は飛ばす（「A4 で A4 に打てば」を防ぐ）", () => {
    const records = [
      record(0, false, A),
      // 4 手目は最善を打っている → 分かれ目とは言えないので 0 手目まで遡る。
      record(4, false, A, A),
    ];
    expect(findLosingMove(records, 8)?.moveIndex).toBe(0);
  });

  test("全手番で最善を打っていたなら null", () => {
    const records = [record(0, false, A, A), record(2, false, B, B)];
    expect(findLosingMove(records, 8)).toBeNull();
  });

  test("順不同で渡しても最後の手番を選ぶ", () => {
    const records = [record(4, true), record(0, false), record(2, false, B)];
    expect(findLosingMove(records, 6)?.moveIndex).toBe(2);
  });
});
