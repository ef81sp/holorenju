/**
 * 詰み探索だけの評価 → 介入カテゴリの写像（docs/coach-mode/08 §2）
 */

import { describe, expect, test } from "vitest";

import type { CoachEvalResult, CoachOwnWin } from "@/types/coach";
import type { ForcedWinNode } from "@/types/review";

import { decideIntervention } from "./coachDecision";

const PLAYED = { row: 3, col: 3 };
const WIN_MOVE = { row: 7, col: 6 };
const DEFENSE = { row: 6, col: 6 };

function ownWin(partial: Partial<CoachOwnWin> = {}): CoachOwnWin {
  return {
    type: "vcf",
    firstMove: WIN_MOVE,
    doubleMiseMoves: [],
    ...partial,
  };
}

function result(partial: Partial<CoachEvalResult> = {}): CoachEvalResult {
  return {
    ownWin: null,
    playedWins: false,
    opponentWin: null,
    safeDefense: null,
    ...partial,
  };
}

describe("decideIntervention", () => {
  test("自分の詰みも相手の詰みも無ければ介入しない", () => {
    expect(decideIntervention(result(), PLAYED)).toBeNull();
  });

  test("詰みがあり実手が詰みの手でなければ missedWin（提示手は詰みの初手）", () => {
    const tree: ForcedWinNode = { attackerMove: WIN_MOVE, defenses: [] };
    const got = decideIntervention(
      result({ ownWin: ownWin({ type: "vct", tree }) }),
      PLAYED,
    );
    expect(got).toMatchObject({
      category: "missedWin",
      bestMove: WIN_MOVE,
      playedMove: PLAYED,
      forcedWinType: "vct",
      forcedWinTree: tree,
    });
  });

  test("詰みがあっても実手が詰みの手なら介入しない", () => {
    expect(
      decideIntervention(
        result({ ownWin: ownWin(), playedWins: true }),
        PLAYED,
      ),
    ).toBeNull();
  });

  test("両ミセの見逃しは missedDoubleMise（標的点つき）", () => {
    const targets = [
      { row: 5, col: 5 },
      { row: 9, col: 9 },
    ];
    const got = decideIntervention(
      result({
        ownWin: ownWin({
          type: "double-mise",
          doubleMiseMoves: [WIN_MOVE],
          doubleMiseTargets: targets,
        }),
      }),
      PLAYED,
    );
    expect(got).toMatchObject({
      category: "missedDoubleMise",
      bestMove: WIN_MOVE,
      doubleMiseTargets: targets,
    });
  });

  test("相手の詰みを許し、検査を通った受けがあれば allowedLoss（提示手は受け）", () => {
    const sequence = [DEFENSE, { row: 6, col: 7 }, { row: 6, col: 8 }];
    const got = decideIntervention(
      result({
        opponentWin: {
          type: "vcf",
          sequence,
          immediateFive: false,
          openFour: false,
        },
        safeDefense: DEFENSE,
      }),
      PLAYED,
    );
    expect(got).toMatchObject({
      category: "allowedLoss",
      bestMove: DEFENSE,
      playedMove: PLAYED,
      opponentThreat: "vcf",
      opponentThreatSequence: sequence,
      opponentImmediateFive: false,
    });
  });

  test("相手の詰みがあっても、検査を通った受けが無ければ介入しない", () => {
    expect(
      decideIntervention(
        result({
          opponentWin: {
            type: "vcf",
            sequence: [DEFENSE],
            immediateFive: true,
            openFour: false,
          },
        }),
        PLAYED,
      ),
    ).toBeNull();
  });
});
