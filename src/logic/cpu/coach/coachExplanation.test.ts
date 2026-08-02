/**
 * coachExplanation のカテゴリ別解説テスト（docs/coach-mode/03 §4）
 */

import { describe, expect, test } from "vitest";

import type {
  CoachExplanation,
  CoachExplanationMessage,
  CoachIntervention,
  CoachMark,
} from "@/types/coach";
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

/** 導入 + 全ビューの本文（ビュー分割前の messages 相当）。 */
function allMessages(exp: CoachExplanation): CoachExplanationMessage[] {
  return [exp.lead, ...exp.views.flatMap((v) => v.messages)];
}

/** 既定ビューの盤面マーク（ビュー分割前の marks 相当）。 */
function defaultMarks(exp: CoachExplanation): CoachMark[] {
  return exp.views[0]?.marks ?? [];
}

/** 解説全体の本文を連結する（テストの多くは文言の有無だけを見る）。 */
function textOf(exp: CoachExplanation): string {
  return allMessages(exp)
    .map((m) => m.text)
    .join(" ");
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
      expect(textOf(exp)).toContain("四追い");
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
      const bestMark = defaultMarks(exp).find(
        (m) => m.markType === "circle" && m.positions[0] === BEST,
      );
      expect(bestMark).toBeDefined();
    });

    test("勝ち筋は仮石（白黒+通し番号）で手順を見せる。盤面マークは起点circle+実手crossのみ", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const [aimView] = exp.views;
      // 手順 [攻め BEST, 受け(8,8), 攻め(9,9)] → 自分=black, 相手=white が交互。
      expect(aimView?.stones).toEqual([
        { position: BEST, color: "black", label: "1" },
        { position: { row: 8, col: 8 }, color: "white", label: "2" },
        { position: { row: 9, col: 9 }, color: "black", label: "3" },
      ]);
      // 仮石の「1」と重複するので circle にラベルは付けない。
      expect(defaultMarks(exp)).toEqual([
        { positions: [BEST], markType: "circle" },
        { positions: [PLAYED], markType: "cross" },
      ]);
    });

    test("playerColor を渡すと勝ち筋の仮石の色も反転する", () => {
      const exp = buildExplanation(intervention, "fubuki", {
        playerColor: "white",
      });
      const [aimView] = exp.views;
      expect(aimView?.stones).toEqual([
        { position: BEST, color: "white", label: "1" },
        { position: { row: 8, col: 8 }, color: "black", label: "2" },
        { position: { row: 9, col: 9 }, color: "white", label: "3" },
      ]);
    });

    test("VCF などの内部名はセリフに出さない", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const text = textOf(exp).toLowerCase();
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
      const text = textOf(exp);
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
      const text = textOf(exp);
      expect(text).toContain(formatMove(targets[0]!));
      expect(text).toContain(formatMove(targets[1]!));
    });

    test("標的の A/B マークを含む", () => {
      const exp = buildExplanation(intervention, "fubuki");
      const labels = defaultMarks(exp)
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
      const text = textOf(exp);
      expect(text).not.toContain("四追い");
      expect(text).not.toContain("追い詰め");
      expect(text).not.toContain("詰み");
      expect(text).not.toContain("両ミセ");
    });

    test("principalVariation は自分の手だけを予想手順として示す", () => {
      // 相手の受けまで矢印で繋ぐと「全部自分が打つ」ように読める（2026-08-02）。
      const exp = buildExplanation(intervention, "fubuki");
      const text = textOf(exp);
      expect(text).toContain(formatMove(BEST));
      expect(text).toContain(formatMove({ row: 9, col: 9 })); // 自分の2手目
      expect(text).not.toContain(formatMove({ row: 8, col: 8 })); // 相手の受け
    });

    test("principalVariation が無くても best を提示できる", () => {
      const noPv: CoachIntervention = {
        category: "betterMove",
        bestMove: BEST,
        playedMove: PLAYED,
        scoreDiff: 200,
      };
      const exp = buildExplanation(noPv, "fubuki");
      expect(textOf(exp)).toContain(formatMove(BEST));
      expect(allMessages(exp).length).toBeGreaterThan(0);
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
      const text = textOf(explanation);
      expect(text).toContain(formatMove(attack1));
      expect(text).toContain(formatMove(attack2));
      expect(text).not.toContain(formatMove(defense1));
      // 盤に番号を振ると自分が打つ手と混同するため手順マークは出さない。
      expect(explanation.sequence).toBeUndefined();
    });

    test("攻め手が1つだけなら「追われる」ではなくその点を打たれる形で言う", () => {
      const spot: Position = { row: 5, col: 5 };
      const text = textOf(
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
        ),
      );
      expect(text).toContain(`このままだと${formatMove(spot)}を打たれて`);
      expect(text).not.toContain("→");
      // 「相手の攻め」ビューも番号が①しか無いので「この番号の順に」とは言わない。
      expect(text).toContain(`相手は${formatMove(spot)}に打てば`);
      expect(text).not.toContain("この番号の順に");
    });

    test("受け方は脅威（このままだとどう負けるか）→ 受けの順で語る", () => {
      const spot: Position = { row: 5, col: 5 };
      const text = textOf(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 5000,
            opponentThreat: "vcf",
            opponentThreatSequence: [spot],
          },
          "fubuki",
        ),
      );
      const threatIndex = text.indexOf("このままだと");
      const adviceIndex = text.indexOf("受けておけば消せたんだ");
      expect(threatIndex).toBeGreaterThanOrEqual(0);
      expect(adviceIndex).toBeGreaterThan(threatIndex);
    });

    test("相手の攻め手が提示手と同じ1点なら座標を繰り返さない", () => {
      const text = textOf(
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
        ),
      );
      expect(text).toContain(`${formatMove(BEST)}に受けておけば`);
      expect(text).not.toContain(`${formatMove(BEST)}を打たれると`);
    });

    test("手順が無ければ受けの案内だけを出す", () => {
      const text = textOf(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 5000,
            opponentThreat: "vcf",
          },
          "fubuki",
        ),
      );
      expect(text).toContain(formatMove(BEST));
      expect(text).not.toContain("→");
    });
  });

  describe("allowedLoss の語の重複", () => {
    test("「禁手を突く筋」に「の筋」を足して二重にしない", () => {
      const text = textOf(
        buildExplanation(
          {
            category: "allowedLoss",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 3000,
            opponentThreat: "forbidden-trap",
          },
          "fubuki",
        ),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      const text = textOf(
        buildExplanation(intervention, "fubuki", { prospectDiff: diff }),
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
      expect(textOf(exp)).toContain(formatMove(BEST));
    });

    test("コーチはフブキ専用。対局相手の character に関わらず口調は変わらない（2026-08-02）", () => {
      const fubuki = textOf(buildExplanation(intervention, "fubuki"));
      const miko = textOf(buildExplanation(intervention, "miko"));
      expect(fubuki).toBe(miko);
    });
  });

  describe("解説ビュー（07）", () => {
    const flowIntervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 500,
      principalVariation: [BEST, { row: 8, col: 8 }],
    };

    /** 狙い（prospect）が語れる差分。 */
    const GAIN_POINT: Position = { row: 9, col: 10 };
    const gainDiff: ProspectDiff = {
      best: {
        perspective: "black",
        points: [
          {
            position: GAIN_POINT,
            selfCategory: "SOLO_F3",
            opponentCategory: "WEAK",
            score: 900,
          },
        ],
      },
      played: {
        perspective: "black",
        points: [
          {
            position: GAIN_POINT,
            selfCategory: "WEAK",
            opponentCategory: "WEAK",
            score: 100,
          },
        ],
      },
    };

    test("betterMove は狙いと攻めの流れが両方あってもビューは1つに統合される（2026-08-02）", () => {
      // ボス指摘: 「狙いと攻撃の流れって実質同じじゃないですか？」→ 攻めの内容が
      // 重複するため統合。切り替えボタンは views.length===1 なら出ない。
      const exp = buildExplanation(flowIntervention, "fubuki", {
        prospectDiff: gainDiff,
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: { row: 9, col: 9 }, shape: "四三" },
        ],
      });
      expect(exp.views.map((v) => v.id)).toEqual(["aim"]);
      expect(exp.views[0]?.label).toBe("この手の狙い");
    });

    test("流れがあるとき、攻め側の狙い点（gains）は言わない（流れと重複するため）", () => {
      const exp = buildExplanation(flowIntervention, "fubuki", {
        prospectDiff: gainDiff,
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: { row: 9, col: 9 }, shape: "四三" },
        ],
      });
      const text = joinText(exp.views[0]?.messages ?? []);
      expect(text).not.toContain("狙えるんだ");
    });

    test("狙いが語れず流れだけのときもビューは1つ（PV 座標の羅列と重複させない）", () => {
      const exp = buildExplanation(flowIntervention, "fubuki", {
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: { row: 9, col: 9 }, shape: "四三" },
        ],
      });
      expect(exp.views.map((v) => v.id)).toEqual(["aim"]);
    });

    test("同じ形が続く流れは「作りながら攻めが続く」と言う（「活三と攻めが続く」を防ぐ）", () => {
      const exp = buildExplanation(flowIntervention, "fubuki", {
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: { row: 9, col: 9 }, shape: "活三" },
        ],
      });
      const text = joinText(exp.views[0]?.messages ?? []);
      expect(text).toContain("活三を作りながら攻めが続く");
      expect(text).not.toContain("活三と攻めが続く");
    });

    test("攻めの流れが無ければビューは1つ（切り替えを出さない）", () => {
      const exp = buildExplanation(flowIntervention, "fubuki");
      expect(exp.views).toHaveLength(1);
    });

    test("攻めの流れがあるとき、統合ビューは振り返りと同じ仮石表示（白黒+通し番号）にする", () => {
      // 振り返りツールの PV プレビューと同じ見せ方: 自分の手も相手の受けも
      // 実石＋通し番号の仮石で見せる。盤面マークは提示手 circle「ここ！」+ 実手 cross
      // （仮石の「1」と circle が同じ点に重なるが、起点の強調として許容する）。
      const second: Position = { row: 9, col: 9 };
      const reply: Position = { row: 8, col: 9 };
      const exp = buildExplanation(flowIntervention, "fubuki", {
        prospectDiff: gainDiff,
        attackFlow: [
          { position: BEST, shape: null, reply },
          { position: second, shape: "四三" },
        ],
      });
      const [aimView] = exp.views;
      expect(aimView?.stones).toEqual([
        { position: BEST, color: "black", label: "1" },
        { position: reply, color: "white", label: "2" },
        { position: second, color: "black", label: "3" },
      ]);
      expect(aimView?.marks).toEqual([
        { positions: [BEST], markType: "circle", label: BEST_MOVE_MARK_LABEL },
        { positions: [PLAYED], markType: "cross" },
      ]);
      expect(joinText(aimView?.messages ?? [])).toContain(
        "盤の番号の順に進む想定だよ",
      );
    });

    test("流れが無ければ統合ビューに仮石は付かない", () => {
      const exp = buildExplanation(flowIntervention, "fubuki", {
        prospectDiff: gainDiff,
      });
      expect(exp.views[0]?.stones).toBeUndefined();
    });

    test("playerColor を渡すと仮石の色が反転する", () => {
      const second: Position = { row: 9, col: 9 };
      const exp = buildExplanation(flowIntervention, "fubuki", {
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: second, shape: "四三" },
        ],
        playerColor: "white",
      });
      const [aimView] = exp.views;
      expect(aimView?.stones).toEqual([
        { position: BEST, color: "white", label: "1" },
        { position: second, color: "white", label: "2" },
      ]);
    });

    test("受けの想定が無ければ×の説明はしない", () => {
      const exp = buildExplanation(flowIntervention, "fubuki", {
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: { row: 9, col: 9 }, shape: "四三" },
        ],
      });
      expect(joinText(exp.views[0]?.messages ?? [])).not.toContain("×");
    });

    test("受けの要素と流れが両方あるとき、受け文が流れ文より先に来る", () => {
      const removalDiff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [
            {
              position: BEST,
              selfCategory: "WEAK",
              opponentCategory: "WEAK",
              score: 100,
            },
          ],
        },
        played: {
          perspective: "black",
          points: [
            {
              position: { row: 2, col: 11 },
              selfCategory: "WEAK",
              opponentCategory: "SOLO_F3",
              score: 1800,
            },
          ],
        },
      };
      const exp = buildExplanation(flowIntervention, "fubuki", {
        prospectDiff: removalDiff,
        attackFlow: [
          { position: BEST, shape: "活三" },
          { position: { row: 9, col: 9 }, shape: "四三" },
        ],
      });
      const text = joinText(exp.views[0]?.messages ?? []);
      const removalAt = text.indexOf("止められる");
      const flowAt = text.indexOf("番号の順に");
      expect(removalAt).toBeGreaterThanOrEqual(0);
      expect(flowAt).toBeGreaterThan(removalAt);
    });

    test("被詰みは「相手の攻め」ビューを持ち、仮石（相手色始まり+通し番号）で手順を見せる", () => {
      const attack1: Position = { row: 5, col: 5 };
      const defense1: Position = { row: 6, col: 6 };
      const attack2: Position = { row: 4, col: 4 };
      const exp = buildExplanation(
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
      expect(exp.views.map((v) => v.id)).toEqual(["aim", "threat"]);
      const [, threatView] = exp.views;
      // 相手が先頭（black 側がプレイヤーの既定色なので相手=white）。
      expect(threatView?.stones).toEqual([
        { position: attack1, color: "white", label: "1" },
        { position: defense1, color: "black", label: "2" },
        { position: attack2, color: "white", label: "3" },
      ]);
      // マークは実手への cross のみ（手順番号は仮石が担う）。
      expect(threatView?.marks).toEqual([
        { positions: [PLAYED], markType: "cross" },
      ]);
      // 誰の手かはセリフで明示する。
      expect(joinText(threatView?.messages ?? [])).toContain("相手");
    });

    test("導入は共通で、ビューごとの本文と分かれている", () => {
      const exp = buildExplanation(flowIntervention, "fubuki", {
        prospectDiff: gainDiff,
        attackFlow: [
          { position: BEST, shape: null },
          { position: { row: 9, col: 9 }, shape: "活三" },
        ],
      });
      expect(exp.lead.text).toContain(formatMove(BEST));
      expect(exp.views[0]?.messages.length).toBeGreaterThan(0);
      expect(exp.views[0]?.messages[0]?.text).not.toBe(exp.lead.text);
    });
  });

  describe("達四点を「狙える」と語らない", () => {
    test("SOLO_F4（達四点）の gain は攻めとして言及しない", () => {
      // H8 I9 I8 H7 G10 H9 F9 で「G8ならF8とJ8の達四を狙えるんだ」と説明した
      // （2026-08-02 ボス指摘）。達四点は自分の活三が立っている間だけ存在し、
      // 相手は当然その活三を受けるので、狙いとして語ると見逃し頼みになる。
      const diff: ProspectDiff = {
        best: {
          perspective: "black",
          points: [
            {
              position: { row: 7, col: 5 }, // F8
              selfCategory: "SOLO_F4",
              opponentCategory: "WEAK",
              score: 2000,
            },
            {
              position: { row: 7, col: 9 }, // J8
              selfCategory: "SOLO_F4",
              opponentCategory: "WEAK",
              score: 2000,
            },
          ],
        },
        played: { perspective: "black", points: [] },
      };
      const text = textOf(
        buildExplanation(
          {
            category: "betterMove",
            bestMove: BEST,
            playedMove: PLAYED,
            scoreDiff: 500,
          },
          "fubuki",
          { prospectDiff: diff },
        ),
      );
      expect(text).not.toContain("達四を狙える");
      expect(text).not.toContain("達四");
    });
  });

  describe("prospectサマリの切り詰め（順位落ちを差分と誤認しない）", () => {
    const intervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 500,
    };
    const threatPoint: Position = { row: 10, col: 11 }; // L11 相当

    function removalDiff(best: ProspectDiff["best"]): ProspectDiff {
      return {
        best,
        played: {
          perspective: "black",
          points: [
            {
              position: threatPoint,
              selfCategory: "WEAK",
              opponentCategory: "SOLO_F3",
              score: 900,
            },
          ],
        },
      };
    }

    test("best側リストが切り詰め済みで最小スコア以下の点は「止められる」と言わない", () => {
      // 2026-08-02 の実プレイ: M12（跳び四）で自分の点が上位16点を占拠し、
      // 相手のL11活三が順位落ちしただけなのに「M12ならL11の活三を止められる」
      // と語った。順位落ちと真の弱体化は区別できないので断定しない。
      const text = textOf(
        buildExplanation(intervention, "fubuki", {
          prospectDiff: removalDiff({
            perspective: "black",
            truncated: true,
            points: [
              {
                position: { row: 1, col: 1 },
                selfCategory: "FOUR_THREE",
                opponentCategory: "WEAK",
                score: 5000,
              },
            ],
          }),
        }),
      );
      expect(text).not.toMatch(/止められる|消せる/);
    });

    test("切り詰めでも相手側最小スコアより強い点が消えたなら弱体化と断定してよい", () => {
      const text = textOf(
        buildExplanation(intervention, "fubuki", {
          prospectDiff: removalDiff({
            perspective: "black",
            truncated: true,
            points: [
              {
                position: { row: 1, col: 1 },
                selfCategory: "FOUR_THREE",
                opponentCategory: "WEAK",
                score: 500, // played側の 900 より小さい → 順位落ちでは説明できない
              },
            ],
          }),
        }),
      );
      expect(text).toMatch(/止められる|消せる/);
    });

    test("切り詰めが無ければ従来どおりリストに無い点は消えたとみなす", () => {
      const text = textOf(
        buildExplanation(intervention, "fubuki", {
          prospectDiff: removalDiff({
            perspective: "black",
            points: [
              {
                position: { row: 1, col: 1 },
                selfCategory: "FOUR_THREE",
                opponentCategory: "WEAK",
                score: 5000,
              },
            ],
          }),
        }),
      );
      expect(text).toMatch(/止められる|消せる/);
    });
  });

  describe("挙げた狙い点の記憶（mentionedTargets / playedWasSuggested）", () => {
    const gainPoint: Position = { row: 9, col: 9 };
    const intervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 500,
      principalVariation: [BEST, { row: 8, col: 8 }, { row: 10, col: 10 }],
    };
    const diff: ProspectDiff = {
      best: {
        perspective: "black",
        points: [
          {
            position: gainPoint,
            selfCategory: "SOLO_F3",
            opponentCategory: "WEAK",
            score: 900,
          },
        ],
      },
      played: { perspective: "black", points: [] },
    };

    test("prospectの狙い点とPVの自分の手をmentionedTargetsとして返す", () => {
      const exp = buildExplanation(intervention, "fubuki", {
        prospectDiff: diff,
      });
      expect(exp.mentionedTargets).toContain(formatMove(gainPoint));
      // PV の自分の手（偶数番目）。相手の受け（奇数番目）は含めない。
      expect(exp.mentionedTargets).toContain(formatMove(BEST));
      expect(exp.mentionedTargets).toContain(formatMove({ row: 10, col: 10 }));
      expect(exp.mentionedTargets).not.toContain(
        formatMove({ row: 8, col: 8 }),
      );
    });

    test("挙げた点を打った直後の指摘は一言添える", () => {
      // 「L9ならJ11の活三を狙えるんだ」→ J11 を打ったら「ここはJ11よりG7が
      // ぐっと良かったねぇ」と何の言及もなく否定された（2026-08-02 の実プレイ）。
      const exp = buildExplanation(intervention, "fubuki", {
        playedWasSuggested: true,
      });
      expect(exp.lead.text).toContain("さっき狙いに挙げた");
      expect(exp.lead.text).toContain(formatMove(PLAYED));
      expect(exp.lead.text).toContain(formatMove(BEST));
    });
  });

  describe("実手の対比説明（playedAssessment、07）", () => {
    const intervention: CoachIntervention = {
      category: "betterMove",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: 500,
      principalVariation: [BEST, { row: 8, col: 8 }],
    };
    const defenseFirstDiff: ProspectDiff = {
      best: {
        perspective: "black",
        points: [
          {
            position: BEST,
            selfCategory: "WEAK",
            opponentCategory: "WEAK",
            score: 100,
          },
        ],
      },
      played: {
        perspective: "black",
        points: [
          {
            position: BEST,
            selfCategory: "WEAK",
            opponentCategory: "FOUR_THREE",
            score: 4000,
          },
        ],
      },
    };

    test("浮いた手（aimless）は実手の座標入りで語る", () => {
      const text = textOf(
        buildExplanation(intervention, "fubuki", {
          playedAssessment: { kind: "aimless" },
        }),
      );
      expect(text).toContain(formatMove(PLAYED));
      expect(text).toContain("攻めにも受けにもつながらない");
    });

    test("受けが主文のとき（prospectRemovals あり）は形は作ったが優先順位が違うと語る", () => {
      const text = textOf(
        buildExplanation(intervention, "fubuki", {
          prospectDiff: defenseFirstDiff,
          playedAssessment: { kind: "shapeButWrongTiming", shape: "活三" },
        }),
      );
      expect(text).toContain(formatMove(PLAYED));
      expect(text).toContain("活三");
      expect(text).toContain("今は");
      expect(text).toContain(formatMove(BEST));
    });

    test("攻め同士の比較（受けが主文でない）では形の対比を語らない", () => {
      const text = textOf(
        buildExplanation(intervention, "fubuki", {
          playedAssessment: { kind: "shapeButWrongTiming", shape: "活三" },
        }),
      );
      expect(text).not.toContain("も分かるけど");
    });

    test("playedWasSuggested のときは対比文を出さない（重複回避）", () => {
      const exp = buildExplanation(intervention, "fubuki", {
        playedWasSuggested: true,
        playedAssessment: { kind: "aimless" },
      });
      expect(exp.lead.text).toContain("さっき狙いに挙げた");
      expect(textOf(exp)).not.toContain("攻めにも受けにもつながらない");
    });

    test("判定できない（null）ときは何も語らない", () => {
      const withNull = buildExplanation(intervention, "fubuki", {
        playedAssessment: null,
      });
      const without = buildExplanation(intervention, "fubuki", {});
      expect(textOf(withNull)).toBe(textOf(without));
    });
  });

  describe("lostPosition", () => {
    const base: CoachIntervention = {
      category: "lostPosition",
      bestMove: BEST,
      playedMove: PLAYED,
      scoreDiff: -100000,
      losingMoveIndex: 18,
    };

    test("明確なミスの敗着は「分かれ目」と断定して戻す提案をする", () => {
      const text = textOf(buildExplanation(base, "fubuki"));
      expect(text).toContain(`19手目の${formatMove(PLAYED)}が分かれ目`);
      expect(text).toContain(formatMove(BEST));
    });

    test("最善とほぼ同等だった手（着手時は無指摘）は断定せず「試してみる？」と言う", () => {
      // コーチ自身が同等と扱った手を後から敗着扱いすると矛盾する（2026-08-02）。
      const text = textOf(
        buildExplanation({ ...base, losingMoveNearBest: true }, "fubuki"),
      );
      expect(text).not.toContain("が分かれ目");
      expect(text).toContain("19手目の頃はまだ戦えたんだ");
      expect(text).toContain(`今度は${formatMove(BEST)}を試してみる？`);
    });

    test("敗着がコーチの挙げた狙い点なら、狙いを認めつつ順番を正す", () => {
      // 「K8ならI6の活三を狙えるんだ」と挙げた I6 を打ち、後にそれが敗着に
      // なった（2026-08-02）。断罪せず「狙いは悪くないが順番が違った」と言う。
      const text = textOf(
        buildExplanation({ ...base, losingMoveWasSuggested: true }, "fubuki"),
      );
      expect(text).not.toContain("が分かれ目");
      expect(text).toContain("狙いは悪くないんだけど");
      expect(text).toContain(`${formatMove(BEST)}が先だったんだ`);
    });

    test("敗着を特定できないときは断定なしで告知し、座標もマークも出さない", () => {
      // 全手番で最善どおりに打っていても負けることはある。黙って負けさせない
      // （2026-08-02 の実プレイ: 巻き戻し後の敗勢で無言のまま終局した）。
      const exp = buildExplanation(
        {
          category: "lostPosition",
          bestMove: BEST,
          playedMove: PLAYED,
          scoreDiff: -100000,
        },
        "fubuki",
      );
      const text = textOf(exp);
      expect(text).toContain("もう受けが無いんだ");
      expect(text).toContain("少しずつ差が開いちゃったんだ");
      expect(text).not.toContain("手目");
      expect(text).not.toContain(formatMove(BEST));
      expect(defaultMarks(exp)).toEqual([]);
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
    });
  });
});
