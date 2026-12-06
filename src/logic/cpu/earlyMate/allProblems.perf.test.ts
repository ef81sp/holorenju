/**
 * 全問の通し（本番の上限）
 *
 * 出題するすべての誤着について、次を確かめる。
 * - 第 2 段の最初の局面の勝ち手順（問題データに焼き込んだ line）の形が整っている
 *   （攻め手の後に相手の五の点が残らず、受けが五にならない）。反撃の四で崩れないことは
 *   焼き込むときに確かめてある（scripts/early-mate/bakeLines.ts）
 * - その手順を画面と同じ判定（`judgeAttack` / `judgeReply`）で打ち続けると、最後の攻め手
 *   で初めて詰み（止められない四）になる。途中の受けで CPU の勝ちにならず、黒の受けは
 *   禁手でない。手数は詰み手数（mate）と同じ（最短の基準）
 * - 最初の局面で手順から外れた手を 1 つ打ったとき、CPU の受け（worker の reply）と、
 *   その後の局面のヒントの探索（worker の findWin）が上限の時間内に返る。ヒントが
 *   見つからない局面（最悪の経路）も含む
 *
 * 実行: pnpm test:perf src/logic/cpu/earlyMate/allProblems.perf.test.ts
 * （通常の pnpm test には含めない。最悪で 200 局面 × 約 8 秒かかる。手元で走らせる）
 */
import { describe, expect, test } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";
import type { Position } from "@/types/game";

import problemsJson from "@/assets/early-mate-problems.json";
import { judgeAttack, judgeReply } from "@/logic/earlyMate/mateJudge";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import type { Color } from "../coach/coachBoard";

import {
  isForbiddenForBlack,
  preloadForbiddenWasm,
} from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { EARLY_MATE_REPLY, worstHintMs } from "./earlyMateLimits";
import { handleEarlyMateRequest } from "./earlyMateWorkerHandler";
import { isWellFormedLine } from "./verifyLine";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();
const getEngine = (): Promise<WasmSearchEngine> => Promise.resolve(engine);
const problems = problemsJson as EarlyMateProblem[];

/** CPU の受けの探索の、時間の上限を超えてよい分（盤の受け渡しなど）。 */
const REPLY_SLACK_MS = 500;
/**
 * ヒントの探索の、最悪の見積もりを超えてよい分。WASM の天井は探索の中で立てるので、
 * 盤の組み立てと、天井に当たった後の後始末（脅威分類の WASM での走査）が外に出る。
 */
const HINT_SLACK_MS = 200;

const replyMs: number[] = [];
const hintMs: number[] = [];
let hintFound = 0;

/** 焼き込んだ手順を、画面と同じ判定で打ち続ける。問題があれば理由を返す。 */
function walkBakedLine(start: string, line: string[]): string | null {
  let history = start;
  for (const [index, move] of line.entries()) {
    const { board, nextColor } = createBoardFromRecord(history);
    const side = nextColor as Color;
    const position = parseMove(move);
    const last = index === line.length - 1;
    if (index % 2 === 0) {
      const judgement = judgeAttack(board, side, position);
      if (last && judgement.kind !== "mate") {
        return `最後の攻め手 ${move} が詰みでない（${judgement.kind}）`;
      }
      if (!last && judgement.kind !== "play") {
        return `途中の攻め手 ${move} が ${judgement.kind}`;
      }
    } else {
      if (
        side === "black" &&
        isForbiddenForBlack(board, position.row, position.col)
      ) {
        return `黒の受け ${move} が禁手`;
      }
      const outcome = judgeReply(board, side, position);
      if (outcome.kind !== "continue") {
        return `受け ${move} で CPU の勝ち（${outcome.kind}）`;
      }
    }
    history = `${history} ${move}`;
  }
  return null;
}

/**
 * 最初の局面で、手順から外れた手を 1 つ選ぶ。石の隣の空点を盤の順に見て、手順の初手
 * でなく、打たせる手（play）になる最初の手。
 */
