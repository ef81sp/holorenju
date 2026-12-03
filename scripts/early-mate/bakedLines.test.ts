import { describe, expect, it } from "vitest";

import type { UnbakedProblem } from "../types/earlyMate.ts";

import { attachLines, lineKey, toStoredLine } from "./bakedLines";

const PROBLEM: UnbakedProblem = {
  id: 1,
  moves: "H8 I9 I8 J9 G10 H11 H10 K8 I10",
  jushu: "雲月",
  shape: "三",
  right: ["G9"],
  rightNatsu: [],
  rightMate: { G9: null },
  mistakes: [{ move: "J10", kind: "VCT", mate: 9, seq: "F10 E10 G9" }],
  losing: [],
};
const HISTORY = `${PROBLEM.moves} J10`;
const LINE = "F10 E10 G9 E11 E7 D6 F8 I11 G8";

/** 棋譜の全座標を、天元を中心に 90 度回す。 */
const rotated = (moves: string): string =>
  moves
    .split(" ")
    .map((move) => {
      const col = move.charCodeAt(0) - 65;
      const row = 15 - Number(move.slice(1));
      return `${String.fromCharCode(65 + (14 - row))}${15 - col}`;
    })
    .join(" ");

describe("焼き込んだ手順", () => {
  it("保存した手順を、問題の向きに戻して誤着に付ける", () => {
    const lines = { [lineKey(HISTORY)]: toStoredLine(HISTORY, LINE) };
    const [baked] = attachLines([PROBLEM], lines);
    expect(baked?.mistakes[0]?.line).toBe(LINE);
  });

  it("盤を回した問題には、回した手順を付ける（保存は向きに依らない）", () => {
    const lines = { [lineKey(HISTORY)]: toStoredLine(HISTORY, LINE) };
    const turned: UnbakedProblem = {
      ...PROBLEM,
      moves: rotated(PROBLEM.moves),
      mistakes: [{ ...PROBLEM.mistakes[0]!, move: rotated("J10") }],
    };
    expect(lineKey(`${turned.moves} ${rotated("J10")}`)).toBe(lineKey(HISTORY));
    const [baked] = attachLines([turned], lines);
    expect(baked?.mistakes[0]?.line).toBe(rotated(LINE));
  });

  it("手順の無い誤着があれば誤りとして止める", () => {
    expect(() => attachLines([PROBLEM], {})).toThrow("gen:early-mate-lines");
  });
});
