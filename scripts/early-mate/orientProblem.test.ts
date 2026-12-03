import { describe, expect, it } from "vitest";

import type { UnbakedProblem } from "../types/earlyMate.ts";

import { orientProblem } from "./orientProblem";

/** 寒星を、白 2 が右（I8）になる向きで打った問題。 */
const KANSEI_RIGHT: Omit<UnbakedProblem, "id"> = {
  moves: "H8 I8 J8 K8 G7 J7 I7 K6",
  jushu: "寒星",
  shape: "三",
  right: ["H9"],
  rightNatsu: ["H9"],
  rightMate: { H9: null },
  mistakes: [{ move: "L5", kind: "VCT", mate: 7, seq: "J9 K10 G9" }],
  losing: [{ move: "F6", mate: 15 }],
};

describe("orientProblem", () => {
  it("直打ちは白 2 を H9 に、黒 3 を珠形の標準の位置に揃える", () => {
    const oriented = orientProblem(KANSEI_RIGHT);
    expect(oriented.moves.split(" ").slice(0, 3)).toEqual(["H8", "H9", "H10"]);
  });

  it("間打ちは白 2 を I9 に揃える", () => {
    // 雲月: 白 2 が G7（左下）の向き
    const oriented = orientProblem({
      ...KANSEI_RIGHT,
      moves: "H8 G7 H7 I7",
      jushu: "雲月",
      right: [],
      rightNatsu: [],
      rightMate: {},
      mistakes: [],
      losing: [],
    });
    expect(oriented.moves.split(" ").slice(0, 3)).toEqual(["H8", "I9", "I8"]);
  });

  it("棋譜・正着・誤着とその手順・負ける止め手を、同じ変換で写す", () => {
    // 寒星は黒 3 が軸の上なので変換が 2 つ残る。写した棋譜が小さいほう（斜めの鏡映）を選ぶ
    const oriented = orientProblem(KANSEI_RIGHT);
    expect(oriented.moves).toBe("H8 H9 H10 H11 G7 G10 G9 F11");
    expect(oriented.right).toEqual(["I8"]);
    expect(oriented.rightNatsu).toEqual(["I8"]);
    expect(oriented.rightMate).toEqual({ I8: null });
    expect(oriented.mistakes).toEqual([
      { move: "E12", kind: "VCT", mate: 7, seq: "I10 J11 I7" },
    ]);
    expect(oriented.losing).toEqual([{ move: "F6", mate: 15 }]);
  });

  it("黒 3 が対称軸の上なら、写した棋譜が辞書順で小さいほうを選ぶ", () => {
    // 寒星 H8 H9 H10 の後、4 手目が左（G10）か右（I10）かで鏡映が決まる
    const left = orientProblem({ ...KANSEI_RIGHT, moves: "H8 H9 H10 G10" });
    const right = orientProblem({ ...KANSEI_RIGHT, moves: "H8 H9 H10 I10" });
    expect(left.moves).toBe(right.moves);
    expect(left.moves).toBe("H8 H9 H10 G10");
  });

  it("向きを揃えた問題は、もう一度揃えても変わらない", () => {
    const once = orientProblem(KANSEI_RIGHT);
    expect(orientProblem(once)).toEqual(once);
  });

  it("珠形の名前と 3 手目までが合わなければ誤りとして止める", () => {
    expect(() => orientProblem({ ...KANSEI_RIGHT, jushu: "花月" })).toThrow(
      "珠形",
    );
  });
});
