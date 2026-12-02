/**
 * 受けを、いちばん長く粘れる手に差し替える処理
 */
import { describe, expect, test } from "vitest";

import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import { withStone } from "../coach/coachBoard";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { findWin, findWinFrom, findWinRaw } from "./findWin";
import { prolongDefense, replyCandidates } from "./prolongDefense";

const engine = new WasmSearchEngine(await loadWasmModule());
const fmt = (line: { row: number; col: number }[] | null): string[] =>
  (line ?? []).map(formatMove);

describe("replyCandidates", () => {
  test("活三には、止める点（両隣）を挙げる", () => {
    // 黒: H8 I8。黒 J8 で活三。白の受け
    const { board } = createBoardFromRecord("H8 A1 I8 C1");
    const move = parseMove("J8");
    const candidates = withStone(board, move, "black", () =>
      fmt(replyCandidates(board, "black", move)),
    );
    expect([...candidates].sort()).toEqual(["G8", "K8"]);
  });

  test("三でもミセ手でもない手には、候補が無い", () => {
    const { board } = createBoardFromRecord("H8 A1 C3 C1");
    const move = parseMove("L12");
    expect(
      withStone(board, move, "black", () =>
        replyCandidates(board, "black", move),
      ),
    ).toEqual([]);
  });
});

describe("prolongDefense", () => {
  // 実際の出題局面（問 102、白番）。F9 はミセ手と活三を同時に作る。
  // 探索が返す受け I9（四三の点）だと、次の G6 で終わる
  const HISTORY = "H8 H9 J7 G8 I10 G10 I7 G9 G11";

  test("ミセ手と活三が同時にあるとき、受けは活三を止める（長く粘れる）", () => {
    const { board } = createBoardFromRecord(HISTORY);
    const raw = findWinRaw(board, "white", engine);
    expect(fmt(raw)).toEqual(["F9", "I9", "G6"]);

    const line = findWin(board, "white", engine);
    expect(fmt(line).slice(0, 2)).toEqual(["F9", "E9"]);
    expect(line?.length).toBeGreaterThan(raw?.length ?? 0);
  });

  test("初手を指定した探索でも、受けは長く粘れる手になる", () => {
    const { board } = createBoardFromRecord(HISTORY);
    const line = findWinFrom(board, "white", parseMove("F9"), engine);
    expect(fmt(line).slice(0, 2)).toEqual(["F9", "E9"]);
  });

  test("勝ち手順が見つからない受けは選ばない。期限を過ぎたら差し替えない", () => {
    const { board } = createBoardFromRecord(HISTORY);
    const raw = findWinRaw(board, "white", engine) ?? [];
    const context = { board, attacker: "white" as const };
    expect(
      prolongDefense(
        { ...context, findWin: () => null, deadline: Infinity },
        raw,
      ),
    ).toEqual(raw);
    expect(
      prolongDefense(
        {
          ...context,
          findWin: (position) => findWinRaw(position, "white", engine),
          deadline: 0,
        },
        raw,
      ),
    ).toEqual(raw);
  });

  test("盤を元に戻す", () => {
    const { board } = createBoardFromRecord(HISTORY);
    const before = JSON.stringify(board);
    findWin(board, "white", engine);
    expect(JSON.stringify(board)).toBe(before);
  });
});
