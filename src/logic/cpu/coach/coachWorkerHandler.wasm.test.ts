/**
 * worker の入口のテスト（要求 → `coachEval` の呼び出しの受け渡し）
 */

import { describe, expect, test } from "vitest";

import { formatMove } from "@/logic/gameRecordParser";

import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { handleCoachRequest } from "./coachWorkerHandler";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();
const getEngine = (): Promise<WasmSearchEngine> => Promise.resolve(engine);

// 黒の活三（H8 I8 J8）を白が止めず、黒が K8 に達四を打った後（白番）。
const AFTER_OPEN_FOUR = "H8 A1 I8 A15 J8 O1 K8";

describe("handleCoachRequest: 先読み", () => {
  test("checkReply があれば、棋譜の最後の手が相手の詰みの初手かを調べる", async () => {
    const response = await handleCoachRequest(
      {
        coachMode: "precompute",
        requestId: 7,
        moveHistory: AFTER_OPEN_FOUR,
        checkReply: true,
      },
      getEngine,
    );
    expect(response).toMatchObject({ mode: "coachPrecompute", requestId: 7 });
    if (response.mode !== "coachPrecompute") {
      throw new Error("unexpected response");
    }
    expect(response.result?.opponentLine?.type).toBe("vcf");
    expect(formatMove(response.result!.opponentLine!.sequence[0]!)).toBe("K8");
  });

  test("checkReply が無ければ調べない", async () => {
    const response = await handleCoachRequest(
      { coachMode: "precompute", requestId: 8, moveHistory: AFTER_OPEN_FOUR },
      getEngine,
    );
    if (response.mode !== "coachPrecompute") {
      throw new Error("unexpected response");
    }
    expect(response.result?.opponentLine).toBeUndefined();
  });
});

describe("handleCoachRequest: 評価", () => {
  test("skipDefense があれば、受けの検査をせずに返す", async () => {
    // 黒の活三を白が止めず、離れた点（O1）に打った。止める受けがある。
    const request = {
      coachMode: "eval" as const,
      requestId: 9,
      moveHistory: "H8 A1 I8 A15 J8 O1",
      moveIndex: 5,
    };
    const checked = await handleCoachRequest(request, getEngine);
    const skipped = await handleCoachRequest(
      { ...request, skipDefense: true },
      getEngine,
    );
    if (checked.mode !== "coachEval" || skipped.mode !== "coachEval") {
      throw new Error("unexpected response");
    }
    expect(checked.result?.safeDefense).not.toBeNull();
    expect(skipped.result?.opponentWin).not.toBeNull();
    expect(skipped.result?.safeDefense).toBeNull();
  });
});
