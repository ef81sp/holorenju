/**
 * 活三の受け点（`openThrees`）の TS⇄Zig パリティテスト
 *
 * 活三の受け点の列挙（`getOpenThreeDefensePositions`）は TS と Zig に二重実装されている。
 * 黒の三の片側が長連でしか伸びない形（J2）で、夏止めの判定を両実装で揃えたので、
 * `detectOpponentThreats` の `openThrees` が両実装で一致することを 1 ライン全列挙で確かめる。
 *
 * 方式: 盤面の 1 行（row 7、長さ 9）に空/黒/白の全パターン 3^9 を敷き、
 * そのラインに自色の 3 連を含む色について、TS 版と wasm 版の `openThrees` を突き合わせる。
 * 他の行は空なので横方向だけが効き、1 ラインの比較として閉じる。
 */

import { describe, expect, it } from "vitest";

import type { BoardState } from "@/types/game";

import { createEmptyBoard } from "@/logic/renjuRules";

import { detectOpponentThreats as detectOpponentThreatsWasm } from "../wasm/threatAdapter";
import { preloadThreatWasm } from "../wasm/threatLoader";
import { detectOpponentThreats } from "./threatDetection";

await preloadThreatWasm();

const LINE_ROW = 7;
const LINE_LEN = 9;
/** 盤端（左端・右端）と中央の 3 窓 */
const LINE_STARTS = [0, 3, 6] as const;

type PlayerColor = "black" | "white";

const CELL_VALUES: (PlayerColor | null)[] = [null, "black", "white"];

function buildBoard(
  cells: (PlayerColor | null)[],
  lineStart: number,
): BoardState {
  const board = createEmptyBoard();
  const boardRow = board[LINE_ROW];
  for (let i = 0; i < LINE_LEN; i++) {
    if (boardRow) {
      boardRow[lineStart + i] = cells[i] ?? null;
    }
  }
  return board;
}

function hasRunOfThree(
  cells: (PlayerColor | null)[],
  color: PlayerColor,
): boolean {
  let run = 0;
  for (const cell of cells) {
    run = cell === color ? run + 1 : 0;
    if (run >= 3) {
      return true;
    }
  }
  return false;
}

const CELL_CHARS = { black: "X", white: "O" } as const;

function lineString(cells: (PlayerColor | null)[]): string {
  return cells.map((c) => (c === null ? "." : CELL_CHARS[c])).join("");
}

function key(points: { row: number; col: number }[]): string[] {
  return points.map((p) => `${p.row},${p.col}`).sort();
}

describe("活三の受け点の TS⇄Zig パリティ（1ライン全列挙）", () => {
  it("detectOpponentThreats の openThrees が全パターンで一致する", () => {
    const total = 3 ** LINE_LEN;
    const cells: (PlayerColor | null)[] = new Array<PlayerColor | null>(
      LINE_LEN,
    ).fill(null);

    const mismatches: string[] = [];
    let comparisons = 0;
    /** 片側が黒の長連でしか伸びず、夏止めが 1 点だけ加わる形を比較した回数 */
    let overlineNatsuCases = 0;

    for (let code = 0; code < total; code++) {
      let rest = code;
      for (let i = 0; i < LINE_LEN; i++) {
        cells[i] = CELL_VALUES[rest % 3] ?? null;
        rest = Math.floor(rest / 3);
      }

      for (const color of ["black", "white"] as const) {
        if (!hasRunOfThree(cells, color)) {
          continue;
        }
        for (const lineStart of LINE_STARTS) {
          const board = buildBoard(cells, lineStart);
          comparisons++;
          const ts = key(detectOpponentThreats(board, color).openThrees);
          const wasm = key(detectOpponentThreatsWasm(board, color).openThrees);
          if (ts.join(" ") !== wasm.join(" ")) {
            mismatches.push(
              `${lineString(cells)}@${lineStart} ${color}: ts=[${ts.join(" ")}] wasm=[${wasm.join(" ")}]`,
            );
          }
          // 例: ..XXX..X（黒）。この形を実際に比較していることを確かめる
          if (
            color === "black" &&
            lineStart === 3 &&
            lineString(cells) === "..XXX..X."
          ) {
            overlineNatsuCases++;
            expect(ts).toContain(`${LINE_ROW},${lineStart}`);
          }
        }
      }
    }

    expect(comparisons).toBeGreaterThan(0);
    expect(overlineNatsuCases).toBeGreaterThan(0);
    expect(mismatches.slice(0, 10)).toEqual([]);
  }, 300_000);
});
