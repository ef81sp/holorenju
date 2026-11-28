/**
 * coach プロファイルの探索上限が有限であることの回帰テスト
 *
 * 2026-07-25 の実プレイで、指導対局の評価が 1 手あたり 10〜35 秒かかりデッドライン
 * 超過で介入が丸ごと破棄されていた。原因は `detectForcedWin` が振り返り既定
 * （VCT が `timeLimit: Infinity`）で走っていたこと。無制限に戻ると「指導が
 * 何も言わなくなる」という気づきにくい壊れ方をするため、ここで固定する。
 */

import { describe, expect, test } from "vitest";

import {
  COACH_FORCED_WIN_LIMITS,
  COACH_PROFILE,
  REVIEW_FORCED_WIN_LIMITS,
} from "./reviewConstants";

/** coach 評価1回の想定上限（デッドライン 8,000ms に収めるための目安）。 */
const COACH_FORCED_WIN_BUDGET_MS = 6_000;

describe("COACH_FORCED_WIN_LIMITS", () => {
  test("VCF・ミセ四追い・VCT のすべてが有限の時間上限を持つ", () => {
    const { vcf, miseVcf, vct } = COACH_FORCED_WIN_LIMITS;
    expect(Number.isFinite(vcf.timeLimit ?? Infinity)).toBe(true);
    expect(Number.isFinite(miseVcf.timeLimit ?? Infinity)).toBe(true);
    expect(Number.isFinite(vct.timeLimit ?? Infinity)).toBe(true);
  });

  test("3工程の合計がデッドラインに収まる範囲に収まっている", () => {
    const { vcf, miseVcf, vct } = COACH_FORCED_WIN_LIMITS;
    const sum =
      (vcf.timeLimit ?? 0) + (miseVcf.timeLimit ?? 0) + (vct.timeLimit ?? 0);
    expect(sum).toBeLessThanOrEqual(COACH_FORCED_WIN_BUDGET_MS);
  });

  test("missedWin の手順マーク用に VCT の分岐収集は残す", () => {
    expect(COACH_FORCED_WIN_LIMITS.vct.collectBranches).toBe(true);
  });

  test("VCT 本体とフォールバックの合計にも有限の上限を持つ", () => {
    expect(COACH_FORCED_WIN_LIMITS.vctTotalBudgetMs).toBe(
      COACH_FORCED_WIN_LIMITS.vct.timeLimit,
    );
  });

  test("振り返り側はフォールバックの合計を縛らない（検出漏れの少なさを優先する）", () => {
    expect(REVIEW_FORCED_WIN_LIMITS.vctTotalBudgetMs).toBeUndefined();
    expect(REVIEW_FORCED_WIN_LIMITS.vct.timeLimit).toBeGreaterThan(
      COACH_FORCED_WIN_LIMITS.vct.timeLimit ?? Infinity,
    );
  });

  test("minimax 側の時間上限は較正値のまま（しきい値の前提を崩さない）", () => {
    expect(COACH_PROFILE.timeLimit).toBe(5_000);
  });
});
