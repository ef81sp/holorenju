import { describe, expect, it, vi } from "vitest";

import type { EarlyMateSearcher } from "@/types/earlyMate";
import type { Position } from "@/types/game";

import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import { judgeAttack } from "./attackJudge";

const pos = (move: string): Position => parseMove(move);
const fmt = (line: Position[] | undefined): string[] =>
  (line ?? []).map(formatMove);

/** 探索の口の偽物。呼ばれた回数を数え、決めた手順を返す。 */
function fakeSearcher(from: Position[] | null = null): {
  searcher: EarlyMateSearcher;
  findWin: ReturnType<typeof vi.fn>;
  findWinFrom: ReturnType<typeof vi.fn>;
} {
  const findWin = vi.fn(() => Promise.resolve<Position[] | null>(null));
  const findWinFrom = vi.fn(() => Promise.resolve(from));
  return { searcher: { findWin, findWinFrom }, findWin, findWinFrom };
}

/** 棋譜の局面（次の手番が攻め側）で move を判定する。 */
function judge(
  history: string,
  move: string,
  line: string[],
  searcher: EarlyMateSearcher,
): ReturnType<typeof judgeAttack> {
  const { board, nextColor } = createBoardFromRecord(history);
  return judgeAttack(
    {
      board,
      attacker: nextColor as "black" | "white",
      history,
      move: pos(move),
      line: line.map(pos),
    },
    searcher,
  );
}

// 黒: H8 I8（横の二）。白は離れた所に 3 石。黒番
const BLACK_TWO = "H8 A1 I8 C1 O15 E1";
// 黒: H8 I8 J8（横の三）。白は離れた所に 3 石。黒番
const BLACK_THREE = "H8 A1 I8 C1 J8 E1 O15 O1";
// 黒: H8 I8 J8 K8（達四）。黒番
const BLACK_OPEN_FOUR = "H8 A1 I8 C1 J8 E1 K8 O1";

