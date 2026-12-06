/**
 * 勝ち手順の探索と検査のテスト（実エンジン）
 *
 * 時間切れによらない判定を確かめるため、時間の上限は大きく取る（ノード数の上限は
 * 本番と同じ）。本番の上限での全問の通しは allProblems.perf.test.ts。
 */
import { describe, expect, test, vi } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";
import type { Position } from "@/types/game";

import problemsJson from "@/assets/early-mate-problems.json";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";
import { checkWin } from "@/logic/renjuRules";

import { fivePoints, withStone } from "../coach/coachBoard";
import { counterFourSearchLimitsWithTime } from "../coach/coachEvalLimits";
import { wasmFindVCTSequence } from "../review/wasmAdapters";
import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import {
  EARLY_MATE_HINT_LIMITS,
  EARLY_MATE_LIMITS,
  type EarlyMateLimits,
  worstHintMs,
} from "./earlyMateLimits";
import { findHintLine, findWin, findWinRaw } from "./findWin";
import { isWellFormedLine, verifyLine } from "./verifyLine";

// 手順の検査の中の、反撃の四の確かめ（指導対局の上限で 100〜300ms）も時間で切れない
// ようにする。切れると「確かめ切れない」として手順を捨てるので、マシンの負荷で結果が
// 変わる（ベンチと同時に走らせると落ちた）。ノード数の上限は本番のまま
vi.mock("../coach/coachEvalLimits", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../coach/coachEvalLimits")>();
  const ample = { timeLimit: 60_000 };
  const limits = original.COACH_COUNTER_FOUR_LIMITS;
  const played = original.COACH_COUNTER_FOUR_PLAYED_LIMITS;
  return {
    ...original,
    COACH_COUNTER_FOUR_BUDGET_MS: 60_000,
    COACH_COUNTER_FOUR_LIMITS: {
      ...limits,
      vcf: { ...limits.vcf, ...ample },
      miseVcf: {
        vcfOptions: { ...limits.miseVcf.vcfOptions, ...ample },
        ...ample,
      },
      vct: { ...limits.vct, ...ample },
      vctTotalBudgetMs: 60_000,
    },
    COACH_COUNTER_FOUR_PLAYED_LIMITS: {
      vcf: { ...played.vcf, ...ample },
      vct: { ...played.vct, ...ample },
      vctFirstMoveCheck: { ...played.vctFirstMoveCheck, ...ample },
    },
  };
});

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();

// 探索の上限を大きく取るので、1 本で数秒かかるものがある。マシンの負荷（ベンチと
// 同時に走らせるなど）で既定の 5 秒を超えないよう、テストの時間上限を延ばす
vi.setConfig({ testTimeout: 60_000 });

const problems = problemsJson as EarlyMateProblem[];

/** 時間切れにならない上限。 */
const AMPLE_MS = 60_000;
/** 反撃の四の検査の内側の探索も、時間切れにしない（高負荷時に結果が揺れないように）。 */
const AMPLE_COUNTER_FOUR = counterFourSearchLimitsWithTime(AMPLE_MS);
const AMPLE: EarlyMateLimits = {
  ...EARLY_MATE_LIMITS,
  miseVcf: { ...EARLY_MATE_LIMITS.miseVcf, timeLimit: AMPLE_MS },
  vcf: { ...EARLY_MATE_LIMITS.vcf, timeLimit: AMPLE_MS },
  vct: { ...EARLY_MATE_LIMITS.vct, timeLimit: AMPLE_MS },
  verifyMs: AMPLE_MS,
  counterFour: AMPLE_COUNTER_FOUR,
  prolongMs: AMPLE_MS,
};

const fmt = (line: Position[] | null): string =>
  line ? line.map(formatMove).join(" ") : "null";

