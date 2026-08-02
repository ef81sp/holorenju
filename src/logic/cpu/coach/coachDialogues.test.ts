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

  test("形を名指しできない詰み筋（手順の入口）は従来どおり詰み種別で褒める", () => {
    const message = buildPraiseMessage("fubuki", {
      kind: "forcedWin",
      winType: "vcf",
    });
    expect(message.text).toContain("四追い");
  });

  test("四三そのものを打ったときは「四三ができた」「このまま勝ち」で褒める", () => {
    // 2026-08-02 ボス指摘: 四三を打った瞬間に「四追いに入った」は滑稽。
    // 四三は原則勝ちなので、形ができたこと＋勝勢で伝える。
    const message = buildPraiseMessage("fubuki", {
      kind: "forcedWin",
      winType: "vcf",
      shape: "四三",
    });
    expect(message.text).toBe("いいねぇ、四三ができたよ！このまま勝ちだねぇ。");
  });

  test("達四そのものを打ったときは「達四だね」で褒める", () => {
    const message = buildPraiseMessage("fubuki", {
      kind: "forcedWin",
      winType: "vcf",
      shape: "達四",
    });
    expect(message.text).toBe("達四だね！もう止められないよ。");
  });
});
