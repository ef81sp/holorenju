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

import { buildRedoGuideMessage } from "./coachDialogues";
import {
  BEST_MOVE_MARK_LABEL,
  buildExplanation,
  buildRedoGuideMarks,
} from "./coachExplanation";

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

    test("盤の番号マークは自分の攻め手だけ（相手の受け手には振らない）", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const numbered = exp.marks.filter(
        (m) => m.markType === "circle" && m.label && /^\d+$/.test(m.label),
      );
      // 手順 [攻め BEST, 受け(8,8), 攻め(9,9)] → 番号は BEST=1 と (9,9)=2 のみ。
      expect(numbered.map((m) => m.label)).toEqual(["1", "2"]);
      expect(numbered[1]?.positions[0]).toEqual({ row: 9, col: 9 });
      expect(
        exp.marks.some((m) => m.positions[0]?.row === 8 && m.label === "2"),
      ).toBe(false);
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

  describe("allowedLoss の詰み手順", () => {
    test("相手の攻め手だけをセリフで示す（sequence は攻撃・防御の交互列）", () => {
      // [攻撃1, 防御1, 攻撃2]。防御1 は自分が打つ手なので相手の攻めとして
      // 並べると「相手がそこにも打つ」と読めてしまう。
      const attack1: Position = { row: 5, col: 5 };
      const defense1: Position = { row: 6, col: 6 };
      const attack2: Position = { row: 4, col: 4 };
      const explanation = buildExplanation(
        {
          category: "allowedLoss",
          bestMove: BEST,
          playedMove: PLAYED,
          scoreDiff: 5000,
          opponentThreat: "vcf",
          opponentThreatSequence: [attack1, defense1, attack2],
        },
        "fubuki",
      );
      const text = joinText(explanation.messages);
      expect(text).toContain(formatMove(attack1));
      expect(text).toContain(formatMove(attack2));
      expect(text).not.toContain(formatMove(defense1));
      // 盤に番号を振ると自分が打つ手と混同するため手順マークは出さない。
      expect(explanation.sequence).toBeUndefined();
    });

    test("攻め手が1つだけなら「追われる」ではなくその点を打たれる形で言う", () => {
      const spot: Position = { row: 5, col: 5 };
      const text = joinText(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 5000,
            opponentThreat: "double-three",
            opponentThreatSequence: [spot],
          },
          "fubuki",
        ).messages,
      );
      expect(text).toContain(`${formatMove(spot)}を打たれると`);
      expect(text).not.toContain("→");
    });

    test("相手の攻め手が提示手と同じ1点なら座標を繰り返さない", () => {
      const text = joinText(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 5000,
            opponentThreat: "vcf",
            opponentThreatSequence: [BEST],
          },
          "fubuki",
        ).messages,
      );
      expect(text).toContain(`${formatMove(BEST)}に受けておけば`);
      expect(text).not.toContain(`${formatMove(BEST)}を打たれると`);
    });

    test("手順が無ければ受けの案内だけを出す", () => {
      const text = joinText(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 5000,
            opponentThreat: "vcf",
          },
          "fubuki",
        ).messages,
      );
      expect(text).toContain(formatMove(BEST));
      expect(text).not.toContain("→");
    });
  });

  describe("allowedLoss の語の重複", () => {
    test("「禁手を突く筋」に「の筋」を足して二重にしない", () => {
      const text = joinText(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 3000,
            opponentThreat: "forbidden-trap",
          },
          "fubuki",
        ).messages,
      );
      expect(text).toContain("禁手を突く筋");
      expect(text).not.toContain("筋の筋");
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

    test("相手の五を止める受けは、自分の活三が育つ話より先に語る", () => {
      // 相手が五を作れる点（＝必須の受け）を「活三が育つ」と攻めの言葉で
      // 説明すると手の意味を取り違えさせる（2026-07-25 の実プレイで実際に発生）。
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [
            point(GAIN, "SOLO_F3", "WEAK", 800),
            point(BEST, "WEAK", "WEAK", 100),
          ],
        },
        played: {
          perspective: "black",
          points: [point(BEST, "WEAK", "WIN", 100000)],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      const defenseAt = text.indexOf("五");
      const gainAt = text.indexOf("活三");
      expect(defenseAt).toBeGreaterThanOrEqual(0);
      expect(gainAt).toBeGreaterThanOrEqual(0);
      expect(defenseAt).toBeLessThan(gainAt);
      // 消す点が提示手そのものなら座標を重ねて言わない。
      expect(text).not.toContain(`五（${formatMove(BEST)}）`);
    });

    test("実手そのものの座標は「狙える点」として挙げない", () => {
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [
            point(PLAYED, "SOLO_B4", "WEAK", 2000),
            point(GAIN, "SOLO_F3", "WEAK", 800),
          ],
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
      expect(text).toContain(formatMove(GAIN));
      expect(text).not.toContain(`（${formatMove(PLAYED)}）`);
    });

    test("単独の四・五は攻めとして語らない（受けられて終わる形）", () => {
      // 2026-07-25 の実機で「F8ならE8の五とD8の四を狙えるんだ」と出た。
      // 連珠で単独の四を引いても相手が受けて終わりなので、攻めの利点として
      // 数えてはいけない（四三・達四・活三だけが攻めの継続になる）。
      const FOUR: Position = { row: 7, col: 3 };
      const FIVE: Position = { row: 7, col: 4 };
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [
            point(FIVE, "WIN", "WEAK", 100000),
            point(FOUR, "SOLO_B4", "WEAK", 2000),
          ],
        },
        played: {
          perspective: "black",
          points: [
            point(FIVE, "WEAK", "WEAK", 100),
            point(FOUR, "WEAK", "WEAK", 100),
          ],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      expect(text).not.toContain("五");
      expect(text).not.toContain(formatMove(FIVE));
      expect(text).not.toContain(formatMove(FOUR));
    });

    test("活三・四三は攻めとして語る（受けさせながら攻めが続く形）", () => {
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

    test("止め四を作られる点も受けとして語れる", () => {
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [point(OPP, "WEAK", "WEAK", 100)],
        },
        played: {
          perspective: "black",
          points: [point(OPP, "WEAK", "SOLO_B4", 2000)],
        },
      };
      const text = joinText(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff })
          .messages,
      );
      expect(text).toContain("四");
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

  describe("打ち直し待ちのガイド", () => {
    test("提示手の circle マークだけを残す（実手の cross は石ごと消えるため出さない）", () => {
      const marks = buildRedoGuideMarks(BEST);
      expect(marks).toEqual([
        {
          positions: [BEST],
          markType: "circle",
          label: BEST_MOVE_MARK_LABEL,
        },
      ]);
    });

    test("ガイドセリフは提示手の座標を再掲する", () => {
      const coord = formatMove(BEST);
      expect(buildRedoGuideMessage("fubuki", coord).text).toContain(coord);
      expect(buildRedoGuideMessage("miko", coord).text).toContain(coord);
    });
  });
});
