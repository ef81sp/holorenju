/**
 * getProspectSummary（空点プロスペクト内訳サマリ）の WASM 往復テスト
 *
 * 指導対局モード=coach の betterMove 解説の入力。docs/coach-mode/04 §3.1。
 * フラット配列レイアウト（1件=5×i32 LE）とカテゴリ正準名の読み出しを検証する。
 * カテゴリ判定自体は prospect.zig の Zig 単体テストが担保する。
 */

import { describe, expect, it } from "vitest";

import type { BoardState } from "@/types/game";

import { loadWasmModule } from "./loader";
import { WasmSearchEngine } from "./searchEngine";

function emptyBoard(): BoardState {
  const board: BoardState = [];
  for (let r = 0; r < 15; r++) {
    board.push(Array<null>(15).fill(null));
  }
  return board;
}

/**
 * 黒の四三点フィクスチャ（prospect.zig の setupFourThreeFixture と同一局面）。
 * (7,7) が黒の四三点（横=b4, 縦=f3）になる。
 */
function buildFourThreeBoard(): BoardState {
  const board = emptyBoard();
  board[7]![3] = "white";
  board[7]![4] = "black";
  board[7]![5] = "black";
  board[7]![6] = "black";
  board[5]![7] = "black";
  board[6]![7] = "black";
  return board;
}

describe("WasmSearchEngine.getProspectSummary", () => {
  it("四三点(7,7)を FOUR_THREE として返し |score| 降順で並ぶ", async () => {
    const wasm = await loadWasmModule();
    const engine = new WasmSearchEngine(wasm);
    const board = buildFourThreeBoard();

    const points = engine.getProspectSummary(board, "black", "opponent", 8);
    expect(points.length).toBeGreaterThan(0);

    const at77 = points.find(
      (p) => p.position.row === 7 && p.position.col === 7,
    );
    expect(at77).toBeDefined();
    expect(at77!.selfCategory).toBe("FOUR_THREE");
    // カテゴリ名は非空の正準名文字列（Zig の getProspectCategoryName 由来）。
    expect(at77!.opponentCategory.length).toBeGreaterThan(0);

    // |score| 降順。
    for (let i = 1; i < points.length; i++) {
      expect(Math.abs(points[i - 1]!.score)).toBeGreaterThanOrEqual(
        Math.abs(points[i]!.score),
      );
    }
  });

  it("maxPoints で件数が上限クランプされる", async () => {
    const wasm = await loadWasmModule();
    const engine = new WasmSearchEngine(wasm);
    const board = buildFourThreeBoard();

    const points = engine.getProspectSummary(board, "black", "opponent", 3);
    expect(points.length).toBeLessThanOrEqual(3);
  });

  it("空盤は全空点が WEAK（none 除外に巻き込まれない）", async () => {
    const wasm = await loadWasmModule();
    const engine = new WasmSearchEngine(wasm);

    const points = engine.getProspectSummary(
      emptyBoard(),
      "black",
      "opponent",
      8,
    );
    // 空盤の空点は none ではなく weak（f1×4）なので除外されず、上限まで返る。
    expect(points).toHaveLength(8);
    expect(points.every((p) => p.selfCategory === "WEAK")).toBe(true);
  });
});
