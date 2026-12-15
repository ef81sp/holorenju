/**
 * λ2 df-pn（ミセ手を挟む追い詰め。zig/src/dfpn.zig）の WASM 往復テスト
 */

import { describe, expect, it } from "vitest";

import { createBoardFromRecord, formatMove } from "@/logic/gameRecordParser";

import { loadWasmModule } from "./loader";
import { WasmSearchEngine } from "./searchEngine";

/** zig/src/dfpn.zig の BLOCKING_THREE_KIFU。黒 H6 は詰み（Rapfi: 黒の 21 手） */
const BLOCKING_THREE_KIFU =
  "H8 I9 H7 G8 G9 F10 E7 F8 F7 G7 E9 F9 E8 E6 D9 G6 D8 F6";

describe("solveLambda2", () => {
  it("H6 の手順の途中（白 B7 の後）は黒の詰みで、初手と手順を返す", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board, nextColor } = createBoardFromRecord(
      `${BLOCKING_THREE_KIFU} H6 H9 E10 E11 C8 G5 G4 B7`,
    );
    expect(nextColor).toBe("black");
    const r = engine.solveLambda2(board, "black", {
      maxNodes: 2_000_000,
      timeLimitMs: 0,
      maxAttacks: 12,
    });
    expect(r.status).toBe("proven");
    expect(r.sequence.length).toBeGreaterThan(0);
    expect(r.firstMove).not.toBeNull();
    expect(formatMove(r.sequence[0]!)).toBe(formatMove(r.firstMove!));
    expect(r.nodes).toBeGreaterThan(0);
  });

  it("脅威の無い局面は反証する", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board } = createBoardFromRecord("H8 I9");
    const r = engine.solveLambda2(board, "black", {
      maxNodes: 200_000,
      timeLimitMs: 0,
      maxAttacks: 12,
    });
    expect(r.status).toBe("disproven");
    expect(r.firstMove).toBeNull();
    expect(r.sequence).toEqual([]);
  });

  it("予算切れは unknown", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board } = createBoardFromRecord(`${BLOCKING_THREE_KIFU} H6`);
    const r = engine.solveLambda2(board, "black", {
      maxNodes: 10_000,
      timeLimitMs: 0,
      maxAttacks: 12,
    });
    expect(r.status).toBe("unknown");
  });
});
