import { describe, expect, it } from "vitest";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import {
  forcedMove,
  isPlayableAttack,
  isPlayableReply,
  judgeAttack,
  judgeReply,
  outcomeOf,
} from "./mateJudge";

type Side = "black" | "white";

/** 棋譜の局面（次の手番が攻め側）で move を判定する。 */
function attack(history: string, move: string): ReturnType<typeof judgeAttack> {
  const { board, nextColor } = createBoardFromRecord(history);
  return judgeAttack(board, nextColor as Side, parseMove(move));
}

/** 棋譜の局面（次の手番が受け側＝CPU）で reply を判定する。 */
function reply(history: string, move: string): ReturnType<typeof judgeReply> {
  const { board, nextColor } = createBoardFromRecord(history);
  return judgeReply(board, nextColor as Side, parseMove(move));
}

// 黒: H8 I8（横の二）。白は離れた所に 3 石。黒番
const BLACK_TWO = "H8 A1 I8 C1 O15 E1";
// 黒: H8 I8 J8（横の三）。白は離れた所に 3 石。黒番
const BLACK_THREE = "H8 A1 I8 C1 J8 E1 O15 O1";
// 黒: H8 I8 J8 K8（達四）。黒番
const BLACK_OPEN_FOUR = "H8 A1 I8 C1 J8 E1 K8 O1";

describe("judgeAttack", () => {
  it("五ができれば five", () => {
    expect(attack(BLACK_OPEN_FOUR, "L8")).toEqual({ kind: "five" });
  });

  it("禁手は forbidden", () => {
    // 黒: H7 H9 G8 I8。H8 は三三
    expect(attack("H7 A1 H9 C1 G8 E1 I8 O15", "H8")).toEqual({
      kind: "forbidden",
    });
  });

  it("相手の四を止めていなければ fourNotBlocked", () => {
    // 白: H9 I9 J9 K9（四）。黒番
    expect(attack("H8 H9 I8 I9 A1 J9 C1 K9", "E1")).toEqual({
      kind: "fourNotBlocked",
    });
  });

  it("相手の五の点が 2 つあるとき、1 つを止めただけでは fourNotBlocked", () => {
    // 白: H9 I9 J9 K9（両端が空いた四）。五の点は G9 と L9
    expect(attack("H8 H9 I8 I9 A1 J9 C1 K9", "G9")).toEqual({
      kind: "fourNotBlocked",
    });
  });

  it("四・三でない静かな手も打たせる（play）", () => {
    expect(attack(BLACK_TWO, "B2")).toEqual({ kind: "play" });
    expect(attack(BLACK_TWO, "J8")).toEqual({ kind: "play" });
  });

  it("止められる四（五の点が 1 つで、止める点が打てる）は play", () => {
    // 黒: H8 I8 J8（左の G8 は白）。黒 K8 で四、五の点は L8 だけ
    expect(attack("H8 G8 I8 A1 J8 C1 O15 E1", "K8")).toEqual({
      kind: "play",
    });
  });

  describe("止められない四ができたら mate", () => {
    it("棒四（五の点が線の両側に 2 つ）", () => {
      expect(attack(BLACK_THREE, "K8")).toEqual({
        kind: "mate",
        by: "straightFour",
      });
    });

    it("四四（別々の線に四が 2 本）", () => {
      // 白: H8 I8 J8（左の G8 は黒）と K5 K6 K7（下の K4 は黒）。
      // 白 K8 で、横の四（五の点 L8）と縦の四（五の点 K9）ができる
      expect(attack("G8 H8 K4 I8 A1 J8 C1 K5 E1 K6 A15 K7 C15", "K8")).toEqual({
        kind: "mate",
        by: "doubleFour",
      });
    });

    it("五の点は 1 つだが、相手（黒）の止める点が禁手", () => {
      // 白: F5 G5 H5（左の E5 は黒）。白 I5 で四、五の点は J5 だけ。
      // 黒: J4 J6 I4 K6 があり、J5 は黒の三三
      expect(attack("E5 F5 J4 G5 J6 H5 I4 A15 K6", "I5")).toEqual({
        kind: "mate",
        by: "forbiddenBlock",
      });
    });

    it("相手の四を止める手が、自分の棒四にもなる", () => {
      // 白: H9 I9 J9 K9（四。G9 は黒が止めてある）。五の点は L9 だけ。
      // 黒: G9 と L6 L7 L8。L9 は白の四を止め、黒の縦の棒四（五の点 L5 と L10）になる
      expect(attack("G9 H9 L6 I9 L7 J9 L8 K9", "L9")).toEqual({
        kind: "mate",
        by: "straightFour",
      });
    });

    it("自分が止められない四を作っても、相手の四が残っていれば fourNotBlocked", () => {
      // 白: H9 I9 J9 K9（両端が空いた四）。黒 K8 で棒四になるが、白が先に五を作る
      expect(attack("H8 H9 I8 I9 J8 J9 A1 K9", "K8")).toEqual({
        kind: "fourNotBlocked",
      });
    });
  });

  it("五は禁手に優先する（黒が五と同時に四四の形を作っても five）", () => {
    // 黒: H8 I8 J8 K8（横）と L5 L6 L7（縦）。L8 は横の五で、縦は四になる
    expect(
      attack("H8 A1 I8 C1 J8 E1 K8 A15 L5 C15 L6 E15 L7 O1", "L8"),
    ).toEqual({ kind: "five" });
  });

  it("判定の後、盤は元のまま", () => {
    const { board, nextColor } = createBoardFromRecord(BLACK_THREE);
    const before = JSON.stringify(board);
    judgeAttack(board, nextColor as Side, parseMove("K8"));
    expect(JSON.stringify(board)).toBe(before);
  });
});

