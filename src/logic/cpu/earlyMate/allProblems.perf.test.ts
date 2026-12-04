/**
 * 全問の通し（本番の上限）
 *
 * 出題するすべての誤着について、次を確かめる。
 * - 第 2 段の最初の局面の勝ち手順（問題データに焼き込んだ line）の形が整っている
 *   （攻め手の後に相手の五の点が残らず、受けが五にならない）。反撃の四で崩れないことは
 *   焼き込むときに確かめてある（verifyLine か、それに落ちた手順は Rapfi。
 *   scripts/early-mate/bakeLines.ts）。verifyLine は自前の探索に頼るので、ミセ手から
 *   入る詰みを含む Rapfi の手順を「崩れる」と誤って落とすことがあり、ここでは掛けない
 * - その手順の手を打ち続けると、どの手も認められ、詰み（止められない四）まで進む
 * - 手順の途中のどの局面でも、四か三になる別の手を打って認められたら、そこからも
 *   詰みまで進む（認めた後で、相手の四が残ったり詰みが消えたりしない）
 *
 * 途中で詰みまで進まない問題が出たら、scripts/early-mate/selectProblems.ts の
 * EXCLUDED に足して問題データを作り直す（pnpm gen:early-mate）。
 *
 * 実行: pnpm test:perf src/logic/cpu/earlyMate/allProblems.perf.test.ts
 * （通常の pnpm test には含めない。数分かかる）
 */
import { describe, expect, test } from "vitest";

import type { EarlyMateProblem, EarlyMateSearcher } from "@/types/earlyMate";
import type { BoardState, Position } from "@/types/game";

import problemsJson from "@/assets/early-mate-problems.json";
import { isAttackCandidate, judgeAttack } from "@/logic/earlyMate/attackJudge";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";
import { checkWin } from "@/logic/renjuRules";

import { type Color, fivePoints, opponentOf } from "../coach/coachBoard";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { findWinFrom } from "./findWin";
import { isWellFormedLine } from "./verifyLine";

const engine = new WasmSearchEngine(await loadWasmModule());
const problems = problemsJson as EarlyMateProblem[];

const fromMs: number[] = [];
let seqMoves = 0;
let seqAccepted = 0;

function timed<T>(bucket: number[], fn: () => T): T {
  const start = performance.now();
  const result = fn();
  bucket.push(performance.now() - start);
  return result;
}

/** worker を通さず、実エンジンを直接つないだ探索の口。 */
const searcher: EarlyMateSearcher = {
  findWinFrom(history, move) {
    const { board, nextColor } = createBoardFromRecord(history);
    return Promise.resolve(
      timed(fromMs, () =>
        findWinFrom(board, nextColor as "black" | "white", move, engine),
      ),
    );
  },
};

/** 局面と手順から、手順の手を打ち続けて詰み（止められない四）まで進める。 */
async function playOut(
  start: string,
  startLine: Position[],
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let history = start;
  let line = startLine;
  // 詰み手数の上限（11 手）を大きく超えたら打ち切る
  for (let turn = 0; turn < 20; turn++) {
    const { board, nextColor } = createBoardFromRecord(history);
    const attacker = nextColor as Color;
    const [move] = line;
    if (!move) {
      return { ok: false, reason: `手順が尽きた: ${history}` };
    }
    // 探索を待つ必要のある判定なので、順に進める
    // oxlint-disable-next-line no-await-in-loop
    const judgement = await judgeAttack(
      { board, attacker, history, move, line },
      searcher,
    );
    if (judgement.kind === "five" || judgement.kind === "mate") {
      return { ok: true };
    }
    if (judgement.kind !== "accepted") {
      return {
        ok: false,
        reason: `${judgement.kind}: ${history} ${formatMove(move)}`,
      };
    }
    history = `${history} ${formatMove(move)} ${formatMove(judgement.reply)}`;
    line = judgement.nextLine;
  }
  return { ok: false, reason: `詰みまで進まない: ${history}` };
}

/** 四・三・ミセ手になる、打てる手（五になる手は除く）。 */
function threatMoves(board: BoardState, attacker: Color): Position[] {
  const moves: Position[] = [];
  for (const [row, cells] of board.entries()) {
    for (const [col, cell] of cells.entries()) {
      if (cell !== null) {
        continue;
      }
      if (attacker === "black" && isForbiddenForBlack(board, row, col)) {
        continue;
      }
      const move = { row, col };
      cells[col] = attacker;
      const five = checkWin(board, move, attacker);
      cells[col] = null;
      if (!five && isAttackCandidate(board, attacker, move)) {
        moves.push(move);
      }
    }
  }
  return moves;
}

let altJudged = 0;
let altAccepted = 0;

const cases = problems.flatMap((problem) =>
  problem.mistakes.map((mistake) => ({
    name: `問 ${problem.id} ${problem.jushu} 誤着 ${mistake.move}`,
    problem,
    mistake,
  })),
);

