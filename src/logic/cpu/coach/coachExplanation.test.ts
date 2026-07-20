/**
 * coachExplanation のカテゴリ別解説テスト（docs/coach-mode/03 §4）
 */

import { describe, expect, test } from "vitest";

import type { CoachIntervention } from "@/types/coach";
import type { Position } from "@/types/game";
import type {
  ForcedWinNode,
  ProspectDiff,
  ProspectSummaryPoint,
} from "@/types/review";

import { formatMove } from "@/logic/gameRecordParser";

import { buildExplanation } from "./coachExplanation";

const BEST: Position = { row: 7, col: 7 };
const PLAYED: Position = { row: 3, col: 3 };

/** メッセージ列の本文を連結する。 */
function joinText(messages: { text: string }[]): string {
  return messages.map((m) => m.text).join(" ");
}

describe("buildExplanation", () => {
  describe("missedWin", () => {
    const tree: ForcedWinNode = {
      attackerMove: BEST,
      defenses: [
        {
          defenderMove: { row: 8, col: 8 },
          next: { attackerMove: { row: 9, col: 9 }, defenses: [] },
        },
      ],
    };
    const intervention: CoachIntervention = {
      category: "missedWin",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 100000,
      forcedWinType: "vcf",
      forcedWinTree: tree,
    };

    test("詰み種別を名指しし、手順を返す", () => {
      const exp = buildExplanation(intervention, "fubuki");
      expect(joinText(exp.messages)).toContain("四追い");
      expect(exp.sequence).toBeDefined();
    });

    test("sequence の先頭手が bestMove", () => {
      const exp = buildExplanation(intervention, "fubuki");
      expect(exp.sequence?.[0]).toEqual(BEST);
      expect(exp.sequence).toEqual([
        BEST,
        { row: 8, col: 8 },
        { row: 9, col: 9 },
      ]);
    });

    test("bestMove の circle マークを含む", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const bestMark = exp.marks.find(
        (m) => m.markType === "circle" && m.positions[0] === BEST,
      );
      expect(bestMark).toBeDefined();
    });

    test("VCF などの内部名はセリフに出さない", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const text = joinText(exp.messages).toLowerCase();
      expect(text).not.toContain("vcf");
      expect(text).not.toContain("vct");
    });
  });

  describe("allowedLoss", () => {
    const intervention: CoachIntervention = {
      category: "allowedLoss",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: -100000,
      opponentThreat: "vct",
      opponentThreatSequence: [{ row: 4, col: 4 }],
    };

    test("相手の詰み筋の種類と受けの最善手を語る", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const text = joinText(exp.messages);
      expect(text).toContain("追い詰め");
      expect(text).toContain(formatMove(BEST));
    });

    test("sequence は持たない（先頭=bestMove 不変条件を汚さない）", () => {
      const exp = buildExplanation(intervention, "fubuki");
      expect(exp.sequence).toBeUndefined();
    });
  });

  describe("missedDoubleMise", () => {
    const targets: Position[] = [
      { row: 5, col: 5 },
      { row: 6, col: 10 },
    ];
    const intervention: CoachIntervention = {
      category: "missedDoubleMise",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 3000,
      doubleMiseTargets: targets,
    };

    test("両ミセの2標的を座標付きで示す", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const text = joinText(exp.messages);
      expect(text).toContain(formatMove(targets[0]!));
      expect(text).toContain(formatMove(targets[1]!));
    });

    test("標的の A/B マークを含む", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const labels = exp.marks
        .map((m) => m.label)
        .filter((l): l is string => l !== undefined);
      expect(labels).toContain("A");
      expect(labels).toContain("B");
    });
  });

  describe("betterMove", () => {
    const intervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 500,
      principalVariation: [BEST, { row: 8, col: 8 }, { row: 9, col: 9 }],
    };

    test("詰み用の文言が混入しない", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const text = joinText(exp.messages);
      expect(text).not.toContain("四追い");
      expect(text).not.toContain("追い詰め");
      expect(text).not.toContain("詰み");
      expect(text).not.toContain("両ミセ");
    });

    test("principalVariation があれば予想手順を示す", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const text = joinText(exp.messages);
      expect(text).toContain(formatMove(BEST));
      expect(text).toContain(formatMove({ row: 8, col: 8 }));
    });

    test("principalVariation が無くても best を提示できる", () => {
      const noPv: CoachIntervention = {
        category: "betterMove",
        bestMove: BEST,
        playedMove: PLAYED,
        scoreDiff: 200,
      };
      const exp = buildExplanation(noPv, "fubuki");
      expect(joinText(exp.messages)).toContain(formatMove(BEST));
      expect(exp.messages.length).toBeGreaterThan(0);
    });
  });

  describe("betterMove + prospect 内訳（Phase 4）", () => {
    const GAIN: Position = { row: 9, col: 10 };
    const OPP: Position = { row: 2, col: 11 };

    function point(
      position: Position,
      selfCategory: string,
      opponentCategory: string,
      score: number,
    ): ProspectSummaryPoint {
      return { position, selfCategory, opponentCategory, score };
    }

    const intervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 500,
      principalVariation: [BEST, { row: 8, col: 8 }],
    };

    test("最善手で育つ自色の高カテゴリ点を用語+座標で語る", () => {
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [point(GAIN, "FOUR_THREE", "WEAK", 5000)],
        },
        played: {
          perspective: "black",
          points: [point(GAIN, "WEAK", "WEAK", 100)],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      expect(text).toContain("四三");
      expect(text).toContain(formatMove(GAIN));
    });

    test("相手の高カテゴリ点を最善手が消せる場合に受けを語る", () => {
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [point(OPP, "WEAK", "WEAK", 100)],
        },
        played: {
          perspective: "black",
          points: [point(OPP, "WEAK", "FOUR_THREE", 4000)],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      expect(text).toContain("相手");
      expect(text).toContain("四三");
      expect(text).toContain(formatMove(OPP));
    });

    test("語れないカテゴリだけの差分は沈黙し PV にフォールバック", () => {
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [point(GAIN, "SOLO_B2", "SOLO_B2", 300)],
        },
        played: {
          perspective: "black",
          points: [],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      // 正準名や無理な用語化が漏れない
      expect(text).not.toContain("SOLO_B2");
      expect(text).not.toContain("四三");
      // PV フォールバックが効いている
      expect(text).toContain(formatMove(BEST));
    });

    test("実手が同等以上を持つ点は「育った」と見なさない（フォールバック）", () => {
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [point(GAIN, "SOLO_F3", "WEAK", 2000)],
        },
        played: {
          perspective: "black",
          points: [point(GAIN, "SOLO_F3", "WEAK", 2000)],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      expect(text).not.toContain("活三");
    });
  });

  describe("座標・キャラ切替", () => {
    const intervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 200,
    };

    test("座標はユーザー向け表記に変換される", () => {
      const exp = buildExplanation(intervention, "fubuki");
      expect(joinText(exp.messages)).toContain(formatMove(BEST));
    });

    test("キャラ切替で口調テンプレートが変わる", () => {
      const fubuki = joinText(
        buildExplanation(intervention, "fubuki").messages,
      );
      const miko = joinText(buildExplanation(intervention, "miko").messages);
      expect(fubuki).not.toBe(miko);
    });
  });
});
