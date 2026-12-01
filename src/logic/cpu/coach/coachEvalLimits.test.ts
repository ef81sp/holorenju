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
  COACH_MIN_LOSS_CHECK_MS,
  COACH_NORI_BUDGET_MS,
  COACH_OPPONENT_SEARCH_MS,
  COACH_OWN_WIN_LIMITS,
  defenseCheckOptionsFor,
  defenseVctOptionsFor,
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

  test("受けの検査の最小の時間では、探索 1 回の持ち時間が 1ms 以上になる", () => {
    const { vcfOptions } = defenseCheckOptionsFor(COACH_MIN_LOSS_CHECK_MS);
    expect(vcfOptions?.timeLimit).toBeGreaterThanOrEqual(1);
    expect(
      defenseVctOptionsFor(COACH_MIN_LOSS_CHECK_MS).timeLimit,
    ).toBeGreaterThanOrEqual(1);
  });

  test("ノリ手の検査は、手順 4 の探索の代わりに走るので、それより長くしない", () => {
    expect(COACH_NORI_BUDGET_MS).toBeLessThanOrEqual(COACH_OPPONENT_SEARCH_MS);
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
    expect(defenseShareMs(0, 6, COACH_DEFENSE_BUDGET_MS)).toBe(
      COACH_DEFENSE_BUDGET_MS / 2,
    );
  });

  test("候補が 1 つなら予算をすべて配る", () => {
    expect(defenseShareMs(0, 1, COACH_DEFENSE_BUDGET_MS)).toBe(
      COACH_DEFENSE_BUDGET_MS,
    );
  });

  test("2 つ目以降は、その時点の残りを残りの候補で等分する", () => {
    expect(defenseShareMs(1, 6, 1_000)).toBe(200);
    expect(defenseShareMs(5, 6, 300)).toBe(300);
    expect(defenseShareMs(3, 6, -10)).toBe(0);
  });

  test("前の候補が早く終われば、使い残しが後ろの候補に回る", () => {
    const usedUp = defenseShareMs(1, 6, COACH_DEFENSE_BUDGET_MS / 2);
    const leftOver = defenseShareMs(1, 6, COACH_DEFENSE_BUDGET_MS - 10);
    expect(leftOver).toBeGreaterThan(usedUp);
  });

  test("配分どおりに使い切っても、合計は予算を超えない", () => {
    for (const count of [1, 2, 3, 6]) {
      let remaining = COACH_DEFENSE_BUDGET_MS;
      for (let i = 0; i < count; i++) {
        remaining -= defenseShareMs(i, count, remaining);
      }
      expect(remaining).toBeGreaterThanOrEqual(-1e-6);
    }
  });
});
