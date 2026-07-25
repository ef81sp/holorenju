#!/usr/bin/env node
/**
 * 指導対局モードの評価（coach プロファイル）の所要時間内訳を測る。
 *
 * 実プレイで fullEval が 10〜35 秒かかる局面があり、デッドライン超過で介入が
 * 破棄されていた（docs/coach-mode/02 §2.2）。coach プロファイルと振り返りの既定を
 * 同じ棋譜で突き合わせ、所要時間の内訳と判定（最善手・強制勝ち種別）の一致を見る。
 *
 * 使用例:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-profile.ts
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-eval-profile.ts --kifu="H8 I9 I8 ..." --from=8
 */

import { executeFullEval } from "@/logic/cpu/review/fullEval";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import { formatMove } from "@/logic/gameRecordParser";

/** 2026-07-25 の実プレイで 10〜18 秒かかった対局（みこ★・雲月）。 */
const DEFAULT_KIFU = "H8 I9 I8 J8 H10 G9 H9 H7 H11 E13 A1 F15";

function argOf(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

const kifu = argOf("kifu") ?? DEFAULT_KIFU;
const from = Number(argOf("from") ?? "0");

async function main(): Promise<void> {
  await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  const wasm = await loadWasmModule();
  const wasmSearchEngine = new WasmSearchEngine(wasm);

  const moves = kifu.trim().split(/\s+/);
  console.log(`棋譜: ${kifu}`);
  console.log(`手数: ${moves.length}\n`);
  console.log(
    "idx 手   coach総 win検出 minimax | 振返総 win検出 | 勝ち検出(coach/振返) 最善手一致",
  );

  let mismatches = 0;
  let coachTotal = 0;
  let reviewTotal = 0;
  for (let moveIndex = from; moveIndex < moves.length; moveIndex++) {
    const c = executeFullEval({
      moveHistory: kifu,
      moveIndex,
      coach: true,
      wasmSearchEngine,
    });
    const r = executeFullEval({
      moveHistory: kifu,
      moveIndex,
      wasmSearchEngine,
    });
    coachTotal += c.timings.total;
    reviewTotal += r.timings.total;
    const sameBest =
      c.bestMove.row === r.bestMove.row && c.bestMove.col === r.bestMove.col;
    const sameWin = (c.forcedWinType ?? "-") === (r.forcedWinType ?? "-");
    if (!sameBest || !sameWin) {
      mismatches++;
    }
    const f = (n: number): string => `${Math.round(n)}`.padStart(6);
    console.log(
      `${String(moveIndex).padStart(3)} ${(moves[moveIndex] ?? "").padEnd(4)}` +
        `${f(c.timings.total)} ${f(c.timings.forcedWinDetection)} ${f(c.timings.minimaxSearch)} |` +
        `${f(r.timings.total)} ${f(r.timings.forcedWinDetection)} | ` +
        `${(c.forcedWinType ?? "-").padEnd(10)}/${(r.forcedWinType ?? "-").padEnd(10)} ` +
        `${sameBest ? "一致" : `差異 ${formatMove(c.bestMove)}≠${formatMove(r.bestMove)}`}`,
    );
  }
  console.log("");
  console.log(
    `合計: coach ${Math.round(coachTotal)}ms / 振り返り ${Math.round(reviewTotal)}ms`,
  );
  console.log(`判定が食い違った手: ${mismatches} / ${moves.length - from}`);
}

await main();
