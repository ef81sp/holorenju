/**
 * 序盤即詰み問題の画面の通し（実際の盤・worker・探索）
 *
 * 1 問を、受け → 答え合わせ → 詰み → 手順の再生 → 終了まで進める。
 */
import { createPinia, setActivePinia } from "pinia";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-vue";
import { page, userEvent } from "vitest/browser";
import VueKonva from "vue-konva";

import type { EarlyMateProblem } from "@/types/earlyMate";

import problemsJson from "@/assets/early-mate-problems.json";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import { positionKeyOf, problemCode } from "@/logic/earlyMate/problemCode";
import { useAppStore } from "@/stores/appStore";
import {
  EARLY_MATE_LAST_KEY,
  EARLY_MATE_PROGRESS_KEY,
} from "@/stores/earlyMateProgressStore";
import { usePreferencesStore } from "@/stores/preferencesStore";
import "@/style.css";

import EarlyMatePlayer from "./EarlyMatePlayer.vue";

const problems = problemsJson as unknown as EarlyMateProblem[];
// 最初は 1 問目が出る
const [first] = problems;

/** 保存された「最後に開いた問題」。 */
function lastOpened(): unknown {
  return JSON.parse(localStorage.getItem(EARLY_MATE_LAST_KEY) ?? "null");
}

/** カーソル（最初は H8）を move へ動かして、Space で着手する。 */
async function placeByKeys(move: string): Promise<void> {
  const col = move.charCodeAt(0) - 65;
  const row = 15 - Number(move.slice(1));
  const board = document.getElementById("board-anchor");
  board?.focus();
  const keys = [
    ...Array<string>(Math.max(0, 7 - row)).fill("w"),
    ...Array<string>(Math.max(0, row - 7)).fill("s"),
    ...Array<string>(Math.max(0, 7 - col)).fill("a"),
    ...Array<string>(Math.max(0, col - 7)).fill("d"),
    " ",
  ];
  for (const key of keys) {
    // oxlint-disable-next-line no-await-in-loop
    await userEvent.keyboard(key);
  }
}