/** 棋譜の局面（次の手番が攻め側）を、盤を書き換えないことを確かめながら使う。 */
function at<T>(
  history: string,
  fn: (
    board: ReturnType<typeof createBoardFromRecord>["board"],
    attacker: "black" | "white",
  ) => T,
): T {
  const { board, nextColor } = createBoardFromRecord(history);
  const before = JSON.stringify(board);
  const result = fn(board, nextColor as "black" | "white");
  expect(JSON.stringify(board)).toBe(before);
  return result;
}

// 問題集から外した局面: 誤着 J10 の後、探索が出す手順が反撃の四で崩れる
const BROKEN_HISTORY = "H8 I9 J7 G9 H5 H9 J9 I6 J8 J10";

describe("verifyLine", () => {
  test("反撃の四で崩れる手順は通さない", () => {
    at(BROKEN_HISTORY, (board, attacker) => {
      const found = wasmFindVCTSequence(engine, board, attacker, AMPLE.vct);
      expect(fmt(found?.sequence ?? null)).toBe("I8 K8 H7 G6 I7 K7 H6 H4 K9");
      expect(
        verifyLine(
          board,
          attacker,
          found?.sequence ?? [],
          engine,
          AMPLE_MS,
          AMPLE_COUNTER_FOUR,
        ),
      ).toBe(false);
    });
  });

  test("予算が無ければ、三を含む手順は通さない（確かめ切れない）", () => {
    const problem = problems.find((p) => p.mistakes[0]?.kind === "VCT");
    const mistake = problem?.mistakes[0];
    expect(mistake).toBeDefined();
    at(`${problem?.moves} ${mistake?.move}`, (board, attacker) => {
      const line = findWin(board, attacker, engine, AMPLE);
      expect(line).not.toBeNull();
      expect(
        verifyLine(
          board,
          attacker,
          line ?? [],
          engine,
          AMPLE_MS,
          AMPLE_COUNTER_FOUR,
        ),
      ).toBe(true);
      expect(verifyLine(board, attacker, line ?? [], engine, 0)).toBe(false);
    });
  });

  test("形の検査（isWellFormedLine）は反撃の四を見ない: 崩れる手順でも形が整っていれば通す", () => {
    at(BROKEN_HISTORY, (board, attacker) => {
      const line = "I8 K8 H7 G6 I7 K7 H6 H4 K9".split(" ").map(parseMove);
      expect(isWellFormedLine(board, attacker, line)).toBe(true);
      expect(
        verifyLine(board, attacker, line, engine, AMPLE_MS, AMPLE_COUNTER_FOUR),
      ).toBe(false);
    });
  });

  test("攻め手の後に相手の五の点が残る手順は、形の検査でも通さない", () => {
    // 白 A1〜A4 の四（五の点は A5）を止めずに、黒が K8 を打つ
    at("H8 A1 I8 A2 J8 A3 B15 A4", (board, attacker) => {
      const line = [parseMove("K8")];
      expect(isWellFormedLine(board, attacker, line)).toBe(false);
      expect(
        verifyLine(board, attacker, line, engine, AMPLE_MS, AMPLE_COUNTER_FOUR),
      ).toBe(false);
      // 止めれば通る
      expect(isWellFormedLine(board, attacker, [parseMove("A5")])).toBe(true);
    });
  });

  test("四だけの手順（四追い）は、予算が無くても通す", () => {
    const problem = problems.find((p) => p.mistakes[0]?.kind === "VCF");
    const mistake = problem?.mistakes[0];
    expect(mistake).toBeDefined();
    at(`${problem?.moves} ${mistake?.move}`, (board, attacker) => {
      const line = (mistake?.seq ?? "").split(" ").map(parseMove);
      expect(verifyLine(board, attacker, line, engine, 0)).toBe(true);
    });
  });
});

// 手順の途中で別の手を打った局面（実データ。黒番）。黒 J10 の四を白 K11 が止めると、
// K11 が白の四になる。続きが G10 では、その四が止まっていない
const COUNTER_FOUR_HISTORY = "H8 H9 I10 K9 G7 J9 I9 F6 I8 I7 J8 K8 H10 K7";

