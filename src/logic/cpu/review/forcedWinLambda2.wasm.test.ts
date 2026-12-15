/**
 * 振り返りの必勝検出: 既存の追い詰め（VCT）で見つからない詰みを λ2 df-pn で拾う
 */
import { describe, expect, it } from "vitest";

import { createBoardFromRecord, formatMove } from "@/logic/gameRecordParser";

import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { detectForcedWin } from "./forcedWinDetection";
import { REVIEW_FORCED_WIN_LIMITS } from "./reviewConstants";

/**
 * ベンチ対局の 21 手目（白番）。既存の VCT（初手総当たりを含む）は詰みを見つけないが、
 * λ2 は白 F8 からの詰み（2 万ノード）を証明する（docs/plans/dfpn-lambda2-2026-12-14.md）。
 * 受けに hard の本体探索を当てて打ち切ると、白が五を作る（verify:lambda2）。
 */
const KIFU =
  "H8 G8 L8 G7 H7 I7 I5 H9 I10 G9 G10 H10 K7 J6 F9 J8 K9 J7 J5 E7 I11";

describe("detectForcedWin: λ2", () => {
  it("振り返りの既定では、VCT で見つからない詰みを λ2 で拾う", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board, nextColor } = createBoardFromRecord(KIFU);
    expect(nextColor).toBe("white");
    const r = detectForcedWin(board, "white", false, false, engine);
    expect(r.forcedWin).not.toBeNull();
    expect(formatMove(r.forcedWin!.firstMove)).toBe("F8");
    expect(r.forcedWinType).toBe("vct");
    expect(r.forcedWin!.sequence.length).toBeGreaterThan(1);
  });

  it("λ2 の上限が無い設定（指導対局など）では λ2 を使わない", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board } = createBoardFromRecord(KIFU);
    const { lambda2: _omit, ...limits } = REVIEW_FORCED_WIN_LIMITS;
    const r = detectForcedWin(board, "white", false, false, engine, limits);
    expect(r.forcedWin).toBeNull();
  });
});
