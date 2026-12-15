/**
 * λ2 df-pn（zig/src/dfpn.zig）と既存の VCT（vct.zig）の比較ツール
 *
 * commit-bench の対局の局面で、手番側の詰みを両方で読み、結果の食い違いと時間を出す。
 * 設計メモ docs/plans/dfpn-lambda2-2026-12-14.md「検証」。
 *
 * 使用例:
 *   pnpm compare:lambda2 bench-results/<file>.json --every=3 --limit=300 --shard=0/3 --out=x.jsonl
 */

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

import type { BoardState, Position } from "@/types/game";

import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { formatMove } from "@/logic/gameRecordParser";

interface BenchGame {
  moveHistory: Position[];
}

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const [, , file] = process.argv;
if (!file) {
  throw new Error("usage: compare-lambda2 <commit-bench.json> [options]");
}
const every = Number(arg("every", "3"));
const limit = Number(arg("limit", "300"));
const [shard, shards] = arg("shard", "0/1").split("/").map(Number) as [
  number,
  number,
];
const minPly = Number(arg("min-ply", "12"));
const lambdaNodes = Number(arg("lambda-nodes", "2000000"));
const vctMs = Number(arg("vct-ms", "1000"));
const out = arg("out", "");

const { games } = JSON.parse(readFileSync(file, "utf8")) as {
  games: BenchGame[];
};
const engine = new WasmSearchEngine(await loadWasmModule());
if (out) {
  writeFileSync(out, "");
}

/** 対局の局面を、手数 `minPly` 以降・`every` 手おきに列挙する */
function* positions(): Generator<{ gi: number; n: number; game: BenchGame }> {
  for (const [gi, game] of games.entries()) {
    for (let n = minPly; n <= game.moveHistory.length; n++) {
      if (n % every === 0) {
        yield { gi, n, game };
      }
    }
  }
}

function boardAt(game: BenchGame, n: number): BoardState {
  const board: BoardState = Array.from({ length: 15 }, () =>
    Array<BoardState[number][number]>(15).fill(null),
  );
  game.moveHistory.slice(0, n).forEach((move, ply) => {
    board[move.row]![move.col] = ply % 2 === 0 ? "black" : "white";
  });
  return board;
}

let index = 0;
let done = 0;
const tally: Record<string, number> = {};
for (const { gi, n, game } of positions()) {
  if (index++ % shards !== shard) {
    continue;
  }
  if (done++ >= limit) {
    break;
  }
  const board = boardAt(game, n);
  const color = n % 2 === 0 ? "black" : "white";
  const t0 = performance.now();
  const vct = engine.findVCTSequence(board, color, 6, vctMs, 5_000_000, false);
  const t1 = performance.now();
  const l2 = engine.solveLambda2(board, color, {
    maxNodes: lambdaNodes,
    timeLimitMs: 0,
    maxAttacks: 12,
  });
  const t2 = performance.now();
  const key = `vct=${vct ? "win" : "-"} l2=${l2.status}`;
  tally[key] = (tally[key] ?? 0) + 1;
  const rec = {
    game: gi,
    ply: n,
    color,
    kifu: game.moveHistory.slice(0, n).map(formatMove).join(" "),
    vct: vct ? vct.sequence.map(formatMove).join(" ") : null,
    vctMs: Math.round(t1 - t0),
    l2: l2.status,
    l2Seq: l2.sequence.map(formatMove).join(" "),
    l2Nodes: l2.nodes,
    l2Ms: Math.round(t2 - t1),
  };
  if (out) {
    appendFileSync(out, `${JSON.stringify(rec)}\n`);
  }
}
console.log(JSON.stringify(tally));