describe("verifyLine: 相手の四を残す手順", () => {
  test("攻め手の後に相手の五の点が残る手順は通さない", () => {
    at(COUNTER_FOUR_HISTORY, (board, attacker) => {
      expect(attacker).toBe("black");
      const line = ["J10", "K11", "G10"].map(parseMove);
      expect(
        verifyLine(board, attacker, line, engine, AMPLE_MS, AMPLE_COUNTER_FOUR),
      ).toBe(false);
    });
  });

  test("受けの手が五になる手順は通さない", () => {
    // 白: H9 I9 J9 K9（両端が空いた四）。黒が G9 を止めても、白 L9 で五
    at("H8 H9 I8 I9 A1 J9 C1 K9", (board, attacker) => {
      const line = ["G9", "L9", "J8"].map(parseMove);
      expect(
        verifyLine(board, attacker, line, engine, AMPLE_MS, AMPLE_COUNTER_FOUR),
      ).toBe(false);
    });
  });

  test("findWin が返す手順は、どの攻め手の後にも相手の五の点を残さない", () => {
    at(COUNTER_FOUR_HISTORY, (board, attacker) => {
      const defender = attacker === "black" ? "white" : "black";
      const line = findWin(board, attacker, engine, AMPLE);
      // 手順が出るなら、並べて確かめる（出なければ、それも認めない側で正しい）
      const replay = (index: number): void => {
        const move = line?.[index];
        if (!move) {
          return;
        }
        const color = index % 2 === 0 ? attacker : defender;
        withStone(board, move, color, () => {
          if (index % 2 === 0 && !checkWin(board, move, attacker)) {
            expect(
              fivePoints(board, defender),
              `${index + 1} 手目 ${formatMove(move)} の後`,
            ).toEqual([]);
          }
          replay(index + 1);
        });
      };
      replay(0);
    });
  });
});

describe("findWin", () => {
  test("誤着の後の局面で、攻め手から始まる検査済みの手順を返す", () => {
    const [problem] = problems;
    const mistake = problem?.mistakes[0];
    at(`${problem?.moves} ${mistake?.move}`, (board, attacker) => {
      const line = findWin(board, attacker, engine, AMPLE);
      expect(line).not.toBeNull();
      // 攻め手で終わる（長さが奇数）
      expect((line ?? []).length % 2).toBe(1);
      expect(
        verifyLine(
          board,
          attacker,
          line ?? [],
          engine,
          AMPLE_MS,
          AMPLE_COUNTER_FOUR,
        ),
      ).toBe(true);
    });
  });

  test("探索の手順が反撃の四で崩れる向きでも、検査を通る手順を返す", () => {
    // この局面の元の向きでは、追い詰めの探索が崩れる手順（verifyLine の最初のテスト）
    // しか返さなかった。標準の向きで探すと、検査を通る別の手順が見つかる
    at(BROKEN_HISTORY, (board, attacker) => {
      const line = findWin(board, attacker, engine, AMPLE);
      expect(line).not.toBeNull();
      expect(
        verifyLine(
          board,
          attacker,
          line ?? [],
          engine,
          AMPLE_MS,
          AMPLE_COUNTER_FOUR,
        ),
      ).toBe(true);
    });
  });

  test("勝ちの無い局面（出題局面で正着を打った後）では null", () => {
    const problem = problems.find(
      (p) => p.rightMate[p.right[0] ?? ""] === null,
    );
    expect(problem).toBeDefined();
    at(`${problem?.moves} ${problem?.right[0]}`, (board, attacker) => {
      expect(findWin(board, attacker, engine)).toBeNull();
    });
  });
});