describe("judgeAttack", () => {
  it("五ができれば five（探索しない）", async () => {
    const { searcher, findWinFrom } = fakeSearcher();
    expect(await judge(BLACK_OPEN_FOUR, "L8", [], searcher)).toEqual({
      kind: "five",
    });
    expect(findWinFrom).not.toHaveBeenCalled();
  });

  it("禁手は forbidden", async () => {
    // 黒: H7 H9 G8 I8。H8 は三三
    const { searcher } = fakeSearcher();
    expect(
      await judge("H7 A1 H9 C1 G8 E1 I8 O15", "H8", ["H8"], searcher),
    ).toEqual({ kind: "forbidden" });
  });

  it("相手の四を止めていなければ fourNotBlocked", async () => {
    // 白: H9 I9 J9 K9（四）。黒番
    const { searcher } = fakeSearcher();
    expect(
      await judge("H8 H9 I8 I9 A1 J9 C1 K9", "E1", ["G9"], searcher),
    ).toEqual({ kind: "fourNotBlocked" });
  });

  it("相手の五の点が 2 つあるとき、1 つを止めただけでは fourNotBlocked（手順の初手でも認めない）", async () => {
    // 白: H9 I9 J9 K9（両端が空いた四）。五の点は G9 と L9
    const { searcher } = fakeSearcher();
    expect(
      await judge(
        "H8 H9 I8 I9 A1 J9 C1 K9",
        "G9",
        ["G9", "L9", "J8"],
        searcher,
      ),
    ).toEqual({ kind: "fourNotBlocked" });
  });

  it("手元の手順の初手なら、探索せずに認める。受けは 2 手目、続きは 3 手目以降", async () => {
    const { searcher, findWinFrom } = fakeSearcher();
    const result = await judge(BLACK_TWO, "J8", ["J8", "K8", "G8"], searcher);
    expect(result.kind).toBe("accepted");
    if (result.kind === "accepted") {
      expect(formatMove(result.reply)).toBe("K8");
      expect(fmt(result.nextLine)).toEqual(["G8"]);
    }
    expect(findWinFrom).not.toHaveBeenCalled();
  });

  it("四でも三でもない手は、探索せずに notFound", async () => {
    const { searcher, findWinFrom } = fakeSearcher([pos("B2")]);
    expect(await judge(BLACK_TWO, "B2", ["J8", "K8", "G8"], searcher)).toEqual({
      kind: "notFound",
    });
    expect(findWinFrom).not.toHaveBeenCalled();
  });

  it("手順と違う四・三は、その手から始まる手順を探す。無ければ notFound", async () => {
    const { searcher, findWinFrom } = fakeSearcher(null);
    expect(await judge(BLACK_TWO, "G8", ["J8", "K8", "G8"], searcher)).toEqual({
      kind: "notFound",
    });
    expect(findWinFrom).toHaveBeenCalledWith(BLACK_TWO, pos("G8"));
  });

  it("手順と違う四・三で、その手から始まる手順があれば認める", async () => {
    const { searcher } = fakeSearcher([pos("G8"), pos("F8"), pos("J8")]);
    const result = await judge(BLACK_TWO, "G8", ["J8", "K8", "G8"], searcher);
    expect(result.kind).toBe("accepted");
    if (result.kind === "accepted") {
      expect(formatMove(result.reply)).toBe("F8");
      expect(fmt(result.nextLine)).toEqual(["J8"]);
    }
  });

  it("探索が別の手から始まる手順を返したら notFound（認めない側に倒す）", async () => {
    const { searcher } = fakeSearcher([pos("J8"), pos("K8"), pos("G8")]);
    expect(await judge(BLACK_TWO, "G8", [], searcher)).toEqual({
      kind: "notFound",
    });
  });

  it("受けや続きの無い手順（止められない四で終わらない）は notFound（認めない側に倒す）", async () => {
    const { searcher } = fakeSearcher();
    // J8 は三になるだけで、止められない四ではない
    expect(await judge(BLACK_TWO, "J8", ["J8"], searcher)).toEqual({
      kind: "notFound",
    });
    expect(await judge(BLACK_TWO, "J8", ["J8", "K8"], searcher)).toEqual({
      kind: "notFound",
    });
  });

  describe("詰みの完了: 止められない四ができたら mate（探索しない）", () => {
    it("棒四（五の点が線の両側に 2 つ）", async () => {
      const { searcher, findWinFrom } = fakeSearcher();
      // 黒 H8 I8 J8 に K8 で、G8 と L8 が五の点
      expect(await judge(BLACK_THREE, "K8", [], searcher)).toEqual({
        kind: "mate",
        by: "straightFour",
      });
      expect(findWinFrom).not.toHaveBeenCalled();
    });

    it("四四（別々の線に四が 2 本）", async () => {
      // 白: H8 I8 J8（左の G8 は黒）と K5 K6 K7（下の K4 は黒）。
      // 白 K8 で、横の四（五の点 L8）と縦の四（五の点 K9）ができる
      const { searcher } = fakeSearcher();
      expect(
        await judge(
          "G8 H8 K4 I8 A1 J8 C1 K5 E1 K6 A15 K7 C15",
          "K8",
          [],
          searcher,
        ),
      ).toEqual({ kind: "mate", by: "doubleFour" });
    });

    it("五の点は 1 つだが、相手（黒）の止める点が禁手", async () => {
      // 白: F5 G5 H5（左の E5 は黒）。白 I5 で四、五の点は J5 だけ。
      // 黒: J4 J6 I4 K6 があり、J5 は黒の三三
      const { searcher } = fakeSearcher();
      expect(
        await judge("E5 F5 J4 G5 J6 H5 I4 A15 K6", "I5", [], searcher),
      ).toEqual({ kind: "mate", by: "forbiddenBlock" });
    });

    it("止められる四（五の点が 1 つで、止める点が打てる）は mate にしない", async () => {
      // 黒: H8 I8 J8（左の G8 は白）。黒 K8 で四、五の点は L8 だけ
      const { searcher } = fakeSearcher(null);
      expect(
        await judge("H8 G8 I8 A1 J8 C1 O15 E1", "K8", [], searcher),
      ).toEqual({ kind: "notFound" });
    });

    it("相手の四を止める手が、自分の棒四にもなる", async () => {
      // 白: H9 I9 J9 K9（四。G9 は黒が止めてある）。五の点は L9 だけ。
      // 黒: G9 と L6 L7 L8。L9 は白の四を止め、黒の縦の棒四（五の点 L5 と L10）になる
      const { searcher } = fakeSearcher();
      expect(
        await judge("G9 H9 L6 I9 L7 J9 L8 K9", "L9", [], searcher),
      ).toEqual({ kind: "mate", by: "straightFour" });
    });

    it("自分が止められない四を作っても、相手の四が残っていれば fourNotBlocked", async () => {
      // 白: H9 I9 J9 K9（両端が空いた四）。黒 K8 で棒四になるが、白が先に五を作る
      const { searcher } = fakeSearcher();
      expect(
        await judge("H8 H9 I8 I9 J8 J9 A1 K9", "K8", [], searcher),
      ).toEqual({ kind: "fourNotBlocked" });
    });
  });

  it("五は禁手に優先する（黒が五と同時に四四の形を作っても five）", async () => {
    // 黒: H8 I8 J8 K8（横）と L5 L6 L7（縦）。L8 は横の五で、縦は四になる
    const { searcher } = fakeSearcher();
    expect(
      await judge(
        "H8 A1 I8 C1 J8 E1 K8 A15 L5 C15 L6 E15 L7 O1",
        "L8",
        [],
        searcher,
      ),
    ).toEqual({ kind: "five" });
  });

  it("両ミセの手（四でも三でもない）は、手順を探す。あれば認める", async () => {
    // 実際の出題局面（黒番）。F8 は両ミセ
    const history = "H8 H9 H7 G8 F7 I9 I7 J7 G9 J6";
    const found = ["F8", "E9", "H10", "I11", "E7"].map(pos);
    const { searcher, findWinFrom } = fakeSearcher(found);
    const result = await judge(history, "F8", ["G6", "F5", "E8"], searcher);
    expect(findWinFrom).toHaveBeenCalledWith(history, pos("F8"));
    expect(result.kind).toBe("accepted");
    if (result.kind === "accepted") {
      expect(formatMove(result.reply)).toBe("E9");
    }
  });

  it("ミセ手にもならない静かな手は、探索せずに notFound", async () => {
    const history = "H8 H9 H7 G8 F7 I9 I7 J7 G9 J6";
    const { searcher, findWinFrom } = fakeSearcher([pos("A1")]);
    expect(await judge(history, "A1", ["G6"], searcher)).toEqual({
      kind: "notFound",
    });
    expect(findWinFrom).not.toHaveBeenCalled();
  });
});
