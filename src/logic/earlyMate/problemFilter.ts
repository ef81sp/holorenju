/**
 * 問題の絞り込みと、次に出す問題の選択
 *
 * 純粋関数。記録は取り出す関数を引数で受ける。
 */
import type { EarlyMateProblem } from "@/types/earlyMate";

import { defenseSideOf, shortestMateOf } from "./earlyMateProblem";
import { type EarlyMateRecord, isUntried } from "./earlyMateRecord";

/** 詰みの長さの区分: いちばん短い誤着の詰み手数がこの値以下なら「短い」。 */
export const SHORT_MATE_MAX = 7;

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
 * 次に出す問題を選ぶ。問番号がいまの問題の次に大きい問題で、最後の次は最初に戻る。
 * いまの問題が無ければ最初の問題。候補が無ければ null。
 *
 * @param pool 問番号の順に並んだ候補
 */
export function pickNext(
  pool: EarlyMateProblem[],
  currentId: number | null,
): EarlyMateProblem | null {
  const after =
    currentId === null ? undefined : pool.find((p) => p.id > currentId);
  return after ?? pool[0] ?? null;
}

/** 問題のある珠形を、珠形名の順に問題数つきで返す（「問題を選ぶ」の選択肢）。 */
export function jushuCounts(
  pool: EarlyMateProblem[],
): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const problem of pool) {
    counts.set(problem.jushu, (counts.get(problem.jushu) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));
}
