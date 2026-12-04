import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import { isWellFormedLine } from "@/logic/cpu/earlyMate/verifyLine";
import { getJushuPositions } from "@/logic/cpu/opening";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import type { EarlyMateCandidate } from "../types/earlyMate.ts";

import { attachLines, type BakedLines } from "./bakedLines";
import { endsInMate } from "./rapfiLine";
import {
  DIFF_MIN,
  EXCLUDED,
  LINES_PATH,
  selectProblems,
  SOKU_MAX,
  summarizeSelection,
} from "./selectProblems";

/** 幅などの既定を外から渡すための別名（内側の describe で selectProblems を包むときに使う） */
const selectAll = selectProblems;

/** 正着 1 手・誤着 1 手の候補を作る。 */

function candidate(
  over: {
    moves?: string;
    jushu?: string;
    rightMates?: (number | null)[];
    /** 正着（同じ局面の別の手順を、ほぼ同じ形として省かせないため） */
    rightMove?: string;
    rapfiLine?: EarlyMateCandidate["rapfiLine"];
    mistakeMates?: (number | null)[];
    seq?: string;
    otherLosing?: string[];
  } = {},
): EarlyMateCandidate {
  return {
    moves: over.moves ?? "H8 H9 I9 I8 G10 G7 G11 H7 G12",
    jushu: over.jushu ?? "花月",
    shape: "三",
    right: [
      {
        move: over.rightMove ?? "G9",
        natsu: false,
        rapfiMates: over.rightMates ?? [null, null],
      },
    ],
    mistakes: [
      {
        move: "G13",
        kind: "VCT",
        seq: over.seq ?? "F10 E9 H10 I10 F12 E13 F11 F9 E11",
        rapfiMates: over.mistakeMates ?? [11, 11],
      },
    ],
    otherLosing: over.otherLosing ?? [],
    rapfiLine: "rapfiLine" in over ? over.rapfiLine : [],
  };
}

