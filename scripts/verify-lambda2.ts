/**
 * λ2 df-pn の詰みを打ち切って確かめるツール（scripts/compare-lambda2.ts の出力を読む）
 *
 * 攻め方は各手番で λ2 を読み直して初手を打ち、受け方は hard の本体探索の手を打つ。
 * 攻め方が五を作れば「確認」、途中で λ2 が詰みを証明できなくなるか受け方が五を
 * 作れば「矛盾」とする。
 *
 * 使用例:
 *   pnpm verify:lambda2 x.jsonl --only=l2only --nodes=20000000
 */

import { readFileSync } from "node:fs";

import type { BoardState, Position } from "@/types/game";

import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { formatMove, parseMove } from "@/logic/gameRecordParser";
import { checkFive } from "@/logic/renjuRules/core";

interface Row {
  game: number;
  ply: number;
  color: "black" | "white";
  kifu: string;
  vct: string | null;
  l2: string;
}

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const [, , file] = process.argv;
if (!file) {
  throw new Error(
    "usage: verify-lambda2 <compare.jsonl> [--only=l2only|proven]",
  );
}
const only = arg("only", "l2only");
const nodes = Number(arg("nodes", "20000000"));
const rows = readFileSync(file, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as Row)
  .filter((r) => r.l2 === "proven" && (only !== "l2only" || r.vct === null));

const engine = new WasmSearchEngine(await loadWasmModule());

/** 攻め方の手（λ2 を読み直して初手）。証明できなければ null */
function attackerMove(
  board: BoardState,
  attacker: "black" | "white",
): Position | null {
  const l2 = engine.solveLambda2(board, attacker, {
    maxNodes: nodes,
    timeLimitMs: 0,
    maxAttacks: 12,
  });
  return l2.status === "proven" ? l2.firstMove : null;
}

for (const r of rows) {
  const board: BoardState = Array.from({ length: 15 }, () =>
    Array<BoardState[number][number]>(15).fill(null),
  );
  r.kifu.split(" ").forEach((tok, i) => {
    const p = parseMove(tok)!;
    board[p.row]![p.col] = i % 2 === 0 ? "black" : "white";
  });
  const attacker = r.color;
  const defender = attacker === "black" ? "white" : "black";
  const line: string[] = [];
  let verdict = "unfinished";
  for (let turn = 0; turn < 80; turn++) {
    const attackerTurn = turn % 2 === 0;
    const move: Position | null = attackerTurn
      ? attackerMove(board, attacker)
      : engine.findBestMove(board, defender, "hard").position;
    if (!move) {
      verdict = "CONTRADICTION(l2 not proven)";
      break;
    }
    const color = attackerTurn ? attacker : defender;
    board[move.row]![move.col] = color;
    line.push(formatMove(move));
    if (checkFive(board, move.row, move.col, color)) {
      verdict = attackerTurn ? "confirmed" : "CONTRADICTION(defender five)";
      break;
    }
  }
  console.log(
    JSON.stringify({
      game: r.game,
      ply: r.ply,
      color: r.color,
      verdict,
      line: line.join(" "),
    }),
  );
}
