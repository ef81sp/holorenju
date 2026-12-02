/**
 * 問題から導ける属性
 */
import type { EarlyMateProblem } from "@/types/earlyMate";

/** 受ける側（出題局面の手番）。棋譜は黒白交互なので手数の偶奇で決まる。 */
export function defenseSideOf(problem: EarlyMateProblem): "black" | "white" {
  return problem.moves.split(" ").length % 2 === 0 ? "black" : "white";
}

/** 攻める側（第 2 段で利用者が持つ側）。 */
export function attackSideOf(problem: EarlyMateProblem): "black" | "white" {
  return defenseSideOf(problem) === "black" ? "white" : "black";
}

/** いちばん短い誤着の詰み手数。 */
export function shortestMateOf(problem: EarlyMateProblem): number {
  return Math.min(...problem.mistakes.map((m) => m.mate));
}