function offLineMove(start: string, first: string): Position | null {
  const { board, nextColor } = createBoardFromRecord(start);
  const side = nextColor as Color;
  for (const [row, cells] of board.entries()) {
    for (const [col, cell] of cells.entries()) {
      const move = { row, col };
      const near = [-1, 0, 1].some((dr) =>
        [-1, 0, 1].some((dc) => {
          const stone = board[row + dr]?.[col + dc];
          return stone !== null && stone !== undefined;
        }),
      );
      if (
        cell === null &&
        near &&
        formatMove(move) !== first &&
        judgeAttack(board, side, move).kind === "play"
      ) {
        return move;
      }
    }
  }
  return null;
}

const cases = problems.flatMap((problem) =>
  problem.mistakes.map((mistake) => ({
    name: `問 ${problem.id} ${problem.jushu} 誤着 ${mistake.move}`,
    problem,
    mistake,
  })),
);

describe("全問の通し", () => {
  test.each(cases)(
    "$name: 焼き込んだ勝ち手順の形が整っていて、最後の攻め手で初めて詰みになる",
    ({ problem, mistake }) => {
      const start = `${problem.moves} ${mistake.move}`;
      const line = mistake.line.split(" ");
      const { board, nextColor } = createBoardFromRecord(start);
      expect(
        isWellFormedLine(board, nextColor as Color, line.map(parseMove)),
        "最初の局面の勝ち手順の形",
      ).toBe(true);
      expect(line.length, "手数 = 詰み手数").toBe(mistake.mate);
      expect(walkBakedLine(start, line)).toBeNull();
    },
  );

  test.each(cases)(
    "$name: 手順から外れた手の後、CPU の受けとヒントの探索が上限の時間内に返る",
    async ({ problem, mistake }) => {
      const start = `${problem.moves} ${mistake.move}`;
      const [first = ""] = mistake.line.split(" ");
      const move = offLineMove(start, first);
      expect(move).not.toBeNull();
      const played = `${start} ${formatMove(move ?? { row: 0, col: 0 })}`;

      // 置換表を前の問から持ち越さない（温まった表で速く出ないように）
      engine.clearTT();
      let t = performance.now();
      const reply = await handleEarlyMateRequest(
        { earlyMate: "reply", requestId: 1, history: played },
        getEngine,
      );
      const replyTime = performance.now() - t;
      replyMs.push(replyTime);
      expect(replyTime, "CPU の受けの時間").toBeLessThanOrEqual(
        EARLY_MATE_REPLY.timeLimitMs +
          EARLY_MATE_REPLY.prolongMs +
          REPLY_SLACK_MS,
      );
      expect(reply.mode === "earlyMateReply" && reply.move).toBeTruthy();
      if (reply.mode !== "earlyMateReply" || !reply.move) {
        return;
      }

      t = performance.now();
      const hint = await handleEarlyMateRequest(
        {
          earlyMate: "findWin",
          requestId: 2,
          history: `${played} ${formatMove(reply.move)}`,
        },
        getEngine,
      );
      const hintTime = performance.now() - t;
      hintMs.push(hintTime);
      expect(hintTime, "ヒントの探索の時間").toBeLessThanOrEqual(
        worstHintMs() + HINT_SLACK_MS,
      );
      if (hint.mode === "earlyMateLine" && hint.line) {
        hintFound++;
      }
    },
    30_000,
  );

  // 全問の後に走る（test.each の後に定義した順）。上限は各問で確かめてある
  test("所要時間の統計", () => {
    const stats = (values: number[]): string => {
      const sorted = [...values].sort((a, b) => a - b);
      const at = (ratio: number): string =>
        (sorted[Math.floor((sorted.length - 1) * ratio)] ?? 0).toFixed(0);
      return `中央値 ${at(0.5)}ms / 95% ${at(0.95)}ms / 最大 ${at(1)}ms（${sorted.length} 回）`;
    };
    console.log(`CPU の受け（reply）: ${stats(replyMs)}`);
    console.log(`ヒントの探索（findWin）: ${stats(hintMs)}`);
    console.log(
      `ヒントの手順が見つかった局面: ${hintFound} / ${hintMs.length}`,
    );
    // 全問を測った（-t で絞った・順序が変わったときに、測らずに通らないように）
    expect(replyMs).toHaveLength(cases.length);
    expect(hintMs).toHaveLength(cases.length);
    // ヒントが見つからない局面（最悪の経路）を通った
    expect(hintFound).toBeLessThan(hintMs.length);
  });
});
