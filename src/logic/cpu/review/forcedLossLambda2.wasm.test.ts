/**
 * 振り返りの被詰み判定（VCT だけの段）: strict VCT で見つからない相手の詰みを λ2 で拾う
 */
import { describe, expect, it } from "vitest";

import { countStones } from "@/logic/cpu/core/boardUtils";
import { createBoardFromRecord, formatMove } from "@/logic/gameRecordParser";

import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { checkForcedLossVCTOnly } from "./forcedLossCheck";
import { REVIEW_FORCED_WIN_LIMITS } from "./reviewConstants";

/** 黒の I11 の後、白に F8 からの λ2 の詰みがある（forcedWinLambda2.wasm.test.ts と同じ局面） */
const KIFU =
  "H8 G8 L8 G7 H7 I7 I5 H9 I10 G9 G10 H10 K7 J6 F9 J8 K9 J7 J5 E7 I11";

describe("checkForcedLossVCTOnly: λ2", () => {
  it("λ2 の上限を渡すと、VCT で見つからない被詰みを拾う", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board } = createBoardFromRecord(KIFU);
    const loss = checkForcedLossVCTOnly(
      board,
      "black",
      "white",
      countStones(board),
      engine,
      { lambda2: REVIEW_FORCED_WIN_LIMITS.lambda2 },
    );
    expect(loss?.type).toBe("vct");
    expect(formatMove(loss!.sequence[0]!)).toBe("F8");
    expect(loss!.tree).toBeUndefined();
  });

  it("λ2 の上限が無ければ従来どおり VCT だけで判定する", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board } = createBoardFromRecord(KIFU);
    const loss = checkForcedLossVCTOnly(
      board,
      "black",
      "white",
      countStones(board),
      engine,
    );
    expect(loss).toBeUndefined();
  });
});
