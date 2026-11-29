/**
 * 対局中のセリフの話し手（docs/coach-mode/08 §4）
 *
 * 指導のセリフはフブキの口調で書かれているので、対局相手がみこでも
 * フブキの顔と名前で出す（ボス指示 2026-11-29）。
 */

import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, test } from "vitest";

import { useDialogStore } from "@/stores/dialogStore";

import { useCpuDialogue } from "./useCpuDialogue";

describe("useCpuDialogue: 話し手", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  test("対局のセリフは対局相手が話す", () => {
    const dialogue = useCpuDialogue();
    dialogue.initCharacter("beginner");
    dialogue.showDialogue("gameStart");
    expect(useDialogStore().currentMessage?.character).toBe("miko");
  });

  test("指導のセリフは、対局相手がみこでもフブキが話す", () => {
    const dialogue = useCpuDialogue();
    dialogue.initCharacter("beginner");
    dialogue.showCoachMessage({ text: "ここは詰みがあるよ。", emotion: 19 });
    const message = useDialogStore().currentMessage;
    expect(message?.character).toBe("fubuki");
    expect(message?.emotion).toBe(19);
  });

  test("指導のセリフの表情は、対局相手の表情を書き換えない", () => {
    const dialogue = useCpuDialogue();
    dialogue.initCharacter("beginner");
    dialogue.showDialogue("gameStart");
    const before = dialogue.currentEmotion.value;
    dialogue.showCoachMessage({ text: "ここは詰みがあるよ。", emotion: 26 });
    expect(dialogue.currentEmotion.value).toBe(before);
  });

  test("指導のセリフで表情を省くと、直前の指導の表情を保つ", () => {
    const dialogue = useCpuDialogue();
    dialogue.initCharacter("beginner");
    dialogue.showCoachMessage({ text: "一つ目。", emotion: 19 });
    dialogue.showCoachMessage({ text: "二つ目。" });
    expect(useDialogStore().currentMessage?.emotion).toBe(19);
  });
});
