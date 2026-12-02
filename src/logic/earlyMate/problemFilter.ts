/**
 * 問題の絞り込みとランダム出題
 *
 * 純粋関数。記録は取り出す関数を、乱数は生成する関数を引数で受ける。
 */
import type { EarlyMateProblem } from "@/types/earlyMate";

import { defenseSideOf, shortestMateOf } from "./earlyMateProblem";
import { type EarlyMateRecord, isUntried } from "./earlyMateRecord";

/** 詰みの長さの区分: いちばん短い誤着の詰み手数がこの値以下なら「短い」。 */
export const SHORT_MATE_MAX = 9;

export type ProgressFilter =
  | "all"
  /** 未挑戦のみ（受けも詰みも記録が無い） */
  | "untried"
  /** 受けが未正解のみ */
  | "defenseUnsolved"
  /** 詰みが未達成のみ */
  | "mateUnsolved";

export interface ProblemFilter {
  jushu: string | null;
  /** 受ける側 */
  side: "black" | "white" | null;
  mate: "short" | "long" | null;
  shape: EarlyMateProblem["shape"] | null;
  progress: ProgressFilter;
}

export const NO_FILTER: ProblemFilter = Object.freeze({
  jushu: null,
  side: null,
  mate: null,
  shape: null,
  progress: "all",
});

function matchesProgress(
  record: EarlyMateRecord,
  progress: ProgressFilter,
): boolean {
  switch (progress) {
    case "all":
      return true;
    case "untried":
      return isUntried(record);
    case "defenseUnsolved":
      return record.defenseRight === 0;
    case "mateUnsolved":
      return record.mateSolved === 0;
    default: {
      const exhaustive: never = progress;
      return exhaustive;
    }
  }
}

export function filterProblems(
  problems: EarlyMateProblem[],
  filter: ProblemFilter,
  recordOf: (problem: EarlyMateProblem) => EarlyMateRecord,
): EarlyMateProblem[] {
  return problems.filter((p) => {
    if (filter.jushu !== null && p.jushu !== filter.jushu) {
      return false;
    }
    if (filter.side !== null && defenseSideOf(p) !== filter.side) {
      return false;
    }
    if (filter.mate !== null) {
      const short = shortestMateOf(p) <= SHORT_MATE_MAX;
      if (short !== (filter.mate === "short")) {
        return false;
      }
    }
    if (filter.shape !== null && p.shape !== filter.shape) {
      return false;
    }
    return matchesProgress(recordOf(p), filter.progress);
  });
}

/**
 * いまの問題を除いた中から 1 問選ぶ。候補が無ければ null。
 *
 * @param random [0, 1) の乱数を返す関数
 */
export function pickRandom(
  pool: EarlyMateProblem[],
  currentId: number | null,
  random: () => number,
): EarlyMateProblem | null {
  const rest = pool.filter((p) => p.id !== currentId);
  return rest[Math.floor(random() * rest.length)] ?? null;
}
