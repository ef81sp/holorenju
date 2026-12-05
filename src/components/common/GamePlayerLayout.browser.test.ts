/**
 * GamePlayerLayout の左列（操作セクション）に入れた中身が、列の下端で切れて
 * 見えなくならないこと。
 *
 * 左列は overflow: hidden。中身が列より高くなったときは、中身の側のスクロール
 * 領域が縮んで列に収まらなければならない。
 */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-vue";
import { page } from "vitest/browser";
import { type Component, defineComponent, h, ref } from "vue";

import type { EvaluatedMove } from "@/types/review";

import ReviewControls from "@/components/cpu/ReviewControls.vue";
import ControlInfo from "@/components/scenarios/ScenarioPlayer/ControlInfo.vue";
// 大きさの変数（--size-*）は全体のスタイルにある
import "@/style.css";

import GamePlayerLayout from "./GamePlayerLayout.vue";

/** 左列の見出し行（戻るボタンなど）の高さ。実画面の振り返り・シナリオと同じ */
const HEADER_HEIGHT = "var(--size-40)";

/** 実際の画面と同じ 960×540 の枠に、左列へ controlInfo を入れたレイアウトを描く */
async function mountWithControlInfo(controlInfo: () => unknown): Promise<void> {
  setActivePinia(createPinia());
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 960px; height: 540px;";
  document.body.append(container);
  const Host = defineComponent({
    setup: () => () =>
      h(GamePlayerLayout as Component, null, {
        "back-button": () => h("div", { style: `height: ${HEADER_HEIGHT}` }),
        "control-info": controlInfo,
      }),
  });
  await render(Host, { container });
}

function rectOf(selector: string): DOMRect {
  const el = document.querySelector(selector);
  if (!el) {
    throw new Error(`要素が無い: ${selector}`);
  }
  return el.getBoundingClientRect();
}

/** 要素の下端が左列の下端を越えている量（px）。0 以下なら収まっている。 */
function overflowBelowColumn(selector: string): number {
  return rectOf(selector).bottom - rectOf(".control-section-slot").bottom;
}

function element(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) {
    throw new Error(`要素が無い: ${selector}`);
  }
  return el;
}

beforeEach(async () => {
  // --size-* は画面幅から決まる。実際の画面と同じ大きさにそろえる
  await page.viewport(960, 540);
});

afterEach(() => {
  delete document.documentElement.dataset.textSize;
  document.body.innerHTML = "";
});

describe("GamePlayerLayout の左列", () => {
  it("短い中身は中身の高さのまま（列の下端まで引き伸ばさない）", async () => {
    await mountWithControlInfo(() =>
      h("div", { class: "probe", style: "height: 40px" }),
    );
    expect(rectOf(".control-info-wrapper").height).toBeCloseTo(40, 0);
  });

  it("長い中身は列に収まり、中のスクロール領域でスクロールする", async () => {
    await mountWithControlInfo(() =>
      h(
        "div",
        { class: "probe", style: "flex: 1; min-height: 0; overflow-y: auto" },
        [h("div", { style: "height: 2000px" })],
      ),
    );
    expect(overflowBelowColumn(".probe")).toBeLessThanOrEqual(0);
    const probe = element(".probe");
    expect(probe.scrollHeight).toBeGreaterThan(probe.clientHeight);
  });
});

describe("振り返りの手数ボタン（ReviewControls）", () => {
  const TOTAL = 150;

  /** 今の手数。書き換えると表示中の ReviewControls に伝わる */
  const currentMoveIndex = ref(0);

  async function mountReview(): Promise<void> {
    currentMoveIndex.value = 0;
    await mountWithControlInfo(() =>
      h(ReviewControls, {
        currentMoveIndex: currentMoveIndex.value,
        totalMoves: TOTAL,
        evaluatedMoves: [] as EvaluatedMove[],
      }),
    );
  }

  it("長い対局でも手数ボタンの一覧は列に収まり、スクロールで最後の手まで届く", async () => {
    await mountReview();
    expect(overflowBelowColumn(".move-dots")).toBeLessThanOrEqual(0);
    const dots = element(".move-dots");
    expect(dots.scrollHeight).toBeGreaterThan(dots.clientHeight);
  });

  it("文字サイズ「大」でも一覧は列に収まる", async () => {
    document.documentElement.dataset.textSize = "large";
    await mountReview();
    expect(overflowBelowColumn(".move-dots")).toBeLessThanOrEqual(0);
  });

  it("3 桁の手数でも「150 / 150」は 1 行で、ナビの行は列の幅に収まる", async () => {
    await mountReview();
    currentMoveIndex.value = TOTAL;
    await expect
      .poll(() => element(".move-counter").textContent)
      .toMatch(`${TOTAL} / ${TOTAL}`);
    const counter = element(".move-counter");
    const lineHeight = parseFloat(getComputedStyle(counter).lineHeight);
    expect(counter.getBoundingClientRect().height).toBeLessThan(
      lineHeight * 1.5,
    );
    const nav = element(".nav-buttons");
    expect(nav.scrollWidth).toBeLessThanOrEqual(nav.clientWidth);
  });

  it("最後の手へ移ると、そのボタンが一覧の見える範囲に入る", async () => {
    await mountReview();
    currentMoveIndex.value = TOTAL;
    await expect
      .poll(() => element(".move-dot.current").getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(rectOf(".move-dots").bottom);
    expect(
      element(".move-dot.current").getBoundingClientRect().top,
    ).toBeGreaterThanOrEqual(rectOf(".move-dots").top);
  });
});

describe("シナリオの操作方法（ControlInfo）", () => {
  async function mountQuestion(): Promise<void> {
    await mountWithControlInfo(() =>
      h(ControlInfo, {
        cursorPosition: { row: 7, col: 7 },
        sectionType: "question",
      }),
    );
  }

  it("問題セクションでも、通常の文字サイズならスクロールせずに全部見える", async () => {
    await mountQuestion();
    expect(overflowBelowColumn(".control-info")).toBeLessThanOrEqual(0);
    const info = element(".control-info");
    expect(info.scrollHeight).toBeLessThanOrEqual(info.clientHeight);
  });

  it("文字サイズ「大」では欄の中でスクロールし、最下行まで届く", async () => {
    document.documentElement.dataset.textSize = "large";
    await mountQuestion();
    expect(overflowBelowColumn(".control-info")).toBeLessThanOrEqual(0);
    const info = element(".control-info");
    expect(info.scrollHeight).toBeGreaterThan(info.clientHeight);
  });
});