describe("outcomeOf", () => {
  it("五・止められない四・それ以外", () => {
    const { board } = createBoardFromRecord(BLACK_THREE);
    expect(outcomeOf(board, "black", parseMove("K8"))).toEqual({
      kind: "mate",
      by: "straightFour",
    });
    expect(outcomeOf(board, "black", parseMove("B2"))).toBeNull();
    const four = createBoardFromRecord(BLACK_OPEN_FOUR).board;
    expect(outcomeOf(four, "black", parseMove("L8"))).toEqual({ kind: "five" });
  });
});

describe("judgeReply（CPU＝受け側の手の後）", () => {
  // 白番の局面。黒（攻め側）: H8 I8 J8（三）。白: A1 C1 E1 と O15
  const WHITE_TO_MOVE = "H8 A1 I8 C1 J8 E1 O1";

  it("CPU の五は lost（五）", () => {
    // 白: H9 I9 J9 K9（四）、白番
    expect(reply("A1 H9 C1 I9 E1 J9 O15 K9 O1", "L9")).toEqual({
      kind: "five",
    });
  });

  it("CPU の止められない四は mate（CPU の勝ち）", () => {
    // 白: H9 I9 J9（三）、白番。K9 で棒四
    expect(reply("A1 H9 C1 I9 E1 J9 O15", "K9")).toEqual({
      kind: "mate",
      by: "straightFour",
    });
  });

  it("ふつうの受けは continue（受けは四でない）", () => {
    expect(reply(WHITE_TO_MOVE, "G8")).toEqual({
      kind: "continue",
      replyIsFour: false,
    });
  });

  it("受けが四なら replyIsFour（受け側＝CPU に五の点ができた）", () => {
    // 白: H9 I9 J9（G9 は黒）。白 K9 で四、五の点は L9
    expect(reply("G9 H9 A1 I9 C1 J9 O15", "K9")).toEqual({
      kind: "continue",
      replyIsFour: true,
    });
  });

  it("CPU が止められない四を作っても、攻め側の五の点が残っていれば continue（攻め側が先に五）", () => {
    // 黒: H8 I8 J8 K8（G8 は白で止め、五の点 L8）と O1。白: G8 H9 I9 J9。白番。
    // 白 K9 は棒四だが、黒の四を止めていないので黒が先に五を作る
    expect(reply("H8 G8 I8 H9 J8 I9 K8 J9 O1", "K9")).toEqual({
      kind: "continue",
      replyIsFour: true,
    });
  });
});

// 黒: H8 I8（横）と J10 J11（縦）。J8 は三三（禁手）。黒番
const BLACK_DOUBLE_THREE = "H8 A1 I8 C1 J10 E1 J11 O1";

/** 棋譜の局面と、次に打つ側。 */
function at(history: string): {
  board: ReturnType<typeof createBoardFromRecord>["board"];
  side: Side;
} {
  const { board, nextColor } = createBoardFromRecord(history);
  return { board, side: nextColor as Side };
}

describe("isPlayableAttack（攻め側の手として打てるか）", () => {
  it("空点の普通の手は打てる", () => {
    const { board, side } = at(BLACK_TWO);
    expect(isPlayableAttack(board, side, parseMove("J8"))).toBe(true);
  });

  it("石のある点・禁手・相手の四を止めない手は打てない", () => {
    const two = at(BLACK_TWO);
    expect(isPlayableAttack(two.board, two.side, parseMove("H8"))).toBe(false);
    const doubleThree = at(BLACK_DOUBLE_THREE);
    expect(
      isPlayableAttack(doubleThree.board, doubleThree.side, parseMove("J8")),
    ).toBe(false);
    // 白番で、黒の達四を止めない手
    const four = at(`${BLACK_OPEN_FOUR} O14`);
    expect(isPlayableAttack(four.board, four.side, parseMove("A15"))).toBe(
      false,
    );
  });
});

describe("isPlayableReply（CPU の受けとして置けるか）", () => {
  it("空点なら置ける。石のある点と、黒の禁手は置けない", () => {
    const { board, side } = at(BLACK_DOUBLE_THREE);
    expect(isPlayableReply(board, side, parseMove("A15"))).toBe(true);
    expect(isPlayableReply(board, side, parseMove("H8"))).toBe(false);
    expect(isPlayableReply(board, side, parseMove("J8"))).toBe(false);
  });
});

describe("forcedMove（盤から決まる次の一手）", () => {
  it("自分に五の点があれば五、相手に五の点があれば止め、無ければ null", () => {
    const four = at(BLACK_OPEN_FOUR);
    const five = forcedMove(four.board, "black");
    const block = forcedMove(four.board, "white");
    expect(["G8", "L8"].map(parseMove)).toContainEqual(five);
    expect(["G8", "L8"].map(parseMove)).toContainEqual(block);
    const two = at(BLACK_TWO);
    expect(forcedMove(two.board, two.side)).toBeNull();
  });
});
