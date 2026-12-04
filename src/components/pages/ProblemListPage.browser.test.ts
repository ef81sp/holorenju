/**
 * 問題の種類の選択画面
 */
import { createPinia, setActivePinia } from "pinia";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-vue";
import { page } from "vitest/browser";

import { useAppStore } from "@/stores/appStore";
// 大きさの変数（--size-*）は全体のスタイルにある
import "@/style.css";

import ProblemListPage from "./ProblemListPage.vue";

async function mount(): Promise<ReturnType<typeof createPinia>> {
  const pinia = createPinia();
  setActivePinia(pinia);
  localStorage.clear();
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 960px; height: 540px;";
  document.body.append(container);
  await render(ProblemListPage, { container, global: { plugins: [pinia] } });
  return pinia;
}

describe("ProblemListPage", () => {
  it("「序盤即詰」のカードがあり、問題の数が出る", async () => {
    await mount();
    await expect
      .element(page.getByRole("button", { name: /序盤即詰/ }))
      .toBeVisible();
    // 問題データを読み込むと、全体の数が入る
    await expect
      .poll(() => document.querySelector(".progress-text")?.textContent ?? "")
      .toMatch(/受け 0 \/ [1-9]\d*/);
  });

  it("「序盤即詰」を押すと、序盤即詰み問題の画面へ進む", async () => {
    const pinia = await mount();
    await page.getByRole("button", { name: /序盤即詰/ }).click();
    expect(useAppStore(pinia).scene).toBe("earlyMate");
  });

  it("戻るを押すと、メニューへ戻る", async () => {
    const pinia = await mount();
    const store = useAppStore(pinia);
    store.openProblemList();
    await page.getByRole("button", { name: /戻る/ }).click();
    expect(store.scene).toBe("menu");
  });
});
