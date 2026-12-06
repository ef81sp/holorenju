import { type EvaluationOptions, PATTERN_SCORES } from "@/logic/cpu/evaluation";
import { DIFFICULTY_PARAMS } from "@/types/cpu";

/**
 * 序盤即詰み問題の探索の上限
 *
 * 深さとノード数は、問題を採掘したときの値（scripts/lib/forcedWinCheck.ts の
 * VCF 深さ 16・50 万ノード、VCT 深さ 6・50 万ノード）に合わせる。採掘はノード数
 * だけで打ち切ったが、画面では待ち時間に上限が要るので、時間の上限も置く。
 */
import type {
  MiseVCFSearchOptions,
  VCFSearchOptions,
  VCTSearchOptions,
} from "../search/types";

import {
  type CounterFourSearchLimits,
  counterFourOverrunMs,
} from "../coach/coachEvalLimits";

const NODE_CAP = 500_000;

export interface EarlyMateLimits {
  /** 四追い */
  vcf: VCFSearchOptions;
  /** 追い詰め（局面全体。厳しい側・通常の側の両方に使う） */
  vct: VCTSearchOptions;
  /** ミセ手からの四追い */
  miseVcf: MiseVCFSearchOptions;
  /** 手順の検査（反撃の四で崩れないか）の予算。手順 1 本あたり（ms） */
  verifyMs: number;
  /**
   * 手順の検査で、反撃の四 1 つごとに走らせる内側の探索の上限。無ければ指導対局と
   * 同じ値（`COACH_COUNTER_FOUR_SEARCH_LIMITS`）。時間上限の無い値を渡すと、
   * `worstHintMs` が Infinity になり、ヒントの探索の絶対デッドラインが外れる
   */
  counterFour?: CounterFourSearchLimits;
  /**
   * 受けを、いちばん長く粘れる手に差し替える処理の予算。手順 1 本あたり（ms）。
   * 過ぎたら、残りの受けは探索が返したままにする
   */
  prolongMs: number;
  /**
   * 局面全体の探索（`findWinRaw`）の全体の期限（ms、探索の始めから）。候補を始める
   * 前に見て、過ぎていれば打ち切る（始めた候補は止められない）。無ければ期限なし
   */
  deadlineMs?: number;
}

export const EARLY_MATE_LIMITS: EarlyMateLimits = {
  vcf: { maxDepth: 16, timeLimit: 300, maxNodes: NODE_CAP },
  vct: { maxDepth: 6, timeLimit: 2_000, maxNodes: NODE_CAP },
  miseVcf: {
    vcfOptions: { maxDepth: 12, timeLimit: 300, maxNodes: NODE_CAP },
    timeLimit: 500,
  },
  verifyMs: 600,
  prolongMs: 1_500,
};

/**
 * ヒントの探索（`findHintLine`）の上限。利用者が待つので、全体の期限を置き、
 * 受けの差し替えはしない。深さとノード数は焼き込みと同じ。
 */
export const EARLY_MATE_HINT_LIMITS: EarlyMateLimits = {
  ...EARLY_MATE_LIMITS,
  vct: { ...EARLY_MATE_LIMITS.vct, timeLimit: 1_000 },
  verifyMs: 300,
  deadlineMs: 1_500,
};

/**
 * ヒントの探索の、最悪の待ち時間（ms）。期限の直前に始めた候補 1 本が走り切る:
 * 期限 + いちばん重い候補（探索 + 検査 1 回）。検査は予算を超えて走りうる
 * （`counterFourOverrunMs`）。
 *
 * ミセ手からの四追いは、内側の四追いごとに時間上限を使い、全体の上限が無い。そのため
 * `findHintLine` はこの値を WASM の絶対デッドラインとしても立て、走っている探索を
 * ここで止める。数えていないのは、両ミセの列挙（脅威分類の WASM での盤の走査）と、
 * 打ち切られた後の TypeScript 側の後始末だけ。
 */
export function worstHintMs(
  limits: EarlyMateLimits = EARLY_MATE_HINT_LIMITS,
): number {
  const heaviestSearch = Math.max(
    limits.vcf.timeLimit ?? 0,
    limits.vct.timeLimit ?? 0,
    limits.miseVcf.timeLimit ?? 0,
  );
  return (
    (limits.deadlineMs ?? 0) +
    heaviestSearch +
    limits.verifyMs +
    counterFourOverrunMs(limits.counterFour)
  );
}

/**
 * 第 2 段の CPU（受け側）の手の探索。hard の深さ・ノード数・評価設定のまま、時間の
 * 上限だけを絞る（hard の 10 秒は対局向けで、1 手ごとに待たせるには長い）。対局
 * CPU の序盤ブックは通さない（受けは利用者の手を咎めるためのもので、ブックは要らない）。
 */
export const EARLY_MATE_REPLY: {
  depth: number;
  timeLimitMs: number;
  maxNodes: number;
  evaluationOptions: EvaluationOptions;
  /**
   * CPU が負けと読んだとき、受けをいちばん粘る手に差し替える処理（`prolongLostReply`）
   * にかける時間の上限（ms）。探索の時間に足される
   */
  prolongMs: number;
} = {
  depth: DIFFICULTY_PARAMS.hard.depth,
  timeLimitMs: 3_000,
  maxNodes: DIFFICULTY_PARAMS.hard.maxNodes,
  evaluationOptions: DIFFICULTY_PARAMS.hard.evaluationOptions,
  prolongMs: 2_000,
};

/**
 * 探索の評価値が「負け（相手の詰み）」を表すか。探索は五を FIVE、追い詰めの検出を
 * FIVE - 1 で返す（`zig/src/minimax.zig`）。
 */
export function isLostScore(score: number): boolean {
  return score <= -(PATTERN_SCORES.FIVE - 1);
}

/**
 * 両ミセで試す受けの点の数の上限（四三の点は 2 つ。3 つ以上できることは稀なので、
 * 先頭の 2 つだけを試す）。
 */
export const DOUBLE_MISE_REPLIES = 2;