describe("全問の通し", () => {
  test.each(cases)(
    "$name: 焼き込んだ勝ち手順の形が整っていて、詰みまで進む",
    async ({ problem, mistake }) => {
      const history = `${problem.moves} ${mistake.move}`;
      const line = mistake.line.split(" ").map(parseMove);
      const { board, nextColor } = createBoardFromRecord(history);
      expect(
        isWellFormedLine(board, nextColor as Color, line),
        "最初の局面の勝ち手順の形",
      ).toBe(true);
      expect(await playOut(history, line)).toEqual({ ok: true });

      // 取りこぼしの実態を知るための計測（失敗にはしない）: 採掘時の手順の初手が、
      // 初手を指定した探索で認められるか
      const start = `${problem.moves} ${mistake.move}`;
      const [first] = mistake.seq.split(" ");
      if (first) {
        seqMoves++;
        if (await searcher.findWinFrom(start, parseMove(first))) {
          seqAccepted++;
        }
      }
    },
    60_000,
  );

  test.each(cases)(
    "$name: 途中で別の四・三・ミセ手を打って認められたら、そこからも詰みまで進む",
    async ({ problem, mistake }) => {
      let history = `${problem.moves} ${mistake.move}`;
      let line: Position[] | null = mistake.line.split(" ").map(parseMove);
      const failures: string[] = [];

      // 手順（本筋）の各局面で、本筋と違う四・三をすべて試す
      for (let turn = 0; turn < 20 && line && line.length > 0; turn++) {
        const { board, nextColor } = createBoardFromRecord(history);
        const attacker = nextColor as Color;
        const [main] = line;
        if (!main) {
          break;
        }
        for (const move of threatMoves(board, attacker)) {
          if (move.row === main.row && move.col === main.col) {
            continue;
          }
          altJudged++;
          // oxlint-disable-next-line no-await-in-loop
          const judgement = await judgeAttack(
            { board, attacker, history, move, line },
            searcher,
          );
          if (judgement.kind === "accepted") {
            altAccepted++;
            // 認めた直後に相手の五の点が残っているなら、次の手がそれに応じていること
            const after = createBoardFromRecord(
              `${history} ${formatMove(move)} ${formatMove(judgement.reply)}`,
            ).board;
            if (fivePoints(after, opponentOf(attacker)).length > 0) {
              const [next] = judgement.nextLine;
              // 次の手が、相手の四を止めるか、自分の五になる（五が先に決まる）なら正しい
              const answers =
                next !== undefined &&
                (fivePoints(after, opponentOf(attacker)).some(
                  (p) => p.row === next.row && p.col === next.col,
                ) ||
                  fivePoints(after, attacker).some(
                    (p) => p.row === next.row && p.col === next.col,
                  ));
              if (!answers) {
                failures.push(
                  `相手の四が残る: ${history} ${formatMove(move)} ${formatMove(judgement.reply)}`,
                );
              }
            }
            // oxlint-disable-next-line no-await-in-loop
            const played = await playOut(
              `${history} ${formatMove(move)} ${formatMove(judgement.reply)}`,
              judgement.nextLine,
            );
            if ("reason" in played) {
              failures.push(played.reason);
            }
          }
        }
        // 本筋を 1 手進める
        // oxlint-disable-next-line no-await-in-loop
        const step = await judgeAttack(
          { board, attacker, history, move: main, line },
          searcher,
        );
        if (step.kind !== "accepted") {
          break;
        }
        history = `${history} ${formatMove(main)} ${formatMove(step.reply)}`;
        line = step.nextLine;
      }
      expect(failures).toEqual([]);
    },
    300_000,
  );

  // 全問の後に走る（test.each の後に定義した順）。数字を見るための出力で、合否は付けない
  test("計測の出力", () => {
    const stats = (values: number[]): string => {
      const sorted = [...values].sort((a, b) => a - b);
      const at = (ratio: number): string =>
        (sorted[Math.floor((sorted.length - 1) * ratio)] ?? 0).toFixed(0);
      return `中央値 ${at(0.5)}ms / 95% ${at(0.95)}ms / 最大 ${at(1)}ms（${sorted.length} 回）`;
    };
    console.log(`初手を指定した探索（findWinFrom）: ${stats(fromMs)}`);
    console.log(
      `採掘時の手順の初手が、初手を指定した探索で認められた: ${seqAccepted} / ${seqMoves}`,
    );
    console.log(
      `途中の局面で試した別の四・三・ミセ手: ${altJudged} 手、うち認めた ${altAccepted} 手`,
    );
    // 取りこぼしが増えたら気付けるようにする（146 問の時点の実測は 146 手中 140 手）
    expect(seqAccepted).toBeGreaterThanOrEqual(seqMoves - 10);
  });
});
