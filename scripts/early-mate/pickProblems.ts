/**
 * 選別を通った問題から、出題する問題を選ぶ（docs/plans/early-mate-more-problems-2026-12-03.md）。
 *
 * 損（出題局面までの各手の評価の損のうち最大）の小さい順に見て、
 * 1. ほぼ同じ形（isNearDuplicate）は、先に採ったほうだけを残す
 * 2. 詰み手数（いちばん短い誤着）ごとの上限 perMate を当てる
 * 3. 珠形ごとに perJushu 問まで
 *
 * 詰み手数の上限を先に当てるので、そこで落ちた問題は珠形の枠を使わない（枠は次の問題が埋める）。
 */
import { shortestMateOf } from "@/logic/earlyMate/earlyMateProblem";

import type { UnbakedProblem } from "../types/earlyMate.ts";

type Problem = Omit<UnbakedProblem, "id">;

export interface PickLimits {
  /** 珠形ごとの上限 */
  perJushu: number;
  /** 詰み手数ごとの上限（書いていない手数は上限なし） */
  perMate: Partial<Record<number, number>>;
}

/** ほぼ同じ形とみなす、石の違い（置いてある石の集合の差）の上限。石 2 個の違い */
const NEAR_STONE_DIFF = 4;

/** 黒白を区別した、置いてある石の集合 */
function stonesOf(moves: string): Set<string> {
  return new Set(moves.split(" ").map((m, i) => `${i % 2}${m}`));
}

/**
 * ほぼ同じ形か: 同じ珠形で、正着と（いちばん短い）誤着が同じで、石の違いが 2 個以内。
 * 盤の向きは揃えてあること（orientProblem.ts）。
 */
export function isNearDuplicate(a: Problem, b: Problem): boolean {
  if (
    a.jushu !== b.jushu ||
    a.right.toSorted().join(" ") !== b.right.toSorted().join(" ") ||
    a.mistakes[0]?.move !== b.mistakes[0]?.move
  ) {
    return false;
  }
  const sa = stonesOf(a.moves);
  const sb = stonesOf(b.moves);
  const diff =
    [...sa].filter((s) => !sb.has(s)).length +
    [...sb].filter((s) => !sa.has(s)).length;
  return diff <= NEAR_STONE_DIFF;
}

export function pickProblems(
  scored: { problem: Problem; loss: number }[],
  limits: PickLimits,
): Problem[] {
  const ordered = scored
    .toSorted(
      (a, b) =>
        a.loss - b.loss || a.problem.moves.localeCompare(b.problem.moves),
    )
    .map((s) => s.problem);
  const distinct: Problem[] = [];
  for (const p of ordered) {
    if (!distinct.some((q) => isNearDuplicate(q, p))) {
      distinct.push(p);
    }
  }
  const byJushu = new Map<string, number>();
  const byMate = new Map<number, number>();
  return distinct
    .filter((p) => {
      const mate = shortestMateOf(p);
      const n = (byMate.get(mate) ?? 0) + 1;
      byMate.set(mate, n);
      return n <= (limits.perMate[mate] ?? Infinity);
    })
    .filter((p) => {
      const n = (byJushu.get(p.jushu) ?? 0) + 1;
      byJushu.set(p.jushu, n);
      return n <= limits.perJushu;
    });
}
