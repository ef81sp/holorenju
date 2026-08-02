/**
 * coachGlossary のテスト（docs/coach-mode/07 用語グロスの節）
 */

import { describe, expect, test } from "vitest";

import { COACH_GLOSSARY, glossFor } from "./coachGlossary";

describe("glossFor", () => {
  test("初出の用語だけグロスを返す", () => {
    const found = glossFor(
      ["そこからは四追いで、相手に受けが無いんだ。"],
      new Set(),
    );
    expect(found).toEqual([{ term: "四追い", text: COACH_GLOSSARY["四追い"] }]);
  });

  test("既にグロス済みの用語は返さない", () => {
    const found = glossFor(
      ["そこからは四追いで、相手に受けが無いんだ。"],
      new Set(["四追い"]),
    );
    expect(found).toEqual([]);
  });

  test("用語が含まれていなければ何も返さない", () => {
    const found = glossFor(["H8のほうが良かったねぇ。"], new Set());
    expect(found).toEqual([]);
  });

  test("複数のテキストにまたがる用語も検出する", () => {
    const found = glossFor(
      ["ここは活三が良かったねぇ。", "そこから四三が決まるんだ。"],
      new Set(),
    );
    expect(found.map((g) => g.term)).toEqual(["活三", "四三"]);
  });

  test("3個以上重なっても定義順で先頭2個まで", () => {
    const found = glossFor(
      ["活三から達四、四三まで一気に決まるんだ。"],
      new Set(),
    );
    expect(found.map((g) => g.term)).toEqual(["活三", "達四"]);
  });

  test("攻め手が1つだけのときはミセ手の説明を返す", () => {
    const found = glossFor(["これはミセ手だよ。"], new Set());
    expect(found).toEqual([{ term: "ミセ手", text: COACH_GLOSSARY["ミセ手"] }]);
  });

  test("両ミセの説明を返す", () => {
    const found = glossFor(["両ミセが決め手だよ。"], new Set());
    expect(found.map((g) => g.term)).toEqual(["両ミセ"]);
  });

  test("追い詰めの説明を返す", () => {
    const found = glossFor(["追い詰めで受けが無いんだ。"], new Set());
    expect(found.map((g) => g.term)).toEqual(["追い詰め"]);
  });
});
