/**
 * 指導対局の prospect 差分デバッグ用ワンショットプローブ。
 *
 * 実プレイで「M12ならL11の活三を止められる」と説明された局面
 * （2026-08-02）の played/best 両サマリを表示し、L11 のカテゴリと
 * 切り詰めの実態を確認する。
 *
 * 実行:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/coach-prospect-probe.ts
 */

import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { createBoardFromRecord } from "@/logic/gameRecordParser";

const HISTORY =
  "H8 I9 I8 H7 G8 J8 J7 H9 G9 F8 F10 E11 G10 G11 H10 E10 I7 J6 H11 D10 I12 J13 E8 F9 K8 J9 I6 H5 L9 M10 G7 G6 K10 J11 K12 K11 J12 H12 J10 I10";
const PLAYED = "K13";
const BEST = "M12";
const WATCH = ["L11", "L12", "M11"];

function fmt(p: { row: number; col: number }): string {
  return String.fromCharCode(65 + p.col) + String(15 - p.row);
}

async function main(): Promise<void> {
  const wasm = await loadWasmModule();
  const engine = new WasmSearchEngine(wasm);

  for (const [label, record] of [
    ["played(K13)", `${HISTORY} ${PLAYED}`],
    ["best(M12)", `${HISTORY} ${BEST}`],
  ] as const) {
    const { board } = createBoardFromRecord(record);
    const points = engine.getProspectSummary(board, "black", "opponent", 225);
    console.log(`\n== ${label} == points=${points.length}`);
    for (const pt of points) {
      const coord = fmt(pt.position);
      const mark = WATCH.includes(coord) ? " ★" : "";
      console.log(
        `${coord.padEnd(4)} self=${pt.selfCategory.padEnd(12)} opp=${pt.opponentCategory.padEnd(12)} score=${pt.score}${mark}`,
      );
    }
  }
}

await main();
