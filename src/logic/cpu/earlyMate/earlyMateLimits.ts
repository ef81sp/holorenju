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

import { counterFourOverrunMs } from "../coach/coachEvalLimits";

const NODE_CAP = 500_000;

export interface EarlyMateLimits {
  /** 四追い */
  vcf: VCFSearchOptions;
  /** 追い詰め（局面全体。厳しい側・通常の側の両方に使う） */
  vct: VCTSearchOptions;
  /** 四追い（初手を指定） */
  vcfFrom: VCFSearchOptions;
  /** 追い詰め（初手を指定） */
  vctFrom: VCTSearchOptions;
  /** ミセ手からの四追い */
  miseVcf: MiseVCFSearchOptions;
  /** 手順の検査（反撃の四で崩れないか）の予算。手順 1 本あたり（ms） */
  verifyMs: number;
  /**
   * 受けを、いちばん長く粘れる手に差し替える処理の予算。手順 1 本あたり（ms）。
   * 過ぎたら、残りの受けは探索が返したままにする
   */
  prolongMs: number;
}

export const EARLY_MATE_LIMITS: EarlyMateLimits = {
  vcf: { maxDepth: 16, timeLimit: 300, maxNodes: NODE_CAP },
  vct: { maxDepth: 6, timeLimit: 2_000, maxNodes: NODE_CAP },
  vcfFrom: { maxDepth: 16, timeLimit: 300, maxNodes: NODE_CAP },
  // 利用者の別手順は採掘時の手順より長いことがあるので、少し深く読む
  vctFrom: { maxDepth: 8, timeLimit: 1_200, maxNodes: NODE_CAP },
  miseVcf: {
    vcfOptions: { maxDepth: 12, timeLimit: 300, maxNodes: NODE_CAP },
    timeLimit: 500,
  },
  verifyMs: 600,
  prolongMs: 1_500,
};

/**
 * 両ミセで試す受けの点の数の上限（四三の点は 2 つ。3 つ以上できることは稀なので、
 * 先頭の 2 つだけを試す）。
 */
export const DOUBLE_MISE_REPLIES = 2;

/** 両ミセ（受けの点ごとの四追い）と、ミセ手からの四追いの探索時間の上限（ms）。 */
function miseSearchMs(limits: EarlyMateLimits): number {
  return (
    DOUBLE_MISE_REPLIES * (limits.vcf.timeLimit ?? 0) +
    (limits.miseVcf.timeLimit ?? 0)
  );
}

/**
 * 利用者の 1 手の判定（`findWinFrom` 1 回）の、最悪の待ち時間（ms）。
 *
 * 検査が時間を使うのは追い詰めの手順だけ（四追いの手順は全手が四で、反撃の四の
 * 検査が走らない）。検査は予算を超えて走りうる（`counterFourOverrunMs`。指導対局側の
 * 上限から求めるので、そちらを配り直すとここも変わる）。探索の前の盤の走査は
 * 数えていない。
 */
export function worstFindWinFromMs(
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): number {
  return (
    (limits.vcfFrom.timeLimit ?? 0) +
    (limits.vctFrom.timeLimit ?? 0) +
    miseSearchMs(limits) +
    // 検査が時間を使う手順: 追い詰め、両ミセ（受けの点ごと）、ミセ手からの四追い
    (2 + DOUBLE_MISE_REPLIES) * (limits.verifyMs + counterFourOverrunMs()) +
    worstProlongMs(limits)
  );
}

/**
 * 受けの差し替え（`prolongDefense`）の、最悪の待ち時間（ms）。予算の切れ目で始めた
 * 探索 1 回が走り切り、差し替えた手順をもう 1 度検査する。
 */
function worstProlongMs(limits: EarlyMateLimits): number {
  return (
    limits.prolongMs +
    worstSearchMs(limits) +
    limits.verifyMs +
    counterFourOverrunMs()
  );
}

/** 第 2 段の最初の局面の探索（`findWin` 1 回）の、最悪の待ち時間（ms）。 */
export function worstFindWinMs(
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): number {
  return worstSearchMs(limits) + worstProlongMs(limits);
}

/** 局面全体の探索 1 回（受けの差し替えを除く）の、最悪の待ち時間（ms）。 */
function worstSearchMs(limits: EarlyMateLimits): number {
  // 四追い・厳しい側の追い詰め・通常の側の追い詰め。検査が時間を使うのは、
  // 追い詰めの手順 2 本だけ
  return (
    (limits.vcf.timeLimit ?? 0) +
    2 * (limits.vct.timeLimit ?? 0) +
    miseSearchMs(limits) +
    // 検査が時間を使う手順: 追い詰め 2 本、両ミセ（受けの点ごと）、ミセ手からの四追い
    (3 + DOUBLE_MISE_REPLIES) * (limits.verifyMs + counterFourOverrunMs())
  );
}
