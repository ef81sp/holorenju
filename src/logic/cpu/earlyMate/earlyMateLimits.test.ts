import { describe, expect, it } from "vitest";

import { DIFFICULTY_PARAMS } from "@/types/cpu";

import { counterFourOverrunMs } from "../coach/coachEvalLimits";
import {
  EARLY_MATE_HINT_LIMITS,
  EARLY_MATE_LIMITS,
  EARLY_MATE_REPLY,
  worstFindWinFromMs,
  worstHintMs,
} from "./earlyMateLimits";

describe("序盤即詰み問題の探索の上限", () => {
  it("深さとノード数は採掘時の値（四追い 16・追い詰め 6・50 万ノード）", () => {
    expect(EARLY_MATE_LIMITS.vcf).toMatchObject({
      maxDepth: 16,
      maxNodes: 500_000,
    });
    expect(EARLY_MATE_LIMITS.vct).toMatchObject({
      maxDepth: 6,
      maxNodes: 500_000,
    });
  });

  it("どの探索にも時間の上限がある", () => {
    const { vcf, vct, vcfFrom, vctFrom } = EARLY_MATE_LIMITS;
    for (const options of [vcf, vct, vcfFrom, vctFrom]) {
      expect(options.timeLimit).toBeGreaterThan(0);
    }
  });

  // 待ち時間の見積もりを数字で固定する。指導対局側の反撃の四の上限
  // （coachEvalLimits.ts）が配り直されると、ここが変わって気付ける。
  it("最悪の待ち時間", () => {
    expect(counterFourOverrunMs()).toBe(1_150);
    // 利用者の 1 手の判定:
    //   初手指定の四追い 300 + 追い詰め 1200
    //   + 両ミセの受け 2 点ぶんの四追い 2×300 + ミセ手からの四追い 500
    //   + 検査 4 本（追い詰め・両ミセ 2 本・ミセ手からの四追い）×(600 + 1150)
    //   + 受けの差し替え 17,400（予算 1500 + 局面全体の探索 1 回 14,150 + 検査 1750）
    expect(worstFindWinFromMs()).toBe(27_000);
  });
});

describe("ヒントの探索の上限", () => {
  it("全体の期限があり、受けの差し替えはしない前提で、最悪の待ち時間は 5 秒以下", () => {
    expect(EARLY_MATE_HINT_LIMITS.deadlineMs).toBeGreaterThan(0);
    // 期限 1500 + 候補 1 本の上限（追い詰め 1000 + 検査 300 + 反撃の四の検査の超過 1150）
    expect(worstHintMs()).toBe(3_950);
    expect(worstHintMs()).toBeLessThanOrEqual(5_000);
  });

  it("深さとノード数は焼き込みと同じ", () => {
    expect(EARLY_MATE_HINT_LIMITS.vcf.maxDepth).toBe(
      EARLY_MATE_LIMITS.vcf.maxDepth,
    );
    expect(EARLY_MATE_HINT_LIMITS.vct.maxDepth).toBe(
      EARLY_MATE_LIMITS.vct.maxDepth,
    );
  });
});

describe("CPU の受けの探索", () => {
  it("hard の深さ・ノード数・評価設定のまま、時間の上限だけ 3 秒に絞る", () => {
    const { hard } = DIFFICULTY_PARAMS;
    expect(EARLY_MATE_REPLY).toEqual({
      depth: hard.depth,
      timeLimitMs: 3_000,
      maxNodes: hard.maxNodes,
      evaluationOptions: hard.evaluationOptions,
    });
  });
});
