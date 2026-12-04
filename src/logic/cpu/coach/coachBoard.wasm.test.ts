/**
 * 指導対局の評価で使う盤の補助のテスト。
 */

import { describe, expect, test } from "vitest";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import {
  isForbiddenForBlack,
  preloadForbiddenWasm,
} from "../wasm/forbiddenAdapter";
import { fivePoints, fourBlock, fourMoves, withStone } from "./coachBoard";

await preloadForbiddenWasm();

const p = parseMove;

describe("withStone", () => {
  test("石を置いて実行し、例外でも元に戻す", () => {
    const { board } = createBoardFromRecord("H8");
    const at = p("I8");
    expect(withStone(board, at, "white", () => board[at.row]![at.col])).toBe(
      "white",
    );
    expect(board[at.row]![at.col]).toBeNull();
    expect(() =>
      withStone(board, at, "white", () => {
        throw new Error("x");
      }),
    ).toThrow("x");
    expect(board[at.row]![at.col]).toBeNull();
  });
});

describe("fivePoints / fourBlock", () => {
  test("四が無ければ none", () => {
    const { board } = createBoardFromRecord("H8 A1 I8 A15 J8 O1");
    expect(fivePoints(board, "black")).toEqual([]);
    expect(fourBlock(board, "black")).toEqual({ kind: "none" });
  });

  test("片側が止まった四は、止める点が 1 つ", () => {
    // 黒 H8 I8 J8 K8、白が G8 を止めている。五の点は L8 だけ。
    const { board } = createBoardFromRecord("H8 G8 I8 A15 J8 O1 K8");
    expect(fourBlock(board, "black")).toEqual({
      kind: "block",
      block: p("L8"),
    });
  });

  test("達四は止められない", () => {
    const { board } = createBoardFromRecord("H8 A1 I8 A15 J8 O1 K8");
    expect(fivePoints(board, "black")).toHaveLength(2);
    expect(fourBlock(board, "black")).toEqual({ kind: "unstoppable" });
  });

  test("白の四を止める点が黒の禁手なら、止められない", () => {
    // 白 H9 I9 J9 K9、左は黒 G9。五の点は L9 だけ。黒が L9 に打つと、
    // L6・L7・L8 と L10・L11 がつながって縦の長連（6 つ）になる。
    const { board } = createBoardFromRecord(
      "G9 H9 L6 I9 L7 J9 L8 K9 L10 A1 L11 A15",
    );
    expect(fivePoints(board, "white")).toEqual([p("L9")]);
    expect(fourBlock(board, "white")).toEqual({ kind: "unstoppable" });
  });
});

describe("fourMoves", () => {
  test("四になる手を、相手の止める点と組で挙げる", () => {
    // 黒 H8 I8 J8、左は白 G8。四になるのは K8（止めは L8）と L8（止めは K8）
    const { board } = createBoardFromRecord("H8 G8 I8 A15 J8 O1");
    expect(fourMoves(board, "black")).toEqual([
      { point: p("K8"), four: { kind: "block", block: p("L8") } },
      { point: p("L8"), four: { kind: "block", block: p("K8") } },
    ]);
  });

  test("達四になる手は unstoppable", () => {
    const { board } = createBoardFromRecord("H8 A1 I8 A15 J8 O1");
    expect(
      fourMoves(board, "black")
        .filter(({ four }) => four.kind === "unstoppable")
        .map(({ point }) => point),
    ).toEqual(expect.arrayContaining([p("G8"), p("K8")]));
  });

  test("黒の禁手の点は挙げない", () => {
    // K8 は横（H8 I8 J8、左は白 G8）と縦（K9 K10 K11、上は白 K12）の四四
    const { board } = createBoardFromRecord(
      "H8 G8 I8 K12 J8 A1 K9 A15 K10 O1 K11",
    );
    expect(isForbiddenForBlack(board, p("K8").row, p("K8").col)).toBe(true);
    const points = fourMoves(board, "black").map(({ point }) => point);
    expect(points).not.toContainEqual(p("K8"));
    expect(points).toContainEqual(p("L8"));
  });
});