describe("selectProblems", () => {
  it("正着に詰みが無ければ採用する", () => {
    const [p] = selectProblems([candidate()]);
    expect(p?.right).toEqual(["G9"]);
    expect(p?.rightMate).toEqual({ G9: null });
    expect(p?.mistakes).toEqual([
      {
        move: "G13",
        kind: "VCT",
        // Rapfi の 11 手（五まで）は、止められない四までで 9 手
        mate: 9,
        seq: "F10 E9 H10 I10 F12 E13 F11 F9 E11",
      },
    ]);
  });

  it("正着の詰みが誤着よりちょうど DIFF_MIN 手長ければ採用し、詰み手数を持たせる", () => {
    const [p] = selectProblems([candidate({ rightMates: [19, 17] })]);
    expect(DIFF_MIN).toBe(6);
    // Rapfi の 17 手 → 15 手。誤着は 9 手なので、差はちょうど 6
    expect(p?.rightMate).toEqual({ G9: 15 });
  });

  it("正着の詰みは測定のうち最短を採る（片方だけ詰みが出た場合も詰みありとする）", () => {
    expect(
      selectProblems([candidate({ rightMates: [null, 17] })])[0]?.rightMate,
    ).toEqual({ G9: 15 });
  });

  it("差が DIFF_MIN 手に満たなければ採用しない", () => {
    expect(selectProblems([candidate({ rightMates: [15, 15] })])).toEqual([]);
  });

  it("正着のほうが早いか同じ手数で詰むなら採用しない", () => {
    expect(selectProblems([candidate({ rightMates: [11, 11] })])).toEqual([]);
    expect(selectProblems([candidate({ rightMates: [9, 9] })])).toEqual([]);
  });

  it("誤着の詰みが SOKU_MAX 手を超えるなら採用しない", () => {
    // 止められない四までで 11 手（五までで数えた 13 手と同じ線引き）
    expect(SOKU_MAX).toBe(11);
    expect(selectProblems([candidate({ mistakeMates: [15, 15] })])).toEqual([]);
  });

  it("誤着の詰みがちょうど SOKU_MAX 手なら採用する", () => {
    const [p] = selectProblems([candidate({ mistakeMates: [13, 15] })]);
    expect(p?.mistakes[0]?.mate).toBe(11);
  });

  it("誤着の詰み手数は Rapfi の測定の最短を採る（自前の手順の長さは使わない）", () => {
    // 自前の手順は 9 手（止められない四まで）だが、受けが最も粘った場合の手数では
    // ないので、採否には使わない。Rapfi の 13 手（五まで）から 2 を引いた 11 手を採る
    const [p] = selectProblems([candidate({ mistakeMates: [13, 13] })]);
    expect(p?.mistakes[0]?.mate).toBe(11);
    expect(selectProblems([candidate({ mistakeMates: [15, 17] })])).toEqual([]);
  });

  it("誤着に Rapfi の詰みの測定が無い候補は誤りとして止める", () => {
    expect(() =>
      selectProblems([candidate({ mistakeMates: [null, null] })]),
    ).toThrow();
  });

  it("正着の詰みが SOKU_MAX 手以内（正着も即詰み）なら、差があっても採用しない", () => {
    // Rapfi の値で誤着 5 手・正着 13 手（止められない四までなら 3 手と 11 手。差 8）
    const both = candidate({ mistakeMates: [5, 5], rightMates: [13, 13] });
    expect(selectProblems([both])).toEqual([]);
    // 正着が 15 手なら採用
    const ok = candidate({ mistakeMates: [5, 5], rightMates: [15, 15] });
    expect(selectProblems([ok])).toHaveLength(1);
  });

  it("誤着が複数あるとき、短い順に並べ、即詰みでない誤着は losing に回す", () => {
    const base = candidate();
    const [p] = selectProblems([
      {
        ...base,
        mistakes: [
          {
            move: "G14",
            kind: "VCT",
            seq: "F10 E9 H10",
            rapfiMates: [15, 15],
          },
          {
            move: "G15",
            kind: "VCT",
            seq: "F10 E9 H10 I10 F12 E13 F11 F9 E11",
            rapfiMates: [11, 11],
          },
          { move: "G13", kind: "VCF", seq: "F10 E9 H10", rapfiMates: [5, 5] },
        ],
      },
    ]);
    expect(p?.mistakes.map((m) => [m.move, m.mate])).toEqual([
      ["G13", 3],
      ["G15", 9],
    ]);
    expect(p?.losing).toEqual([{ move: "G14", mate: 13 }]);
  });

  it("正着が複数あるとき、最も長く粘れる手を基準にし、届かない正着は losing に回す", () => {
    const base = candidate();
    const [p] = selectProblems([
      {
        ...base,
        right: [
          { move: "G9", natsu: false, rapfiMates: [15, 15] },
          { move: "G8", natsu: true, rapfiMates: [21, 19] },
        ],
      },
    ]);
    // 誤着は 9 手。G8 は 17 手（差 8）で正着、G9 は 13 手（差 4）で負ける止め手
    expect(p?.right).toEqual(["G8"]);
    expect(p?.rightNatsu).toEqual(["G8"]);
    expect(p?.rightMate).toEqual({ G8: 17 });
    expect(p?.losing).toEqual([{ move: "G9", mate: 13 }]);
  });

  it("正着か誤着が無い候補は誤りとして止める", () => {
    expect(() => selectProblems([{ ...candidate(), right: [] }])).toThrow();
    expect(() => selectProblems([{ ...candidate(), mistakes: [] }])).toThrow();
  });

  it("出題しない負ける止め手を losing に入れる", () => {
    const [p] = selectProblems([candidate({ otherLosing: ["G14"] })]);
    expect(p?.losing).toEqual([{ move: "G14", mate: null }]);
  });

  it("EXCLUDED の局面は、採用条件を満たしても採用しない", () => {
    const [excluded] = EXCLUDED;
    expect(excluded).toBeDefined();
    expect(selectProblems([candidate({ moves: excluded?.moves })])).toEqual([]);
  });

  it("実戦では打たない手を含む局面は、採用条件を満たしても採用しない", () => {
    // 6 手目 F12 が、どの石からも 3 路以上離れている（unnaturalMove.ts）
    expect(
      selectProblems([candidate({ moves: "H8 I9 H7 G9 I8 F12 H6 H5 J9" })]),
    ).toEqual([]);
  });

  describe("Rapfi の各手の測定による除外", () => {
    const withLine = (
      before: number | null,
      after: number | null,
    ): EarlyMateCandidate =>
      candidate({ rapfiLine: [{ ply: 7, best: "J8", before, after }] });
    // 評価を持たない項目で舐めプ・ぬるい受けだけを見るので、幅は当てない
    const selectWithMargin = (
      candidates: EarlyMateCandidate[],
      margin: number | null = null,
    ): ReturnType<typeof selectAll> => selectAll(candidates, margin);

    it("即詰みを打たず、勝ちを手放した手（舐めプ）があれば採用しない", () => {
      expect(selectWithMargin([withLine(13, null)])).toEqual([]);
      expect(selectWithMargin([withLine(13, -20)])).toEqual([]);
    });

    it("即詰みを打たず、勝ちを 2 手以上遅らせた手（舐めプ）があれば採用しない", () => {
      // 最善を打てば、打った後は 12 手
      expect(selectWithMargin([withLine(13, 14)])).toEqual([]);
      expect(selectWithMargin([withLine(13, 12)])).toHaveLength(1);
    });

    it("逃した勝ちが即詰みでなければ採用する", () => {
      // Rapfi の 15 手（五まで）は、止められない四までで 13 手
      expect(selectWithMargin([withLine(15, null)])).toHaveLength(1);
    });

    it("相手に即詰みを許した手（ぬるい受け）があれば採用しない", () => {
      expect(selectWithMargin([withLine(null, -13)])).toEqual([]);
      expect(selectWithMargin([withLine(-20, -13)])).toEqual([]);
      // 最善の受けなら、打った後は 15 手で負ける
      expect(selectWithMargin([withLine(-16, -13)])).toEqual([]);
      expect(selectWithMargin([withLine(25, -9)])).toEqual([]);
    });

    it("許した勝ちが即詰みでないか、打つ前から同じ速さで負けていれば採用する", () => {
      expect(selectWithMargin([withLine(null, -15)])).toHaveLength(1);
      expect(selectWithMargin([withLine(-14, -13)])).toHaveLength(1);
    });

    it("評価の損（勝率の差）が幅を超える手があれば、実戦的でないので採用しない", () => {
      const withEval = (
        beforeEval: number,
        afterEval: number,
      ): EarlyMateCandidate =>
        candidate({
          rapfiLine: [
            {
              ply: 7,
              best: "J8",
              before: null,
              after: null,
              beforeEval,
              afterEval,
            },
          ],
        });
      // 互角から評価 400 落とす手は、勝率で約 0.38 の損
      expect(selectWithMargin([withEval(0, -400)], 0.2)).toEqual([]);
      expect(selectWithMargin([withEval(0, -40)], 0.2)).toHaveLength(1);
      // 幅を決めていない間（null）は判定しない
      expect(selectWithMargin([withEval(0, -400)], null)).toHaveLength(1);
    });

    it("損が幅ちょうどなら採用する", () => {
      const entry = { ply: 7, best: "J8", before: null, after: null };
      const loss = 1 / (1 + Math.exp(2));
      expect(
        selectWithMargin(
          [
            candidate({
              rapfiLine: [{ ...entry, beforeEval: 0, afterEval: -400 }],
            }),
          ],
          0.5 - loss,
        ),
      ).toHaveLength(1);
    });

    it("ぬるい受けにも当たる手は、ぬるい受けとして数える。幅を渡すと実戦的でない手を数える", () => {
      const loose = candidate({
        rapfiLine: [
          {
            ply: 7,
            best: "J8",
            before: null,
            after: -13,
            beforeEval: 0,
            afterEval: -29987,
          },
        ],
      });
      const unrealistic = candidate({
        rapfiLine: [
          {
            ply: 7,
            best: "J8",
            before: null,
            after: null,
            beforeEval: 0,
            afterEval: -400,
          },
        ],
      });
      const summary = summarizeSelection([loose, unrealistic], 0.2);
      expect(summary.rejectedLoose).toBe(1);
      expect(summary.rejectedUnrealistic).toBe(1);
    });

    it("幅を当てるとき、評価を測っていない手があれば誤りとして止める", () => {
      expect(() =>
        selectWithMargin(
          [
            candidate({
              rapfiLine: [{ ply: 7, best: "J8", before: null, after: null }],
            }),
          ],
          0.2,
        ),
      ).toThrow("7 手目");
    });

    it("測っていない候補は誤りとして止める", () => {
      expect(() =>
        selectWithMargin([candidate({ rapfiLine: undefined })]),
      ).toThrow("Rapfi");
    });
  });

  it("盤の向きを珠形図の標準（白 2 が H9 か I9）に揃える", () => {
    // 既定の候補を左右に鏡映したもの（花月の黒 3 が G9）
    const mirrored: EarlyMateCandidate = {
      ...candidate({
        moves: "H8 H9 G9 G8 I10 I7 I11 H7 I12",
        seq: "J10 K9 H10 G10 J12 K13 J11 J9 K11",
      }),
    };
    mirrored.right = mirrored.right.map((r) => ({ ...r, move: "I9" }));
    mirrored.mistakes = mirrored.mistakes.map((m) => ({ ...m, move: "I13" }));
    expect(selectProblems([mirrored])).toEqual(selectProblems([candidate()]));
  });

  it("誤着の詰みの短い順に並べ、1 から問番号を振る", () => {
    const out = selectProblems([
      // 珠形名・棋譜の順では、この並びのまま
      candidate({
        moves: "H8 H9 I9 G7 G10 I8 G11 H7 G12",
        mistakeMates: [13, 13],
        rightMove: "F12",
      }),
      candidate({ mistakeMates: [9, 9] }),
    ]);
    expect(out.map((p) => [p.id, p.mistakes[0]?.mate])).toEqual([
      [1, 7],
      [2, 11],
    ]);
  });

  it("詰みの長さが同じなら、珠形名、棋譜の順に並べる", () => {
    const out = selectProblems([
      candidate({ jushu: "雨月", moves: "H8 H9 I8 G7 J8 K8 G9" }),
      candidate({ jushu: "花月", moves: "H8 H9 I9 I8 G10 G7 G11 H7 G12" }),
      candidate({
        jushu: "花月",
        moves: "H8 H9 I9 G7 G10 I8 G11 H7 G12",
        rightMove: "F12",
      }),
    ]);
    expect(out.map((p) => [p.id, p.jushu, p.moves])).toEqual([
      [1, "雨月", "H8 H9 I8 G7 J8 K8 G9"],
      [2, "花月", "H8 H9 I9 G7 G10 I8 G11 H7 G12"],
      [3, "花月", "H8 H9 I9 I8 G10 G7 G11 H7 G12"],
    ]);
  });
});

