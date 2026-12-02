import { describe, expect, it } from "vitest";

import { counterFourOverrunMs } from "../coach/coachEvalLimits";
import {
  EARLY_MATE_LIMITS,
  worstFindWinFromMs,
  worstFindWinMs,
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
    // 第 2 段の最初の探索（答え合わせの間に先読みする）:
    //   四追い 300 + 追い詰め 2×2000 + 両ミセ 2×300 + ミセ手からの四追い 500
    //   + 検査 5 本 ×(600 + 1150)
    //   = 14,150。これに受けの差し替え 17,400
    expect(worstFindWinMs()).toBe(31_550);
  });
});
