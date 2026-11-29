#!/usr/bin/env node
/**
 * 指導対局の評価（詰み探索だけ。docs/coach-mode/08 §3）の所要時間と介入の内訳を測る。
 *
 * 棋譜の各手について、先読み（着手前の盤で決まる部分）と着手後の残りを分けて計る。
 * ブラウザでは先読みがプレイヤーの考慮中に走るので、体感に効くのは「着手後」の列。
 * node 単発の計測であり、CPU 思考と並列に走るブラウザの値とは異なる（補助の計測）。
 *
 * 使用例:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-profile.ts --games=6
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-profile.ts --games=6 --blunder --stride=2
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-profile.ts --kifu="H8 I9 I8 ..."
 *
 * --blunder: 実手の代わりに盤の隅に近い空点を打ったことにする。強いエンジン同士の
 * 棋譜には詰みを許す手がほとんど無いので、介入が出る場面の標本を作るために使う。
 */

import { readdirSync, readFileSync } from "node:fs";

import { decideIntervention } from "@/logic/cpu/coach/coachDecision";
import {
  executeCoachEval,
  precomputeCoachEval,
} from "@/logic/cpu/coach/coachEval";
import { findMissedImmediateWin } from "@/logic/cpu/core/immediateWin";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";
import { isOpeningMove } from "@/logic/reviewLogic";

function argOf(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

/** 最新のベンチ結果から棋譜を等間隔に抜く。 */
function benchKifus(count: number): string[] {
  const dir = "bench-results";
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .toSorted();
  for (const file of files.toReversed()) {
    const data = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as {
      games?: { moveHistory?: { row: number; col: number }[] }[];
    };
    const games = (data.games ?? []).filter((g) => g.moveHistory);
    if (games.length > 0) {
      const step = Math.max(1, Math.floor(games.length / count));
      return Array.from({ length: count }, (_, i) => games[i * step])
        .filter((g) => g !== undefined)
        .map((g) => (g.moveHistory ?? []).map((m) => formatMove(m)).join(" "));
    }
  }
  return [];
}

/** 盤の隅から順に見て最初の空点（"A1" 形式）。 */
function farEmptyPoint(
  board: ReturnType<typeof createBoardFromRecord>["board"],
): string | undefined {
  for (const [row, col] of [
    [14, 0],
    [0, 14],
    [14, 14],
    [0, 0],
    [13, 1],
    [1, 13],
  ] as const) {
    if (board[row]?.[col] === null) {
      return formatMove({ row, col });
    }
  }
  return undefined;
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))
  ]!;
}

const kifuArg = argOf("kifu");
const kifus = kifuArg ? [kifuArg] : benchKifus(Number(argOf("games") ?? "4"));
const blunder = process.argv.includes("--blunder");
const stride = Number(argOf("stride") ?? "1");

async function main(): Promise<void> {
  await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  const engine = new WasmSearchEngine(await loadWasmModule());

  const preTimes: number[] = [];
  const postTimes: number[] = [];
  const counts: Record<string, number> = {};
  let silentWithThreat = 0;

  for (const [gameIndex, kifu] of kifus.entries()) {
    const moves = kifu.trim().split(/\s+/);
    console.log(`\n=== 対局 ${gameIndex + 1}: ${kifu}`);
    for (let moveIndex = 0; moveIndex < moves.length; moveIndex++) {
      if (isOpeningMove(moveIndex) || moveIndex % stride !== 0) {
        continue;
      }
      const { board, nextColor } = createBoardFromRecord(
        moves.slice(0, moveIndex).join(" "),
      );
      const color = nextColor as "black" | "white";
      const playedStr = blunder ? farEmptyPoint(board) : moves[moveIndex];
      if (!playedStr) {
        continue;
      }
      const played = parseMove(playedStr);
      // 五の見逃しは探索前の即時判定（フロー側）なので、評価の計測から外す。
      if (findMissedImmediateWin(board, color, played)) {
        counts.missedFive = (counts.missedFive ?? 0) + 1;
        continue;
      }

      let t0 = performance.now();
      const precomputed = precomputeCoachEval(board, color, engine);
      const preMs = performance.now() - t0;
      t0 = performance.now();
      const result = executeCoachEval(
        board,
        color,
        played,
        engine,
        precomputed,
      );
      const postMs = performance.now() - t0;
      const intervention = decideIntervention(result, played);

      preTimes.push(preMs);
      postTimes.push(postMs);
      const category = intervention?.category ?? "-";
      counts[category] = (counts[category] ?? 0) + 1;
      if (!intervention && result.opponentWin) {
        silentWithThreat++;
      }
      if (intervention || result.opponentWin) {
        const detail = intervention
          ? `${category}(${formatMove(intervention.bestMove)})`
          : `受けが見つからず（相手の${result.opponentWin?.type}）`;
        console.log(
          `  ${String(moveIndex).padStart(3)} ${color.padEnd(5)} ${playedStr.padEnd(4)} ${detail.padEnd(28)} 先読み ${Math.round(preMs)}ms / 着手後 ${Math.round(postMs)}ms`,
        );
      }
    }
  }

  const pre = preTimes.toSorted((a, b) => a - b);
  const post = postTimes.toSorted((a, b) => a - b);
  const line = (label: string, sorted: number[]): string =>
    `${label}: 中央値 ${Math.round(percentile(sorted, 0.5))}ms / 95% ${Math.round(percentile(sorted, 0.95))}ms / 最大 ${Math.round(sorted[sorted.length - 1] ?? 0)}ms`;

  console.log("\n--- まとめ ---");
  console.log(`評価した手: ${preTimes.length}`);
  console.log(`介入の内訳: ${JSON.stringify(counts)}`);
  console.log(
    `相手の詰みを検出したが受けが見つからず黙った: ${silentWithThreat}`,
  );
  console.log(line("先読み（手順 1・2）", pre));
  console.log(line("着手後（手順 3〜5）", post));
}

await main();
