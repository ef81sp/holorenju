#!/usr/bin/env node
/**
 * 指導解説の「流れ」検討用: 最善手の予想手順（PV）をなぞり、自分の各手が
 * 盤上に何を作るのかを判定してみる調査スクリプト。
 *
 * prospect の内訳は1手先の点しか見ていないため「この後こう攻めて四三に
 * 持ち込める」を語れない。PV は既に探索結果として手元にあるので、各手が
 * 四三/達四/活三のどれを作るかを既存の同期判定（threatAdapter）で見れば、
 * 追加探索なしで数手先まで言語化できるのではないか、という仮説の検証。
 *
 * 使用例:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-pv-shapes.ts --kifu="H8 I9 I8 ..."
 */

import { executeFullEval } from "@/logic/cpu/review/fullEval";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import {
  classifyThreat,
  createsFourThree,
  preloadThreatWasm,
} from "@/logic/cpu/wasm/threatAdapter";
import { createBoardFromRecord, formatMove } from "@/logic/gameRecordParser";

const DEFAULT_KIFU = "H8 I9 I8 H7 G8 J8 G10 H10 F9 G11";

function argOf(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

const kifu = argOf("kifu") ?? DEFAULT_KIFU;

/** その手が盤に作る形を連珠用語で返す（語れないなら null）。 */
function shapeOf(
  board: (("black" | "white") | null)[][],
  row: number,
  col: number,
  color: "black" | "white",
): string | null {
  // 四三は空き点前提の判定なので置く前に見る。
  const fourThree = createsFourThree(board, row, col, color);
  const line = board[row];
  if (!line) {
    return null;
  }
  line[col] = color;
  const { createsFour, createsOpenThree } = classifyThreat(
    board,
    row,
    col,
    color,
  );
  if (fourThree) {
    return "四三";
  }
  if (createsOpenThree) {
    return "活三";
  }
  if (createsFour) {
    return "四";
  }
  return null;
}

async function main(): Promise<void> {
  await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  const wasm = await loadWasmModule();
  const wasmSearchEngine = new WasmSearchEngine(wasm);

  const moves = kifu.trim().split(/\s+/);
  console.log(`棋譜: ${kifu}\n`);

  for (let moveIndex = 4; moveIndex < moves.length; moveIndex++) {
    const result = executeFullEval({
      moveHistory: kifu,
      moveIndex,
      coach: true,
      wasmSearchEngine,
    });
    const best = result.candidates.find(
      (c) =>
        c.position.row === result.bestMove.row &&
        c.position.col === result.bestMove.col,
    );
    const pv = best?.principalVariation ?? [];
    // moveIndex 手目を打つ前の盤面から PV をなぞる。
    const { board, nextColor } = createBoardFromRecord(
      moves.slice(0, moveIndex).join(" "),
    );
    const me = nextColor as "black" | "white";
    const opponent = me === "black" ? "white" : "black";
    const shapes: string[] = [];
    for (const [i, pos] of pv.entries()) {
      const color = i % 2 === 0 ? me : opponent;
      const shape = shapeOf(board, pos.row, pos.col, color);
      if (i % 2 === 0 && shape) {
        shapes.push(`${formatMove(pos)}=${shape}`);
      }
    }
    console.log(
      `${String(moveIndex).padStart(2)} ${(moves[moveIndex] ?? "").padEnd(4)}` +
        ` 最善=${formatMove(result.bestMove)} PV長=${String(pv.length).padStart(2)}` +
        ` 自分の手で語れる形: ${shapes.length > 0 ? shapes.join(" → ") : "（なし）"}`,
    );
  }
}

await main();