describe("EarlyMatePlayer", () => {
  beforeAll(async () => {
    // 本番では main.ts が起動時に読み込む
    await Promise.all([preloadForbiddenWasm(), preloadThreatWasm()]);
  });

  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
  });

  it("受けを答え、誤着の局面を手順の再生で詰みまで進められる", async () => {
    expect(first).toBeDefined();
    if (!first) {
      return;
    }
    const [right] = first.right;
    const [mistake] = first.mistakes;
    const pinia = createPinia();
    await render(EarlyMatePlayer, { global: { plugins: [pinia, VueKonva] } });

    const text = (selector: string): string =>
      document.querySelector(selector)?.textContent?.replace(/\s+/g, " ") ?? "";

    // 出題
    await expect.poll(() => text(".statement")).toContain("正しく受けよ。");
    expect(text(".problem-no")).toContain(`問 ${first.id}`);
    expect(lastOpened()).toEqual({
      key: positionKeyOf(first.moves),
      finished: false,
    });
    const startMate = page.getByRole("button", { name: "詰ます" });
    await expect.element(startMate).toBeDisabled();

    // 受けを答える（正着）
    await placeByKeys(right ?? "");
    await expect.element(startMate).toBeEnabled();
    expect(text(".dialog-bubble")).toContain(`${right}`);
    expect(text(".dialog-bubble")).toContain("即詰み");

    // 詰みへ進む
    await startMate.click();
    await expect.poll(() => text(".statement")).toContain("詰ませよ。");
    expect(text(".dialog-bubble")).toContain(
      `${mistake?.move} と受けた場合の局面だよ`,
    );

    // 手順の再生で、詰み（棒四・四四）まで
    await page.getByRole("button", { name: "手順を見る" }).click();
    await expect
      .poll(() => text(".statement"), { timeout: 30_000 })
      .toContain("詰み。");

    // 記録: 受けは当てた、詰みは始めたが自力ではない
    const saved = JSON.parse(
      localStorage.getItem(EARLY_MATE_PROGRESS_KEY) ?? "{}",
    ) as Record<string, unknown>;
    expect(Object.values(saved)).toEqual([
      {
        defenseTried: 1,
        defenseRight: 1,
        mateTried: 1,
        mateSolved: 0,
        mateShortest: 0,
      },
    ]);
    // 誤着が 1 つだけなので、問題を終えた
    expect(lastOpened()).toEqual({
      key: positionKeyOf(first.moves),
      finished: true,
    });
  }, 60_000);

  it("詰みで手順から外れた手を打つと、worker の CPU が受けの手を置く", async () => {
    expect(first).toBeDefined();
    if (!first) {
      return;
    }
    const [right] = first.right;
    // 盤の隅の空点（手順の手でも、出題局面の石でもない）
    const offLine = "A15";
    expect(`${first.moves} ${first.mistakes[0]?.line}`).not.toContain(offLine);
    await render(EarlyMatePlayer, {
      global: { plugins: [createPinia(), VueKonva] },
    });
    const text = (selector: string): string =>
      document.querySelector(selector)?.textContent?.replace(/\s+/g, " ") ?? "";
    await expect.poll(() => text(".statement")).toContain("正しく受けよ。");
    await placeByKeys(right ?? "");
    const startMate = page.getByRole("button", { name: "詰ます" });
    await expect.element(startMate).toBeEnabled();
    await startMate.click();
    await expect.poll(() => text(".statement")).toContain("詰ませよ。");
    // カットインを閉じておく（開いたままだと、盤の操作をふさぐ）
    await userEvent.keyboard("{Escape}");

    await placeByKeys(offLine);
    await expect
      .poll(() => text(".dialog-bubble"), { timeout: 15_000 })
      .toMatch(/相手は [A-O]\d{1,2} (と受けた|で四を打った)よ/);
    expect(text(".statement")).toContain("詰ませよ。");
  }, 60_000);

  it("受けを誤ったら、開いた瞬間から「ざんねん」を出す（「あっぱれ」を挟まない）", async () => {
    const [mistake] = first?.mistakes ?? [];
    await render(EarlyMatePlayer, {
      global: { plugins: [createPinia(), VueKonva] },
    });
    await expect
      .poll(() => document.querySelector(".statement")?.textContent)
      .toContain("正しく受けよ。");

    // カットインが開く瞬間に、出ている画像を控える
    const shown: string[] = [];
    document.addEventListener(
      "beforetoggle",
      (event) => {
        const target = event.target as HTMLElement;
        if ((event as ToggleEvent).newState === "open") {
          shown.push(target.querySelector("img")?.alt ?? "");
        }
      },
      { capture: true },
    );
    await placeByKeys(mistake?.move ?? "");
    await expect.poll(() => shown).toHaveLength(1);
    expect(shown).toEqual(["ざんねん"]);
    // カットインを閉じておく（開いたままだと、次のテストの操作をふさぐ）
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector(":popover-open")).toBeNull();
  });

  it.each([
    { finished: false, shown: "問 3" },
    { finished: true, shown: "問 4" },
  ])(
    "最後に開いた問題（問 3、終えた: $finished）があれば、$shown を出す",
    async ({ finished, shown }) => {
      const [third] = problems.slice(2, 3);
      localStorage.setItem(
        EARLY_MATE_LAST_KEY,
        JSON.stringify({ key: positionKeyOf(third?.moves ?? ""), finished }),
      );
      await render(EarlyMatePlayer, {
        global: { plugins: [createPinia(), VueKonva] },
      });

      await expect
        .poll(() => document.querySelector(".problem-no")?.textContent)
        .toContain(shown);
    },
  );

  it("リロード（URL の問題が最後に開いた問題で、終えた）なら、その次の問題を出す", async () => {
    const [third] = problems.slice(2, 3);
    const pinia = createPinia();
    setActivePinia(pinia);
    const app = useAppStore(pinia);
    location.hash = `#earlyMate?p=${problemCode(third?.moves ?? "")}`;
    app.tryRestoreFromBrowser();
    localStorage.setItem(
      EARLY_MATE_LAST_KEY,
      JSON.stringify({
        key: positionKeyOf(third?.moves ?? ""),
        finished: true,
      }),
    );
    await render(EarlyMatePlayer, { global: { plugins: [pinia, VueKonva] } });

    await expect
      .poll(() => document.querySelector(".problem-no")?.textContent)
      .toContain("問 4");
  });

  it("URL の符号の問題を出し、次の問題に進むと URL の符号も変える", async () => {
    const [third, fourth] = problems
      .slice(2, 4)
      .map((p) => problemCode(p.moves));
    const pinia = createPinia();
    setActivePinia(pinia);
    const app = useAppStore(pinia);
    location.hash = `#earlyMate?p=${third}`;
    app.tryRestoreFromBrowser();
    await render(EarlyMatePlayer, { global: { plugins: [pinia, VueKonva] } });

    await expect
      .poll(() => document.querySelector(".problem-no")?.textContent)
      .toContain("問 3");
    expect(location.hash).toBe(`#earlyMate?p=${third}`);
    await page.getByRole("button", { name: "次の問題" }).click();
    await expect
      .poll(() => document.querySelector(".problem-no")?.textContent)
      .toContain("問 4");
    await expect.poll(() => location.hash).toBe(`#earlyMate?p=${fourth}`);
  });

  it("「問題を選ぶ」を開くと、いまの問題まで一覧だけを送り、絞り込みは隠さない（横向きのスマホ）", async () => {
    await page.viewport(800, 360);
    const pinia = createPinia();
    setActivePinia(pinia);
    const last = problems[problems.length - 1];
    location.hash = `#earlyMate?p=${problemCode(last?.moves ?? "")}`;
    useAppStore(pinia).tryRestoreFromBrowser();
    await render(EarlyMatePlayer, { global: { plugins: [pinia, VueKonva] } });
    await expect
      .poll(() => document.querySelector(".problem-no")?.textContent)
      .toContain(`問 ${last?.id}`);

    await page.getByRole("button", { name: "問題を選ぶ" }).click();
    const dialog = document.querySelector<HTMLElement>(".picker-dialog");
    const list = document.querySelector<HTMLElement>(".picker-dialog .list");
    await expect.poll(() => list?.scrollTop ?? 0).toBeGreaterThan(0);
    // ダイアログそのもの（と中身の枠）は送らない
    expect(dialog?.scrollTop).toBe(0);
    expect(
      document.querySelector<HTMLElement>(".picker-dialog .dialog-content")
        ?.scrollTop,
    ).toBe(0);
    await page.viewport(960, 540);
  });

  it("盤面拡大のときは、見出しとフブキの台詞を右の欄に出す", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    usePreferencesStore(pinia).largeBoardEnabled = true;
    await render(EarlyMatePlayer, { global: { plugins: [pinia, VueKonva] } });

    const text = (selector: string): string =>
      document.querySelector(selector)?.textContent?.replace(/\s+/g, " ") ?? "";
    // 右の欄（.info）の中に、問題文と台詞がある
    await expect
      .poll(() => text(".info .statement"))
      .toContain("正しく受けよ。");
    await expect
      .poll(() => text(".info .guide-compact"))
      .toContain("相手の活三を止める手を選んでね");
    // ボタンは 6 つとも右の欄にある
    expect(document.querySelectorAll(".info .action")).toHaveLength(6);
  });
});
