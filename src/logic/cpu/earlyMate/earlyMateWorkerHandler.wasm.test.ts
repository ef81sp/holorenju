import { describe, expect, test, vi } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import problemsJson from "@/assets/early-mate-problems.json";
import { parseMove } from "@/logic/gameRecordParser";

import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { handleEarlyMateRequest } from "./earlyMateWorkerHandler";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();
const getEngine = (): Promise<WasmSearchEngine> => Promise.resolve(engine);

const [problem] = problemsJson as EarlyMateProblem[];
const history = `${problem?.moves} ${problem?.mistakes[0]?.move}`;

describe("handleEarlyMateRequest", () => {
  test("warmup はエンジンを読み込んで応える", async () => {
    const load = vi.fn(getEngine);
    expect(await handleEarlyMateRequest({ earlyMate: "warmup" }, load)).toEqual(
      { mode: "earlyMateWarmup" },
    );
    expect(load).toHaveBeenCalledOnce();
  });

  test("findWinFrom は、その手から始まる勝ち手順を要求の番号つきで返す。無ければ null", async () => {
    // 焼き込んだ手順の初手
    const first = parseMove(problem?.mistakes[0]?.line.split(" ")[0] ?? "A1");
    const from = await handleEarlyMateRequest(
      { earlyMate: "findWinFrom", requestId: 2, history, move: first },
      getEngine,
    );
    expect(from).toMatchObject({ mode: "earlyMateLine", requestId: 2 });
    if (from.mode === "earlyMateLine") {
      expect(from.line?.[0]).toEqual(first);
    }

    expect(
      await handleEarlyMateRequest(
        {
          earlyMate: "findWinFrom",
          requestId: 3,
          history,
          move: parseMove("A1"),
        },
        getEngine,
      ),
    ).toEqual({ mode: "earlyMateLine", requestId: 3, line: null });
  });

  test("探索が失敗したら、手順なし（null）で応える", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue();
    const failing = (): Promise<WasmSearchEngine> =>
      Promise.reject(new Error("読み込み失敗"));
    expect(
      await handleEarlyMateRequest(
        {
          earlyMate: "findWinFrom",
          requestId: 9,
          history,
          move: parseMove("A1"),
        },
        failing,
      ),
    ).toEqual({ mode: "earlyMateLine", requestId: 9, line: null });
    expect(
      await handleEarlyMateRequest({ earlyMate: "warmup" }, failing),
    ).toEqual({ mode: "earlyMateWarmup" });
    error.mockRestore();
  });
});
