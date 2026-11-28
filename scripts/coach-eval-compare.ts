#!/usr/bin/env node
/**
 * 指導対局の評価の新旧照合（docs/coach-mode/08 §7 フェーズ 1）。
 *
 * 旧: 振り返りの fullEval（coach プロファイル、minimax あり）→ reviewLogic → decideIntervention
 * 新: 詰み探索だけの executeCoachEval → decideFromCoachEval
 *
 * 同じ棋譜の各手について介入カテゴリを並べ、食い違いと所要時間を出す。旧経路の
 * betterMove（評価値差の好手提示）は新方針で廃止なので「介入なし」と同じに数える。
 *
 * 使用例:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-compare.ts --games=6
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-compare.ts --kifu="H8 I9 I8 ..."
 */

import { readdirSync, readFileSync } from "node:fs";

import {
  decideFromCoachEval,
  decideIntervention,
} from "@/logic/cpu/coach/coachDecision";
import { executeCoachEval } from "@/logic/cpu/coach/coachEval";
import { findMissedImmediateWin } from "@/logic/cpu/core/immediateWin";
import { executeFullEval } from "@/logic/cpu/review/fullEval";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";
import { buildEvaluatedMove, isOpeningMove } from "@/logic/reviewLogic";

function argOf(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

/** 最新のベンチ結果から棋譜を取る（勝敗のついた対局を先頭から）。 */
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
      // 開局の偏りを避けるため等間隔に抜く
      const step = Math.max(1, Math.floor(games.length / count));
      return Array.from({ length: count }, (_, i) => games[i * step])
        .filter((g) => g !== undefined)
        .map((g) => (g.moveHistory ?? []).map((m) => formatMove(m)).join(" "));
    }
  }
  return [];
}

const kifuArg = argOf("kifu");
const kifus = kifuArg ? [kifuArg] : benchKifus(Number(argOf("games") ?? "4"));

const blunder = process.argv.includes("--blunder");
const stride = Number(argOf("stride") ?? "1");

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

/** 旧経路のカテゴリを新方針の語彙に写す（廃止カテゴリは介入なし）。 */
function normalizeOld(category: string | null): string {
  return category === null || category === "betterMove" ? "-" : category;
}

async function main(): Promise<void> {
  await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  const engine = new WasmSearchEngine(await loadWasmModule());

  let total = 0;
  let mismatches = 0;
  let oldMs = 0;
  let newMs = 0;
  let newMaxMs = 0;
  const counts: Record<string, number> = {};

  for (const [gameIndex, kifu] of kifus.entries()) {
    const moves = kifu.trim().split(/\s+/);
    console.log(`\n=== 対局 ${gameIndex + 1}: ${kifu}`);
    // 最終手（勝ちの手）まで見る。両者の手番を見る（指導の対象は片方だが、標本を増やす）。
    for (let moveIndex = 0; moveIndex < moves.length; moveIndex++) {
      if (isOpeningMove(moveIndex) || moveIndex % stride !== 0) {
        continue;
      }
      if (!moves[moveIndex]) {
        continue;
      }
      const prefix = moves.slice(0, moveIndex).join(" ");
      const { board, nextColor } = createBoardFromRecord(prefix);
      const color = nextColor as "black" | "white";
      // --blunder: 実手の代わりに、盤の隅に近い空点（攻めにも受けにもならない手）を
      // 打ったことにする。強いエンジン同士の棋譜には詰みを許す手がほとんど無いので、
      // 相手の詰みを許す場面の標本を作るために使う。
      const playedStr = blunder ? farEmptyPoint(board) : moves[moveIndex];
      if (!playedStr) {
        continue;
      }
      const played = parseMove(playedStr);
      const evalKifu = blunder ? `${prefix} ${playedStr}` : kifu;
      // 五の見逃しは両経路とも探索前の即時判定（フロー側）なので照合から外す。
      if (findMissedImmediateWin(board, color, played)) {
        continue;
      }

      let t0 = performance.now();
      const full = executeFullEval({
        moveHistory: evalKifu,
        moveIndex,
        coach: true,
        wasmSearchEngine: engine,
      });
      const oldTime = performance.now() - t0;
      const evaluated = buildEvaluatedMove(full, evalKifu, true, true);
      const oldIntervention = decideIntervention(evaluated);

      t0 = performance.now();
      const result = executeCoachEval(board, color, played, engine);
      const newTime = performance.now() - t0;
      const newIntervention = decideFromCoachEval(result, played);

      const oldCat = normalizeOld(oldIntervention?.category ?? null);
      const newCat = newIntervention?.category ?? "-";
      total++;
      oldMs += oldTime;
      newMs += newTime;
      newMaxMs = Math.max(newMaxMs, newTime);
      counts[newCat] = (counts[newCat] ?? 0) + 1;

      const same =
        oldCat === newCat &&
        (newIntervention === null ||
          oldIntervention === null ||
          formatMove(oldIntervention.bestMove) ===
            formatMove(newIntervention.bestMove));
      if (!same || newCat !== "-") {
        if (!same) {
          mismatches++;
        }
        const show = (
          cat: string,
          best: { row: number; col: number } | undefined,
        ): string => `${cat}${best ? `(${formatMove(best)})` : ""}`.padEnd(24);
        const detail = same
          ? ""
          : `  [旧: win=${full.forcedWinType ?? "-"} loss=${full.forcedLossType ?? "-"} / 新: own=${result.ownWin?.type ?? "-"} played=${result.playedWins} opp=${result.opponentWin?.type ?? "-"} def=${result.safeDefense ? formatMove(result.safeDefense) : "-"}]`;
        const oldBest = oldCat === "-" ? undefined : oldIntervention?.bestMove;
        console.log(
          [
            `${same ? "  " : "≠ "}${String(moveIndex).padStart(3)}`,
            color.padEnd(5),
            playedStr.padEnd(4),
            `旧 ${show(oldCat, oldBest)}`,
            `新 ${show(newCat, newIntervention?.bestMove)}`,
            `${Math.round(oldTime)}ms → ${Math.round(newTime)}ms${detail}`,
          ].join(" "),
        );
      }
    }
  }

  console.log("\n--- まとめ ---");
  console.log(`評価した手: ${total}`);
  console.log(`食い違い: ${mismatches}`);
  console.log(`新経路の介入内訳: ${JSON.stringify(counts)}`);
  console.log(
    `平均時間: 旧 ${Math.round(oldMs / total)}ms → 新 ${Math.round(newMs / total)}ms（新の最大 ${Math.round(newMaxMs)}ms）`,
  );
}

await main();
