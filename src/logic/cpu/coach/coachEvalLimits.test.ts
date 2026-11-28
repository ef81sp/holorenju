/**
 * 指導対局の評価の時間上限（docs/coach-mode/08 §3.4）
 *
 * 上限が締切を超えると「指導が何も言わなくなる」という気づきにくい壊れ方をする
 * （2026-07-25 の実プレイで、評価が 10〜35 秒かかり介入が丸ごと破棄されていた）。
 */

import { describe, expect, test } from "vitest";

import {
  COACH_DEADLINE_MS,
  COACH_DEFENSE_BUDGET_MS,
  COACH_OWN_WIN_LIMITS,
  defenseShareMs,
  COACH_PLAYED_WIN_LIMITS,
  COACH_WIN_TREE_LIMITS,
  isInconclusive,
  worstCaseMs,
} from "./coachEvalLimits";

describe("指導対局の評価の時間上限", () => {
  test("評価 1 回の最悪の和が締切より短い", () => {
    expect(Number.isFinite(worstCaseMs())).toBe(true);
    expect(worstCaseMs()).toBeLessThan(COACH_DEADLINE_MS);
  });

  test("自分の詰みの検出は、3 工程すべてと追い詰めの合計に有限の上限を持つ", () => {
    const { vcf, miseVcf, vct, vctTotalBudgetMs } = COACH_OWN_WIN_LIMITS;
    for (const limit of [
      vcf.timeLimit,
      miseVcf.timeLimit,
      vct.timeLimit,
      vctTotalBudgetMs,
    ]) {
      expect(Number.isFinite(limit ?? Infinity)).toBe(true);
    }
  });

  test("追い詰めの検出は分岐を集めず、詰み木は確定した初手に対して別に取る", () => {
    expect(COACH_OWN_WIN_LIMITS.vct.collectBranches).toBe(false);
    expect(COACH_WIN_TREE_LIMITS.collectBranches).toBe(true);
    expect(Number.isFinite(COACH_WIN_TREE_LIMITS.timeLimit ?? Infinity)).toBe(
      true,
    );
  });

  test("実手が追い詰めかの検査は、検出と同じノード上限で 1 秒は読む（打ち切りは誤った介入になる）", () => {
    const { vct } = COACH_PLAYED_WIN_LIMITS;
    expect(vct.timeLimit).toBeGreaterThanOrEqual(1_000);
    expect(vct.maxNodes).toBe(COACH_OWN_WIN_LIMITS.vct.maxNodes);
  });

  test("検査にかかった時間が追い詰めの持ち時間に届いていたら、読み切れなかったとみなす", () => {
    expect(isInconclusive(95, 100)).toBe(true);
    expect(isInconclusive(100, 100)).toBe(true);
    expect(isInconclusive(20, 100)).toBe(false);
  });

  test("受けの検査は先頭の候補に予算の半分を配る", () => {
    expect(defenseShareMs(0, 6)).toBe(COACH_DEFENSE_BUDGET_MS / 2);
  });

  test("受けの検査の配分の合計は予算を超えない", () => {
    for (const count of [1, 2, 3, 6]) {
      let sum = 0;
      for (let i = 0; i < count; i++) {
        sum += defenseShareMs(i, count);
      }
      expect(sum).toBeLessThanOrEqual(COACH_DEFENSE_BUDGET_MS);
    }
  });
});