describe("同梱する問題データ", () => {
  const candidates = JSON.parse(
    readFileSync(
      new URL("../data/early-mate-candidates.json", import.meta.url),
      "utf8",
    ),
  ) as EarlyMateCandidate[];
  const shipped = JSON.parse(
    readFileSync(
      new URL("../../src/assets/early-mate-problems.json", import.meta.url),
      "utf8",
    ),
  ) as EarlyMateProblem[];

  it("候補データと焼き込んだ手順から作り直した結果と一致する", () => {
    const lines = JSON.parse(readFileSync(LINES_PATH, "utf8")) as BakedLines;
    expect(shipped).toEqual(attachLines(selectProblems(candidates), lines));
  });

  it("採否の内訳", () => {
    const summary = summarizeSelection(candidates);
    expect(summary.candidates).toBe(candidates.length);
    expect(summary.picked).toBe(shipped.length);
    expect(
      summary.adopted +
        summary.rejectedRightNotSlower +
        summary.rejectedMistakeTooSlow +
        summary.rejectedRightAlsoSoku +
        summary.rejectedDiffTooSmall +
        summary.rejectedExcluded +
        summary.rejectedUnnatural +
        summary.rejectedSlack +
        summary.rejectedLoose +
        summary.rejectedUnrealistic,
    ).toBe(candidates.length);
    expect(summary.rejectedExcluded).toBe(EXCLUDED.length);
    expect(summary).toMatchInlineSnapshot(`
      {
        "adopted": 318,
        "adoptedByDiff": 265,
        "adoptedNoMate": 53,
        "candidates": 1241,
        "picked": 200,
        "rejectedDiffTooSmall": 173,
        "rejectedExcluded": 10,
        "rejectedLoose": 3,
        "rejectedMistakeTooSlow": 160,
        "rejectedRightAlsoSoku": 161,
        "rejectedRightNotSlower": 173,
        "rejectedSlack": 24,
        "rejectedUnnatural": 37,
        "rejectedUnrealistic": 182,
      }
    `);
  });

  it("不変条件: 正着は 1 手以上、正着・誤着・負ける止め手は重ならず、どれも出題局面の空点", () => {
    for (const p of shipped) {
      const { board } = createBoardFromRecord(p.moves);
      const all = [
        ...p.right,
        ...p.mistakes.map((m) => m.move),
        ...p.losing.map((m) => m.move),
      ];
      expect(p.right.length, p.moves).toBeGreaterThan(0);
      expect(p.mistakes.length, p.moves).toBeGreaterThan(0);
      expect(new Set(all).size, p.moves).toBe(all.length);
      for (const mv of all) {
        const { row, col } = parseMove(mv);
        expect(board[row]?.[col], `${p.moves} ${mv}`).toBeNull();
      }
      expect(Object.keys(p.rightMate).toSorted(), p.moves).toEqual(
        p.right.toSorted(),
      );
      expect(p.rightNatsu.every((mv) => p.right.includes(mv))).toBe(true);
    }
  });

  it("不変条件: 誤着は即詰み（SOKU_MAX 手以内）で短い順、正着は詰みなしか、即詰みでなく DIFF_MIN 手以上長い", () => {
    for (const p of shipped) {
      const mates = p.mistakes.map((m) => m.mate);
      expect(mates, p.moves).toEqual(mates.toSorted((a, b) => a - b));
      expect(Math.max(...mates), p.moves).toBeLessThanOrEqual(SOKU_MAX);
      for (const mate of Object.values(p.rightMate)) {
        if (mate !== null) {
          expect(mate, p.moves).toBeGreaterThan(SOKU_MAX);
          expect(mate - Math.min(...mates), p.moves).toBeGreaterThanOrEqual(
            DIFF_MIN,
          );
        }
      }
    }
  });

  it("不変条件: 誤着の手順は攻め手で終わる（長さが奇数）", () => {
    for (const p of shipped) {
      for (const m of p.mistakes) {
        expect(m.seq.split(" ").length % 2, `${p.moves} ${m.move}`).toBe(1);
      }
    }
  });

  it("不変条件: 3 手目までが珠形図の標準の向き（白 2 は H9 か I9）", () => {
    for (const p of shipped) {
      const standard = getJushuPositions(p.jushu, true)?.map(formatMove);
      expect(p.moves.split(" ").slice(0, 3), p.moves).toEqual(standard);
      expect(["H9", "I9"]).toContain(standard?.[1]);
    }
  });

  it("不変条件: 焼き込んだ勝ち手順は、誤着の後の局面の空点に順に置け、攻め手で終わる", () => {
    for (const p of shipped) {
      for (const m of p.mistakes) {
        const moves = m.line.split(" ");
        expect(moves.length % 2, `${p.moves} ${m.move}`).toBe(1);
        const { board } = createBoardFromRecord(`${p.moves} ${m.move}`);
        // 手順の手は、順に空点へ置ける
        for (const move of moves) {
          const { row, col } = parseMove(move);
          expect(board[row]?.[col], `${p.moves} ${m.move}: ${move}`).toBeNull();
          board[row]![col] = "black";
        }
      }
    }
  });

  it("不変条件: 焼き込んだ勝ち手順の長さは、誤着の詰み手数と同じ（台詞の「◯ 手で」と画面の手順を揃える）", () => {
    for (const p of shipped) {
      for (const m of p.mistakes) {
        expect(m.line.split(" ").length, `問 ${p.id} ${m.move}`).toBe(m.mate);
      }
    }
  });

  it("不変条件: 焼き込んだ勝ち手順は形が整っていて（相手の五の点を残さず、受けが五にならない）、最後の攻め手で初めて詰む", async () => {
    await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
    for (const p of shipped) {
      for (const m of p.mistakes) {
        const history = `${p.moves} ${m.move}`;
        const moves = m.line.split(" ");
        const { board, nextColor } = createBoardFromRecord(history);
        expect(
          isWellFormedLine(
            board,
            nextColor as "black" | "white",
            moves.map(parseMove),
          ),
          `問 ${p.id} ${m.move}`,
        ).toBe(true);
        const matedAt = moves
          .map((_, i) => i)
          .filter(
            (i) =>
              i % 2 === 0 &&
              endsInMate([history, ...moves.slice(0, i + 1)].join(" ")),
          );
        expect(matedAt, `問 ${p.id} ${m.move}`).toEqual([moves.length - 1]);
      }
    }
  });

  it("問番号は 1 からの連番", () => {
    expect(shipped.map((p) => p.id)).toEqual(shipped.map((_, i) => i + 1));
  });
});
