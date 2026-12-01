/**
 * 相手の詰みの手順に入ったときの知らせ（docs/coach-mode/08 §6.9）
 */

import { describe, expect, test } from "vitest";

import type { CoachOpponentWin } from "@/types/coach";
import type { ForcedWinNode } from "@/types/review";

import { parseMove } from "@/logic/gameRecordParser";

import {
  buildMateNoticeExplanation,
  decideMateNotice,
} from "./coachMateNotice";

const p = parseMove;

function win(overrides: Partial<CoachOpponentWin> = {}): CoachOpponentWin {
  return {
    type: "vct",
    sequence: [p("G8"), p("G6"), p("G10"), p("G11"), p("F9")],
    immediateFive: false,
    openFour: false,
    ...overrides,
  };
}

/** 受けが 2 通りある詰み木（G8 → G6 か G10 → …）。 */
const TREE: ForcedWinNode = {
  attackerMove: p("G8"),
  defenses: [
    {
      defenderMove: p("G6"),
      next: { attackerMove: p("G10"), defenses: [] },
    },
    {
      defenderMove: p("G10"),
      next: { attackerMove: p("G6"), defenses: [] },
    },
  ],
};

describe("decideMateNotice", () => {
  test("相手の詰みが無ければ知らせない", () => {
    expect(decideMateNotice(null, p("G8"))).toBeNull();
  });

  test("相手が詰みの初手を打ったら知らせる（手順は検出したもの）", () => {
    const notice = decideMateNotice(win(), p("G8"));
    expect(notice?.type).toBe("vct");
    expect(notice?.sequence[0]).toEqual(p("G8"));
    expect(notice?.tree).toBeUndefined();
  });

  test("相手が別の手を打ったら知らせない（その手順に入ったとは言えない）", () => {
    expect(decideMateNotice(win(), p("A1"))).toBeNull();
  });

  test("詰み木の初手と同じなら、木を付ける（自分の受けを選べる）", () => {
    const notice = decideMateNotice(win({ tree: TREE }), p("G8"));
    expect(notice?.tree).toBe(TREE);
  });

  test("詰み木の初手が打たれた手と違えば、木は使わず検出した手順を見せる", () => {
    const other: ForcedWinNode = { attackerMove: p("F9"), defenses: [] };
    const notice = decideMateNotice(win({ tree: other }), p("G8"));
    expect(notice?.tree).toBeUndefined();
    expect(notice?.sequence[0]).toEqual(p("G8"));
  });

  test("検出した手順の初手とは違っても、詰み木の初手なら知らせる", () => {
    const notice = decideMateNotice(
      win({ sequence: [p("F9"), p("E9")], tree: TREE }),
      p("G8"),
    );
    expect(notice?.tree).toBe(TREE);
    // 見せる手順は木の本線（打たれた手から始まる）。
    expect(notice?.sequence[0]).toEqual(p("G8"));
  });
});

describe("buildMateNoticeExplanation", () => {
  const notice = decideMateNotice(win({ tree: TREE }), p("G8"))!;

  test("導入で、詰みの種類と受けが無いことを言う", () => {
    const { lead } = buildMateNoticeExplanation(notice, {
      playerColor: "black",
      continued: false,
    });
    expect(lead.text).toBe(
      "相手の追い詰めが決まる形に入っちゃったよ。もう受けが無いんだ。手順は「相手の攻め」で見られるからね。",
    );
  });

  test("続いている間は短く言う", () => {
    const { lead } = buildMateNoticeExplanation(notice, {
      playerColor: "black",
      continued: true,
    });
    expect(lead.text).toBe(
      "相手の追い詰めが続いているよ。手順は「相手の攻め」で見られるからね。",
    );
  });

  test("ビューは「今の局面」と「相手の攻め」。既定は盤に何も重ねない", () => {
    const { views } = buildMateNoticeExplanation(notice, {
      playerColor: "black",
      continued: false,
    });
    expect(views.map((v) => v.label)).toEqual(["今の局面", "相手の攻め"]);
    expect(views[0]!.marks).toEqual([]);
    expect(views[0]!.stones).toBeUndefined();
    expect(views[0]!.hiddenStone).toBeUndefined();
  });

  test("「相手の攻め」は、打たれた手を 1 として手順を見せる（盤の石は外す）", () => {
    const { views } = buildMateNoticeExplanation(notice, {
      playerColor: "black",
      continued: false,
    });
    const threat = views[1]!;
    expect(threat.id).toBe("threat");
    expect(threat.hiddenStone).toEqual(p("G8"));
    expect(threat.stones![0]).toEqual({
      position: p("G8"),
      color: "white",
      label: "1",
    });
    expect(threat.stones![1]!.color).toBe("black");
    expect(threat.flowTree).toEqual({ tree: TREE, firstColor: "white" });
    expect(threat.messages[0]!.text).toBe(
      "盤の番号の順に進むんだ。1は相手がいま打った手だよ。自分の受けは右で選べるよ。どう受けても決まっちゃうんだ。",
    );
  });

  test("受けの分岐が無ければ、受けは想定と言う", () => {
    const plain = decideMateNotice(win({ type: "vcf" }), p("G8"))!;
    const { lead, views } = buildMateNoticeExplanation(plain, {
      playerColor: "white",
      continued: false,
    });
    expect(lead.text).toContain("相手の四追いが決まる形");
    expect(views[1]!.flowTree).toBeUndefined();
    expect(views[1]!.stones![0]!.color).toBe("black");
    expect(views[1]!.messages[0]!.text).toBe(
      "盤の番号の順に進むんだ。1は相手がいま打った手だよ。自分の色の石は受けの想定だよ。",
    );
  });
});
