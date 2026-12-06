import { describe, expect, test } from "vitest";

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";
import { createEmptyBoard } from "@/logic/renjuRules/core";

import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { prolongLostReply } from "./prolongReply";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();

/** 問 67 の誤着 L7 の後、黒が手順（K8）から外れて H5 と打った局面 */
const Q67_H5 = "H8 I9 J7 J8 K7 I8 I6 L8 I7 L7 H5";

describe("prolongLostReply", () => {
  test("負けの局面でも、四で先手を取って止める受け（問 67 の H5 に K8）を選ぶ", () => {
    const { board } = createBoardFromRecord(Q67_H5);
    const move = prolongLostReply({
      board,
      defender: "white",
      threat: parseMove("H5"),
      fallback: parseMove("G4"),
      engine,
      budgetMs: 3_000,
    });
    expect(move).toEqual(parseMove("K8"));
  });

  test("予算が尽きていれば、元の手（fallback）を返す", () => {
    const { board } = createBoardFromRecord(Q67_H5);
    const move = prolongLostReply({
      board,
      defender: "white",
      threat: parseMove("H5"),
      fallback: parseMove("G4"),
      engine,
      budgetMs: 0,
    });
    expect(move).toEqual(parseMove("G4"));
  });

  test("攻め側に四があれば、その四を止める（元の手が四を止めない手でも）", () => {
    // 黒の四三（四: F8〜I8、E8 は白。三: K10〜K12）と、四を作れる白（A1〜A3）
    const board = createEmptyBoard();
    for (const move of ["F8", "G8", "H8", "I8", "K10", "K11", "K12"]) {
      const { row, col } = parseMove(move);
      board[row]![col] = "black";
    }
    for (const move of ["E8", "A1", "A2", "A3", "N1", "N2"]) {
      const { row, col } = parseMove(move);
      board[row]![col] = "white";
    }
    const move = prolongLostReply({
      board,
      defender: "white",
      threat: parseMove("I8"),
      fallback: parseMove("A4"),
      engine,
      budgetMs: 3_000,
    });
    expect(move).toEqual(parseMove("J8"));
  });
});
