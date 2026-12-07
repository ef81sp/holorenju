/**
 * CPU盤面ユーティリティ関数のテスト
 */

import { describe, expect, it } from "vitest";

import { createEmptyBoard } from "@/logic/renjuRules";

import { placeStonesOnBoard } from "../testUtils";
import {
  applyMove,
  applyMoveInPlace,
  countStones,
  fallbackPosition,
  getOppositeColor,
  selectRandom,
  undoMove,
} from "./boardUtils";

describe("getOppositeColor", () => {
  it("黒の反対は白", () => {
    expect(getOppositeColor("black")).toBe("white");
  });

  it("白の反対は黒", () => {
    expect(getOppositeColor("white")).toBe("black");
  });
});

describe("countStones", () => {
  it("空の盤面は0", () => {
    const board = createEmptyBoard();
    expect(countStones(board)).toBe(0);
  });

  it("石を1つ配置すると1", () => {
    const board = createEmptyBoard();
    placeStonesOnBoard(board, [{ row: 7, col: 7, color: "black" }]);
    expect(countStones(board)).toBe(1);
  });

  it("石を複数配置すると正しい数", () => {
    const board = createEmptyBoard();
    placeStonesOnBoard(board, [
      { row: 7, col: 7, color: "black" },
      { row: 7, col: 8, color: "white" },
      { row: 6, col: 7, color: "black" },
      { row: 6, col: 8, color: "white" },
      { row: 5, col: 7, color: "black" },
    ]);
    expect(countStones(board)).toBe(5);
  });
});

describe("applyMove", () => {
  it("元の盤面を変更しない", () => {
    const board = createEmptyBoard();
    const newBoard = applyMove(board, { row: 7, col: 7 }, "black");

    expect(board[7]?.[7]).toBeNull();
    expect(newBoard[7]?.[7]).toBe("black");
  });

  it("指定位置に石を配置した新しい盤面を返す", () => {
    const board = createEmptyBoard();
    placeStonesOnBoard(board, [{ row: 7, col: 7, color: "black" }]);

    const newBoard = applyMove(board, { row: 7, col: 8 }, "white");

    expect(newBoard[7]?.[7]).toBe("black");
    expect(newBoard[7]?.[8]).toBe("white");
  });
});

describe("selectRandom", () => {
  it("空配列はundefinedを返す", () => {
    expect(selectRandom([])).toBeUndefined();
  });

  it("1要素の配列はその要素を返す", () => {
    expect(selectRandom([42])).toBe(42);
  });

  it("固定ランダム関数で予測可能な結果", () => {
    const array = [1, 2, 3, 4, 5];
    // 常に0を返すランダム関数 → 最初の要素
    expect(selectRandom(array, () => 0)).toBe(1);
    // 常に0.99を返すランダム関数 → 最後の要素
    expect(selectRandom(array, () => 0.99)).toBe(5);
    // 常に0.5を返すランダム関数 → 中央の要素
    expect(selectRandom(array, () => 0.5)).toBe(3);
  });
});

describe("applyMoveInPlace", () => {
  it("盤面を直接変更する", () => {
    const board = createEmptyBoard();
    applyMoveInPlace(board, { row: 7, col: 7 }, "black");

    expect(board[7]?.[7]).toBe("black");
  });

  it("既存の石を上書きできる", () => {
    const board = createEmptyBoard();
    placeStonesOnBoard(board, [{ row: 7, col: 7, color: "black" }]);

    applyMoveInPlace(board, { row: 7, col: 7 }, "white");

    expect(board[7]?.[7]).toBe("white");
  });
});

describe("undoMove", () => {
  it("石を除去する", () => {
    const board = createEmptyBoard();
    placeStonesOnBoard(board, [{ row: 7, col: 7, color: "black" }]);

    undoMove(board, { row: 7, col: 7 });

    expect(board[7]?.[7]).toBeNull();
  });

  it("applyMoveInPlaceと組み合わせて元の状態に戻せる", () => {
    const board = createEmptyBoard();
    placeStonesOnBoard(board, [{ row: 7, col: 7, color: "black" }]);

    // 石を追加
    applyMoveInPlace(board, { row: 7, col: 8 }, "white");
    expect(board[7]?.[8]).toBe("white");
    expect(countStones(board)).toBe(2);

    // 石を戻す
    undoMove(board, { row: 7, col: 8 });
    expect(board[7]?.[8]).toBeNull();
    expect(countStones(board)).toBe(1);
    expect(board[7]?.[7]).toBe("black"); // 元の石は残っている
  });
});

describe("fallbackPosition", () => {
  it("空の盤では天元", () => {
    expect(fallbackPosition(createEmptyBoard())).toEqual({ row: 7, col: 7 });
  });

  it("天元が埋まっていれば、天元にいちばん近い空点", () => {
    const board = createEmptyBoard();
    board[7]![7] = "black";
    const position = fallbackPosition(board);
    expect(position).not.toBeNull();
    expect(board[position!.row]![position!.col]).toBeNull();
    expect(
      Math.max(Math.abs(position!.row - 7), Math.abs(position!.col - 7)),
    ).toBe(1);
  });

  it("空点が無ければ null", () => {
    const board = createEmptyBoard().map((row) =>
      row.map(() => "white" as const),
    );
    expect(fallbackPosition(board)).toBeNull();
  });
});