describe("findHintLine（ヒントの探索）", () => {
  test("誤着の後の局面で、攻め手から始まる検査済みの手順を返す（受けは差し替えない）", () => {
    const [problem] = problems;
    const mistake = problem?.mistakes[0];
    at(`${problem?.moves} ${mistake?.move}`, (board, attacker) => {
      const line = findHintLine(board, attacker, engine, {
        ...AMPLE,
        deadlineMs: AMPLE_MS,
      });
      expect(line).not.toBeNull();
      expect((line ?? []).length % 2).toBe(1);
      expect(
        verifyLine(
          board,
          attacker,
          line ?? [],
          engine,
          AMPLE_MS,
          AMPLE_COUNTER_FOUR,
        ),
      ).toBe(true);
    });
  });

  test("WASM の絶対デッドラインは走っている探索も止め、抜けたら解除される", () => {
    const [problem] = problems;
    const mistake = problem?.mistakes[0];
    at(`${problem?.moves} ${mistake?.move}`, (board, attacker) => {
      expect(
        engine.withDeadline(0, () =>
          findWinRaw(board, attacker, engine, AMPLE),
        ),
      ).toBeNull();
      expect(findWinRaw(board, attacker, engine, AMPLE)).not.toBeNull();
    });
  });

  test("期限を過ぎたら、次の候補を始めない（期限 0 なら最初の候補も始めない）", () => {
    const [problem] = problems;
    const mistake = problem?.mistakes[0];
    at(`${problem?.moves} ${mistake?.move}`, (board, attacker) => {
      expect(
        findHintLine(board, attacker, engine, {
          ...EARLY_MATE_HINT_LIMITS,
          deadlineMs: 0,
        }),
      ).toBeNull();
    });
  });

  test("勝ちの無い局面では null を、最悪の待ち時間の内に返す", () => {
    const problem = problems.find(
      (p) => p.rightMate[p.right[0] ?? ""] === null,
    );
    at(`${problem?.moves} ${problem?.right[0]}`, (board, attacker) => {
      const started = performance.now();
      expect(findHintLine(board, attacker, engine)).toBeNull();
      expect(performance.now() - started).toBeLessThan(worstHintMs());
    });
  });
});

// 実際の出題局面（誤着 J6 の後。黒番）。F8 は両ミセ（四三の点が 2 つできる）で、
// 四でも三でもない
const DOUBLE_MISE_HISTORY = "H8 H9 H7 G8 F7 I9 I7 J7 G9 J6";

describe("両ミセからの勝ち", () => {
  test("両ミセのある局面で、検査済みの手順を返す", () => {
    at(DOUBLE_MISE_HISTORY, (board, attacker) => {
      expect(attacker).toBe("black");
      const line = findWin(board, attacker, engine, AMPLE);
      // 攻め手で終わる（長さが奇数）
      expect((line ?? []).length).toBeGreaterThanOrEqual(3);
      expect((line ?? []).length % 2).toBe(1);
      expect(
        verifyLine(
          board,
          attacker,
          line ?? [],
          engine,
          AMPLE_MS,
          AMPLE_COUNTER_FOUR,
        ),
      ).toBe(true);
    });
  });
});

describe("盤の向きに依らない探索", () => {
  // 雲月の誤着の局面。標準の向きに写さずに探すと、向きによって手順が見つかったり
  // 見つからなかったりした。時間切れで結果が揺れないよう、時間の上限は大きく取る
  const HISTORY = "H8 I9 I8 J9 G10 H11 H10 K8 I10 J10";

  /** 棋譜の全座標を、天元を中心に 90 度回す。 */
  const rotated = (moves: string): string =>
    moves
      .split(" ")
      .map((move) => {
        const { row, col } = parseMove(move);
        return formatMove({ row: col, col: 14 - row });
      })
      .join(" ");

  test("回した局面では、回した手順を返す（findWin）", () => {
    const original = at(HISTORY, (board, attacker) =>
      findWin(board, attacker, engine, AMPLE),
    );
    const turned = at(rotated(HISTORY), (board, attacker) =>
      findWin(board, attacker, engine, AMPLE),
    );
    expect(original).not.toBeNull();
    expect(fmt(turned)).toBe(rotated(fmt(original)));
  });
});
