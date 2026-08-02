/**
 * coachDialogues の純関数テスト（buildPraiseMessage など）
 */

import { describe, expect, test } from "vitest";

import { buildPraiseMessage } from "./coachDialogues";

describe("buildPraiseMessage", () => {
  test("形を名指しできるときは、何が良かったのか（形）を文言に含める", () => {
    // 2026-08-02 ボス指摘: 「そうそう、その手だよ！ばっちりだねぇ。」だけでは
    // 何が良かったのか学べない。作った形を名指しして褒める。
    const message = buildPraiseMessage("fubuki", {
      kind: "bestMove",
      shape: "活三",
    });
    expect(message.text).toContain("活三");
  });

  test("形が無いときは従来の文言のまま", () => {
    const message = buildPraiseMessage("fubuki", { kind: "bestMove" });
    expect(message.text).toBe("うん、いい手だねぇ。");
  });

  test("詰み筋に入ったときは形の有無に関わらず forcedWin の文言", () => {
    const message = buildPraiseMessage("fubuki", {
      kind: "forcedWin",
      winType: "vcf",
    });
    expect(message.text).toContain("四追い");
  });
});
