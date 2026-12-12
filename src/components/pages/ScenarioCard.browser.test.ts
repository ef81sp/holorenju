/**
 * シナリオカードの説明文の収まり
 *
 * カードの高さは固定。説明文がはみ出すときは字を縮めて収め、
 * 収まっているときは元の大きさのままにする。
 */
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-vue";
import { page } from "vitest/browser";

// 大きさの変数（--size-*）は全体のスタイルにある
import "@/style.css";

import ScenarioCard from "./ScenarioCard.vue";

/**
 * 一覧での 1 枚の幅（3 列に並べたときの実測 228）。画面に合わせて伸縮する単位で与える。
 * ScenarioListPage の列数やすき間を変えたら、ここも測り直す
 */
const CARD_WIDTH = "calc(var(--size-180) + var(--size-48))";

const containers: HTMLElement[] = [];

/** 描画の後に走る収まりの調整を待つ */
const settle = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

function cleanup(): void {
  for (const container of containers.splice(0)) {
    container.remove();
  }
}

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.textSize;
});

async function mount(
  description: string,
  textSize: "normal" | "large",
  title = "負けないために",
): Promise<HTMLElement> {
  // 字数と行数の関係は画面の大きさで変わる。実際の画面と同じ大きさで測る
  await page.viewport(960, 540);
  document.documentElement.dataset.textSize = textSize;
  // 前のカードが残っていると横に並んで幅が狭まる
  cleanup();
  const container = document.createElement("div");
  container.style.cssText = `width: ${CARD_WIDTH};`;
  document.body.append(container);
  containers.push(container);
  render(ScenarioCard, {
    container,
    props: { id: "s", title, description, scenarioIndex: 3 },
  });
  const el = container.querySelector<HTMLElement>(".card-description");
  if (!el) {
    throw new Error("説明文が無い");
  }
  await settle();
  return el;
}

const fontSize = (el: HTMLElement): number =>
  parseFloat(getComputedStyle(el).fontSize);
const overflows = (el: HTMLElement): boolean =>
  el.scrollHeight > el.clientHeight;

/** 実際のシナリオの題と説明文 */
const scenarioIndex = (await (await fetch("/scenarios/index.json")).json()) as {
  difficulties: Record<
    string,
    { scenarios: { title: string; description: string }[] }
  >;
};
const scenarios = Object.values(scenarioIndex.difficulties).flatMap(
  (difficulty) => difficulty.scenarios,
);

const SHORT = "相手の攻撃の防ぎ方を学びます";
const LONG = "相手の攻撃を防ぐ方法を学び、すぐに負けないようになりましょう";

describe("ScenarioCard の説明文", () => {
  it.each(["normal", "large"] as const)(
    "短い説明文は縮めない（文字サイズ %s）",
    async (textSize) => {
      const short = await mount(SHORT, textSize);
      const base = fontSize(short);
      expect(overflows(short)).toBe(false);
      // 縮めていなければ、1 文字の説明文と同じ大きさ
      const one = await mount("あ", textSize);
      expect(base).toBe(fontSize(one));
    },
  );

  it.each(["normal", "large"] as const)(
    "長い説明文もはみ出さない（文字サイズ %s）",
    async (textSize) => {
      const long = await mount(LONG, textSize);
      expect(overflows(long)).toBe(false);
    },
  );

  it("文字サイズ「大」で長い説明文は元より小さくなる", async () => {
    const shrunk = fontSize(await mount(LONG, "large"));
    const base = fontSize(await mount("あ", "large"));
    expect(shrunk).toBeLessThan(base);
  });

  it("文字サイズの設定を切り替えたら測り直す", async () => {
    const long = await mount(LONG, "normal");
    expect(long.style.getPropertyValue("--fit-text-scale")).toBe("");

    document.documentElement.dataset.textSize = "large";
    await settle();
    expect(long.style.getPropertyValue("--fit-text-scale")).not.toBe("");
    expect(overflows(long)).toBe(false);

    document.documentElement.dataset.textSize = "normal";
    await settle();
    expect(long.style.getPropertyValue("--fit-text-scale")).toBe("");
  });

  // 説明文は短く書く。字の縮小は保険で、ふだんの文字サイズでは働かせない
  it.each(scenarios)(
    "実際の説明文は標準で縮めずに収まり、大でもはみ出さない: $title",
    async ({ title, description }) => {
      const normal = await mount(description, "normal", title);
      expect(overflows(normal)).toBe(false);
      expect(normal.style.getPropertyValue("--fit-text-scale")).toBe("");

      const large = await mount(description, "large", title);
      expect(overflows(large)).toBe(false);
    },
  );
});
