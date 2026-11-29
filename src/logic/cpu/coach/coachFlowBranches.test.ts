/**
 * 「詰みの流れ」の分岐のテスト
 */

import { describe, expect, test } from "vitest";

import type { Position } from "@/types/game";
import type { ForcedWinNode } from "@/types/review";

import { orderByResistance, resolveFlowLine } from "./coachFlowBranches";

function p(row: number, col: number): Position {
  return { row, col };
}

function leaf(row: number, col: number): ForcedWinNode {
  return { attackerMove: p(row, col), defenses: [] };
}

/**
 * 攻め (0,0) に受けが 2 つ。
 * - 受け (1,0) → 攻め (2,0) に受けが 2 つ: (3,0) → 攻め (4,0) ／ (3,1) → 攻め (4,1)
 * - 受け (1,1) → 攻め (2,1)。受け (3,2) → 攻め (4,2)
 */
const TREE: ForcedWinNode = {
  attackerMove: p(0, 0),
  defenses: [
    {
      defenderMove: p(1, 0),
      next: {
        attackerMove: p(2, 0),
        defenses: [
          { defenderMove: p(3, 0), next: leaf(4, 0) },
          { defenderMove: p(3, 1), next: leaf(4, 1) },
        ],
      },
    },
    {
      defenderMove: p(1, 1),
      next: {
        attackerMove: p(2, 1),
        defenses: [{ defenderMove: p(3, 2), next: leaf(4, 2) }],
      },
    },
  ],
};

describe("resolveFlowLine", () => {
  test("選択が無ければ本線（各局面の先頭の受け）をたどる", () => {
    const line = resolveFlowLine(TREE);
    expect(line.moves).toEqual([p(0, 0), p(1, 0), p(2, 0), p(3, 0), p(4, 0)]);
  });

  test("受けが複数ある局面を、手順の順に分岐として返す", () => {
    const { branchPoints } = resolveFlowLine(TREE);
    expect(branchPoints).toEqual([
      {
        key: "r",
        moveNumber: 2,
        options: [
          { id: "0", position: p(1, 0) },
          { id: "1", position: p(1, 1) },
        ],
        selectedId: "0",
      },
      {
        key: "r/0",
        moveNumber: 4,
        options: [
          { id: "0", position: p(3, 0) },
          { id: "1", position: p(3, 1) },
        ],
        selectedId: "0",
      },
    ]);
  });

  test("受けを選ぶと、その受けに沿った手順になる", () => {
    const line = resolveFlowLine(TREE, { "r/0": "1" });
    expect(line.moves).toEqual([p(0, 0), p(1, 0), p(2, 0), p(3, 1), p(4, 1)]);
    expect(line.branchPoints[1]?.selectedId).toBe("1");
  });

  test("手前の受けを変えると、先の選択は引き継がない（受けが 1 つの局面は分岐にしない）", () => {
    const line = resolveFlowLine(TREE, { r: "1", "r/0": "1" });
    expect(line.moves).toEqual([p(0, 0), p(1, 1), p(2, 1), p(3, 2), p(4, 2)]);
    expect(line.branchPoints.map((b) => b.key)).toEqual(["r"]);
  });

  test("範囲外の選択は先頭の受けとして扱う", () => {
    expect(resolveFlowLine(TREE, { r: "9" }).moves[1]).toEqual(p(1, 0));
    expect(resolveFlowLine(TREE, { r: "x" }).moves[1]).toEqual(p(1, 0));
  });

  test("受けの無い木（決め手 1 手）は攻め手だけ", () => {
    expect(resolveFlowLine(leaf(7, 7))).toEqual({
      moves: [p(7, 7)],
      branchPoints: [],
    });
  });
});

describe("orderByResistance", () => {
  // 攻め (0,0) に受けが 2 つ。受け (1,0) はすぐ決まり、受け (1,1) は 1 往復ぶん長く粘る。
  const SHORT_FIRST: ForcedWinNode = {
    attackerMove: p(0, 0),
    defenses: [
      { defenderMove: p(1, 0), next: leaf(2, 0) },
      {
        defenderMove: p(1, 1),
        next: {
          attackerMove: p(2, 1),
          defenses: [
            { defenderMove: p(3, 0), next: leaf(4, 0) },
            {
              defenderMove: p(3, 1),
              next: {
                attackerMove: p(4, 1),
                defenses: [{ defenderMove: p(5, 1), next: leaf(6, 1) }],
              },
            },
          ],
        },
      },
    ],
  };

  test("手数が長くなる受けを先頭にする（奥の局面も同じ）", () => {
    const ordered = orderByResistance(SHORT_FIRST);
    expect(ordered.defenses.map((d) => d.defenderMove)).toEqual([
      p(1, 1),
      p(1, 0),
    ]);
    expect(resolveFlowLine(ordered).moves).toEqual([
      p(0, 0),
      p(1, 1),
      p(2, 1),
      p(3, 1),
      p(4, 1),
      p(5, 1),
      p(6, 1),
    ]);
  });

  test("手数が同じ受けは元の順を保つ", () => {
    const ordered = orderByResistance(TREE);
    expect(ordered.defenses.map((d) => d.defenderMove)).toEqual([
      p(1, 0),
      p(1, 1),
    ]);
  });

  test("元の木は書き換えない", () => {
    orderByResistance(SHORT_FIRST);
    expect(SHORT_FIRST.defenses[0]!.defenderMove).toEqual(p(1, 0));
  });
});
