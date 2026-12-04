/**
 * メニューのフブキの出し分け
 *
 * フブキは同時に 1 人だけ出す。ふだんは「学習」に顔を出し、「問題」にホバー／
 * フォーカスしたら「問題」の側へ移り、外すと戻る。
 */
import { createPinia, setActivePinia } from "pinia";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-vue";
import { page, userEvent } from "vitest/browser";

import { useAppStore } from "@/stores/appStore";
// 大きさの変数（--size-*）は全体のスタイルにある。読み込まないとボタンの大きさが 0 になる
import "@/style.css";

import MenuPage from "./MenuPage.vue";

/** マスコットが下へずれている量（自分の高さに対する %）。大きいほど隠れている。 */
function sunk(buttonClass: string): number {
  const mascot = document.querySelector<HTMLElement>(
    `.${buttonClass} .button-mascot`,
  );
  if (!mascot) {
    throw new Error(`マスコットが無い: ${buttonClass}`);
  }
  const { m42 } = new DOMMatrix(getComputedStyle(mascot).transform);
  // 変形を除いた高さで割る（offsetHeight は変形の影響を受けない）
  return Math.round((m42 / mascot.offsetHeight) * 100);
}
const training = (): number => sunk("menu-button--training");
const problem = (): number => sunk("menu-button--problem");

/** 顔を出しているときのずれ（%）の上限と、隠れているときの下限。 */
const SHOWN_MAX = 50;
const HIDDEN_MIN = 100;

describe("MenuPage のフブキ", () => {
  async function mount(): Promise<ReturnType<typeof createPinia>> {
    const pinia = createPinia();
    setActivePinia(pinia);
    // メニューは親の大きさいっぱいに広がる。実際の画面と同じ 960×540 の枠に入れる
    const container = document.createElement("div");
    container.style.cssText =
      "position: relative; width: 960px; height: 540px;";
    document.body.append(container);
    await render(MenuPage, { container, global: { plugins: [pinia] } });
    return pinia;
  }

  it("ふだんは「学習」に顔を出し、「問題」の側は隠れている", async () => {
    await mount();
    await expect.poll(training).toBeLessThanOrEqual(SHOWN_MAX);
    expect(problem()).toBeGreaterThanOrEqual(HIDDEN_MIN);
  });

  it("「問題」にホバーすると「問題」の側へ移り、外すと「学習」に戻る", async () => {
    await mount();
    const button = page.getByRole("button", { name: "問題" });
    await userEvent.hover(button);
    await expect.poll(problem).toBeLessThanOrEqual(SHOWN_MAX);
    await expect.poll(training).toBeGreaterThanOrEqual(HIDDEN_MIN);

    // ポインタを別のボタンへ移す（unhover は、テストの枠の中ではポインタを外へ動かさない）
    await userEvent.hover(page.getByRole("button", { name: "ホロメン対戦" }));
    await expect.poll(training).toBeLessThanOrEqual(SHOWN_MAX);
    await expect.poll(problem).toBeGreaterThanOrEqual(HIDDEN_MIN);
  });

  it("キーボードで「問題」にフォーカスしても「問題」の側へ移る", async () => {
    await mount();
    // 「問題」は「学習」の左（1 つ前）にある
    document.querySelector<HTMLElement>(".menu-button--training")?.focus();
    await userEvent.tab({ shift: true });
    expect(document.activeElement?.className).toContain("menu-button--problem");
    await expect.poll(problem).toBeLessThanOrEqual(SHOWN_MAX);
    await expect.poll(training).toBeGreaterThanOrEqual(HIDDEN_MIN);
  });

  it("フォーカスが「学習」にあっても、「問題」にホバーすれば「問題」の側へ移る", async () => {
    await mount();
    // キーボードで「学習」にフォーカスする（「問題」から 1 つ進む）
    document.querySelector<HTMLElement>(".menu-button--problem")?.focus();
    await userEvent.tab();
    expect(document.activeElement?.className).toContain(
      "menu-button--training",
    );
    await userEvent.hover(page.getByRole("button", { name: "問題" }));
    await expect.poll(problem).toBeLessThanOrEqual(SHOWN_MAX);
    await expect.poll(training).toBeGreaterThanOrEqual(HIDDEN_MIN);
  });

  it("フォーカスが「問題」にある間は、「学習」にホバーしても「問題」の側に残る（2 人は出ない）", async () => {
    await mount();
    document.querySelector<HTMLElement>(".menu-button--training")?.focus();
    await userEvent.tab({ shift: true });
    await userEvent.hover(page.getByRole("button", { name: "学習" }));
    await expect.poll(problem).toBeLessThanOrEqual(SHOWN_MAX);
    await expect.poll(training).toBeGreaterThanOrEqual(HIDDEN_MIN);
  });

  it("「問題」は左端にあり、「学習」より少し小さい", async () => {
    await mount();
    const rect = (name: string): DOMRect => {
      const circle = document.querySelector(`.${name} .button-circle`);
      if (!circle) {
        throw new Error(`ボタンが無い: ${name}`);
      }
      return circle.getBoundingClientRect();
    };
    const small = rect("menu-button--problem");
    const large = rect("menu-button--training");
    expect(small.left).toBeLessThan(large.left);
    expect(small.width).toBeLessThan(large.width);
    expect(small.width).toBeGreaterThan(large.width * 0.75);
    // 下端を揃える
    expect(Math.abs(small.bottom - large.bottom)).toBeLessThan(1);
  });

  it("「問題」を押すと、問題の種類の選択画面へ進む", async () => {
    const pinia = await mount();
    await page.getByRole("button", { name: "問題" }).click();
    expect(useAppStore(pinia).scene).toBe("problemList");
  });
});
