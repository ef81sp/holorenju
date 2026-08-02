/**
 * coachGlossary のテスト（docs/coach-mode/07-explanation-views.md 用語パネルの節）
 */

import { describe, expect, test } from "vitest";

import { COACH_GLOSSARY, termsIn } from "./coachGlossary";

describe("termsIn", () => {
  test("テキストに現れる用語を返す", () => {
    const found = termsIn(["そこからは四追いで、相手に受けが無いんだ。"]);
    expect(found).toEqual([{ term: "四追い", text: COACH_GLOSSARY["四追い"] }]);
  });

  test("用語が含まれていなければ何も返さない", () => {
    const found = termsIn(["H8のほうが良かったねぇ。"]);
    expect(found).toEqual([]);
  });

  test("複数のテキストにまたがる用語もすべて検出する", () => {
    const found = termsIn([
      "ここは活三が良かったねぇ。",
      "そこから四三が決まるんだ。",
    ]);
    expect(found.map((g) => g.term)).toEqual(["活三", "四三"]);
  });

  test("上限なしで3個以上でもすべて返す（パネルは受動表示のため）", () => {
    const found = termsIn(["活三から達四、四三まで一気に決まるんだ。"]);
    expect(found.map((g) => g.term)).toEqual(["活三", "達四", "四三"]);
  });

  test("同じ用語が繰り返し呼ばれても毎回返す（1局1回の制限は無い）", () => {
    const texts = ["これはミセ手だよ。"];
    expect(termsIn(texts).map((g) => g.term)).toEqual(["ミセ手"]);
    expect(termsIn(texts).map((g) => g.term)).toEqual(["ミセ手"]);
  });

  test("両ミセの説明を返す", () => {
    const found = termsIn(["両ミセが決め手だよ。"]);
    expect(found.map((g) => g.term)).toEqual(["両ミセ"]);
  });

  test("追い詰めの説明を返す", () => {
    const found = termsIn(["追い詰めで受けが無いんだ。"]);
    expect(found.map((g) => g.term)).toEqual(["追い詰め"]);
  });
});
