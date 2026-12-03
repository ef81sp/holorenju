/**
 * 誤着の後の局面（第 2 段の最初の局面）の勝ち手順を焼き込む（決定事項 19）
 *
 * 画面の探索はノード数・時間の上限で打ち切るので、上限の内側で手順に当たるかは
 * 候補を調べる順序次第になる。最初の局面だけは、ここで上限を大きく取って探し、
 * 検査（verifyLine）を通した手順を scripts/data/early-mate-lines.json に保存する。
 * 探索の上限はノード数だけにする（時間では打ち切らない）。ただし検査の内側の
 * 反撃の四の確かめ（指導対局と共用）は固定の時間上限で探すので、作り直すと結果が
 * 変わりうる（打ち切りは「崩れる」側に倒れるので、誤った手順は入らない）。そのため
 * 既に保存してある局面は探し直さない（--all で全部探し直す）。保存に無い局面だけを
 * 探して足す。
 *
 * 使い方: pnpm gen:early-mate-lines（その後 pnpm gen:early-mate）
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  EARLY_MATE_LIMITS,
  type EarlyMateLimits,
} from "@/logic/cpu/earlyMate/earlyMateLimits";
import { findWin } from "@/logic/cpu/earlyMate/findWin";
import { verifyLine } from "@/logic/cpu/earlyMate/verifyLine";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import { formatMove, createBoardFromRecord } from "@/logic/gameRecordParser";

import type { EarlyMateCandidate } from "../types/earlyMate.ts";

import { type BakedLines, lineKey, toStoredLine } from "./bakedLines.ts";
import { LINES_PATH, selectProblems } from "./selectProblems.ts";

/** ノード数の上限（本番の 100 倍）。時間では打ち切らない。 */
const NODES = 50_000_000;
const NO_TIME = Number.POSITIVE_INFINITY;

export const BAKE_LIMITS: EarlyMateLimits = {
  ...EARLY_MATE_LIMITS,
  vcf: { ...EARLY_MATE_LIMITS.vcf, timeLimit: NO_TIME, maxNodes: NODES },
  vct: { ...EARLY_MATE_LIMITS.vct, timeLimit: NO_TIME, maxNodes: NODES },
  vcfFrom: {
    ...EARLY_MATE_LIMITS.vcfFrom,
    timeLimit: NO_TIME,
    maxNodes: NODES,
  },
  vctFrom: {
    ...EARLY_MATE_LIMITS.vctFrom,
    timeLimit: NO_TIME,
    maxNodes: NODES,
  },
  miseVcf: {
    vcfOptions: {
      ...EARLY_MATE_LIMITS.miseVcf.vcfOptions,
      timeLimit: NO_TIME,
      maxNodes: NODES,
    },
    timeLimit: NO_TIME,
  },
  verifyMs: NO_TIME,
  prolongMs: NO_TIME,
};

async function main(): Promise<void> {
  const candidatesPath = fileURLToPath(
    new URL("../data/early-mate-candidates.json", import.meta.url),
  );
  const candidates = JSON.parse(
    readFileSync(candidatesPath, "utf8"),
  ) as EarlyMateCandidate[];
  const redo = process.argv.includes("--all");
  const saved: BakedLines =
    !redo && existsSync(LINES_PATH)
      ? (JSON.parse(readFileSync(LINES_PATH, "utf8")) as BakedLines)
      : {};

  const engine = new WasmSearchEngine(await loadWasmModule());
  await preloadThreatWasm();
  await preloadForbiddenWasm();

  const lines: BakedLines = {};
  const failures: string[] = [];
  for (const problem of selectProblems(candidates)) {
    for (const mistake of problem.mistakes) {
      const history = `${problem.moves} ${mistake.move}`;
      const key = lineKey(history);
      const known = saved[key];
      if (known !== undefined) {
        lines[key] = known;
        continue;
      }
      const { board, nextColor } = createBoardFromRecord(history);
      const attacker = nextColor as "black" | "white";
      const start = performance.now();
      const line = findWin(board, attacker, engine, BAKE_LIMITS);
      const ms = Math.round(performance.now() - start);
      if (!line || !verifyLine(board, attacker, line, engine, NO_TIME)) {
        failures.push(`問 ${problem.id} ${history}`);
        console.log(
          `問 ${problem.id} 誤着 ${mistake.move}: 手順なし（${ms}ms）`,
        );
        continue;
      }
      const text = line.map(formatMove).join(" ");
      lines[key] = toStoredLine(history, text);
      console.log(`問 ${problem.id} 誤着 ${mistake.move}: ${text}（${ms}ms）`);
    }
  }
  writeFileSync(LINES_PATH, `${JSON.stringify(lines)}\n`);
  if (failures.length > 0) {
    console.error(`手順を焼き込めなかった局面: ${failures.join(" / ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
