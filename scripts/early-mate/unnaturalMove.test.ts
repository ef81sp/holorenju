import { describe, expect, it } from "vitest";

import { unnaturalMoves } from "./unnaturalMove";

describe("unnaturalMoves", () => {
  it("どの石からも 3 路以上離れた手を返す（銀月の 6 手目 F12）", () => {
    expect(unnaturalMoves("H8 I9 H7 G9 I8 F12 H6 H5 J9")).toEqual([6]);
  });

  it("石と接せず、連を作りも止めもしない手を返す（丘月の 6 手目 J5）", () => {
    expect(unnaturalMoves("H8 I8 G7 H6 H7 J5 I6 K6 I7")).toEqual([6]);
  });

  it("自分の石と 3 路離れた関係しかない手を返す（渓月の 4 手目 K9）", () => {
    expect(unnaturalMoves("H8 H9 I10 K9 G7 J9 I9")).toEqual([4]);
  });

  it("石と接する手は、連に関わらなくても返さない（寒星の 4 手目 K8）", () => {
    expect(unnaturalMoves("H8 I8 J8 K8 G7 J7 I7 K6")).toEqual([]);
  });

  it("線上 2 路以内に自分の石があれば返さない（飛び二）", () => {
    expect(unnaturalMoves("H8 I9 J9 K7")).toEqual([]);
  });

  it("相手の二の延長で 2 路以内なら返さない", () => {
    expect(unnaturalMoves("H8 H9 J8 L8")).toEqual([]);
  });

  it("線上 2 路以内の相手の石が 1 つだけなら、止めにならない", () => {
    expect(unnaturalMoves("A1 O15 H8 J10")).toEqual([4]);
  });

  it("相手の 2 石の並びに自分の石が入っていれば、二を止めたことにならない", () => {
    // 4 手目 L8: 黒 H8・J8 の間に白 I8 がある
    expect(unnaturalMoves("H8 I8 J8 L8")).toEqual([4]);
  });

  it("1〜3 手目（珠形）は調べない", () => {
    expect(unnaturalMoves("H8 L12 C3")).toEqual([]);
  });
});
