<script setup lang="ts">
/**
 * 序盤即詰み問題の絞り込みと問題一覧のダイアログ
 *
 * 絞り込みを変えると一覧がその場で絞られる。問題を選ぶと閉じる。記録は、受けと詰みの
 * 印として一覧に出す（成績の集計は出さない）。
 */
import { computed, nextTick, ref } from "vue";

import type { EarlyMateProblem, ThreeShape } from "@/types/earlyMate";

import CloseIcon from "@/assets/icons/close.svg?component";
import StarIcon from "@/assets/icons/star.svg?component";
import IconButton from "@/components/common/IconButton.vue";
import { useLightDismiss } from "@/composables/useLightDismiss";
import {
  defenseSideOf,
  shortestMateOf,
} from "@/logic/earlyMate/earlyMateProblem";
import {
  type EarlyMateRecord,
  defenseMarkOf,
  mateMarkOf,
} from "@/logic/earlyMate/earlyMateRecord";
import {
  jushuCounts,
  type ProblemFilter,
  type ProgressFilter,
  SHORT_MATE_MAX,
} from "@/logic/earlyMate/problemFilter";

const { all, filtered, currentId, recordOf } = defineProps<{
  /** すべての問題（珠形の選択肢と、全体の数に使う） */
  all: EarlyMateProblem[];
  /** 絞り込みに合う問題 */
  filtered: EarlyMateProblem[];
  currentId: number | null;
  recordOf: (problem: EarlyMateProblem) => EarlyMateRecord;
}>();
const filter = defineModel<ProblemFilter>("filter", { required: true });
const emit = defineEmits<{ select: [problem: EarlyMateProblem] }>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
useLightDismiss(dialogRef);

/** 珠形の選択肢（問題のある珠形だけ。問題数つき）。 */
const jushuOptions = computed(() => jushuCounts(all));

const SIDE_NAME = { black: "黒番", white: "白番" } as const;
const SHAPES: ThreeShape[] = ["三", "トビ三"];
const PROGRESS: { value: ProgressFilter; label: string }[] = [
  { value: "all", label: "すべて" },
  { value: "untried", label: "未挑戦のみ" },
  { value: "defenseUnsolved", label: "受けが未正解のみ" },
  { value: "mateUnsolved", label: "詰みが未達成のみ" },
];

/** 一覧の印の読み上げ（`defenseMarkOf` / `mateMarkOf` の値ごと）。 */
/** ★の縁取りの層（奥から）。影・白系・黒系の縁を重ね、いちばん上に★を置く */
const STAR_LAYERS = ["shadow", "light", "dark", "fill"] as const;

const MARK_TEXT = {
  shortest: "最短で済み",
  done: "済み",
  tried: "挑戦のみ",
  none: "未挑戦",
} as const;

const rows = computed(() =>
  filtered.map((problem) => {
    const record = recordOf(problem);
    return {
      problem,
      side: defenseSideOf(problem),
      mate: shortestMateOf(problem),
      defense: defenseMarkOf(record),
      mateState: mateMarkOf(record),
    };
  }),
);

function handleSelect(problem: EarlyMateProblem): void {
  emit("select", problem);
  dialogRef.value?.close();
}

async function showModal(): Promise<void> {
  dialogRef.value?.showModal();
  await nextTick();
  // いまの問題を一覧の中ほどに出す。scrollIntoView はダイアログそのものまで送って
  // 見出しと絞り込みを隠すことがある（背の低い画面）ので、一覧だけを送る
  const list = listRef.value;
  const row = list?.querySelector<HTMLElement>("[aria-current='true']");
  if (list && row) {
    const offset =
      row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTop += offset - (list.clientHeight - row.offsetHeight) / 2;
  }
}

defineExpose({
  showModal,
  close: () => dialogRef.value?.close(),
});
</script>

<template>
  <dialog
    ref="dialogRef"
    class="picker-dialog"
    closedby="any"
    aria-labelledby="early-mate-picker-title"
  >
    <div class="dialog-content">
      <header class="dialog-header">
        <h2
          id="early-mate-picker-title"
          class="dialog-title"
        >
          問題を選ぶ
        </h2>
        <IconButton
          size="sm"
          variant="ghost"
          label="閉じる"
          @click="dialogRef?.close()"
        >
          <CloseIcon />
        </IconButton>
      </header>

      <div class="filters">
        <label class="filter">
          <span class="filter-label">珠形</span>
          <select
            v-model="filter.jushu"
            class="filter-select"
          >
            <option :value="null">すべて</option>
            <option
              v-for="option in jushuOptions"
              :key="option.name"
              :value="option.name"
            >
              {{ option.name }}（{{ option.count }}）
            </option>
          </select>
        </label>
        <label class="filter">
          <span class="filter-label">手番</span>
          <select
            v-model="filter.side"
            class="filter-select"
          >
            <option :value="null">すべて</option>
            <option value="black">黒番</option>
            <option value="white">白番</option>
          </select>
        </label>
        <label class="filter">
          <span class="filter-label">詰み</span>
          <select
            v-model="filter.mate"
            class="filter-select"
          >
            <option :value="null">すべて</option>
            <option value="short">{{ SHORT_MATE_MAX }} 手以内</option>
            <option value="long">{{ SHORT_MATE_MAX + 2 }} 手以上</option>
          </select>
        </label>
        <label class="filter">
          <span class="filter-label">形</span>
          <select
            v-model="filter.shape"
            class="filter-select"
          >
            <option :value="null">すべて</option>
            <option
              v-for="shape in SHAPES"
              :key="shape"
              :value="shape"
            >
              {{ shape }}
            </option>
          </select>
        </label>
        <label class="filter">
          <span class="filter-label">記録</span>
          <select
            v-model="filter.progress"
            class="filter-select"
          >
            <option
              v-for="option in PROGRESS"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </select>
        </label>
      </div>
      <p class="count">
        該当 {{ filtered.length }} 問 ／ 全 {{ all.length }} 問
      </p>

      <div
        ref="listRef"
        class="list"
      >
        <button
          v-for="row in rows"
          :key="row.problem.id"
          type="button"
          class="row"
          :aria-current="row.problem.id === currentId"
          @click="handleSelect(row.problem)"
        >
          <span class="row-no">{{ row.problem.id }}</span>
          <span
            class="row-stone"
            :class="`row-stone--${row.side}`"
            aria-hidden="true"
          />
          <span class="row-text">
            {{ row.problem.jushu }}・{{ SIDE_NAME[row.side] }}・{{
              row.problem.shape
            }}・{{ row.mate }} 手以内
          </span>
          <span
            class="row-mark"
            :class="`row-mark--${row.defense}`"
          >
            受け
            <span class="visually-hidden">{{ MARK_TEXT[row.defense] }}</span>
          </span>
          <span
            class="row-mark"
            :class="`row-mark--${row.mateState}`"
          >
            詰み
            <span
              v-if="row.mateState === 'shortest'"
              class="row-mark-star"
              aria-hidden="true"
            >
              <StarIcon
                v-for="layer in STAR_LAYERS"
                :key="layer"
                :class="`star-layer star-layer--${layer}`"
              />
            </span>
            <span class="visually-hidden">{{ MARK_TEXT[row.mateState] }}</span>
          </span>
        </button>
        <p
          v-if="rows.length === 0"
          class="empty"
        >
          絞り込みに合う問題がありません。
        </p>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.picker-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  border: none;
  border-radius: var(--size-12);
  padding: var(--size-16);
  box-shadow: 0 var(--size-10) var(--size-32) rgba(0, 0, 0, 0.2);
  width: var(--size-600);
  height: var(--size-500);
  overflow: hidden;
  opacity: 0;

  transition:
    opacity 0.15s ease-out,
    overlay 0.15s ease-out allow-discrete,
    display 0.15s ease-out allow-discrete;

  &[open] {
    opacity: 1;

    @starting-style {
      opacity: 0;
    }
  }

  &::backdrop {
    background: rgba(0, 0, 0, 0.5);
  }
}

.dialog-content {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
}

.dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.dialog-title {
  margin: 0;
  font-size: var(--size-16);
  font-weight: 500;
  color: var(--color-text-primary);
}

.filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--size-6) var(--size-12);
}

.filter {
  display: inline-flex;
  align-items: center;
  gap: var(--size-4);
  font-size: var(--size-12);
  color: var(--color-text-secondary);
}

.filter-select {
  font: inherit;
  font-size: var(--size-12);
  padding: var(--size-2) var(--size-4);
  border: var(--size-1) solid var(--color-border-heavy);
  border-radius: var(--size-6);
  background: var(--color-bg-white);
  color: var(--color-text-primary);
}

.count {
  margin: 0;
  font-size: var(--size-12);
  color: var(--color-text-secondary);
}

.list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  border: var(--size-1) solid var(--color-border);
  border-radius: var(--size-8);
}

.row {
  display: grid;
  grid-template-columns: var(--size-32) var(--size-14) 1fr auto auto;
  align-items: center;
  gap: var(--size-8);
  width: 100%;
  padding: var(--size-6) var(--size-10);
  border: none;
  border-bottom: var(--size-1) solid var(--color-border);
  background: none;
  font: inherit;
  font-size: var(--size-12);
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
}

.row:hover,
.row:focus-visible {
  background: var(--color-fubuki-100);
}

.row[aria-current="true"] {
  background: var(--color-fubuki-200);
}

.row-no {
  text-align: right;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.row-stone {
  width: var(--size-12);
  height: var(--size-12);
  border-radius: 50%;
  border: var(--size-1) solid var(--color-bg-dark);
}

.row-stone--black {
  background: var(--color-bg-dark);
}

.row-stone--white {
  background: var(--color-bg-white);
}

.row-mark {
  padding: 0 var(--size-6);
  border-radius: var(--size-8);
  border: var(--size-1) solid var(--color-border);
  font-size: var(--size-10);
  color: var(--color-text-light);
}

.row-mark--tried {
  border-color: var(--color-border-heavy);
  color: var(--color-text-secondary);
}

.row-mark--done,
.row-mark--shortest {
  border-color: var(--color-fubuki-600);
  background: var(--color-fubuki-600);
  color: var(--color-bg-white);
}

/* 最短で詰ませた印。「詰み」の右肩に重ねる */
.row-mark--shortest {
  position: relative;
}

/*
 * ★の縁取りは、同じ★を太い線で重ねて描く（奥から 影 → 白系 → 黒系 → ★）。
 * filter（drop-shadow）は使わない: 別の描画層になり、隣の「詰み」の文字の位置の
 * 丸めが変わって縦にずれて見える
 */
.row-mark-star {
  position: absolute;
  top: calc(var(--size-6) * -1);
  right: calc(var(--size-6) * -1);
  width: var(--size-14);
  height: var(--size-14);
}

.star-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  stroke: currentColor;
  stroke-linejoin: round;
}

.star-layer--shadow {
  top: var(--size-1);
  color: rgb(0 0 0 / 25%);
  stroke-width: 200;
}

.star-layer--light {
  color: var(--color-bg-white);
  stroke-width: 150;
}

.star-layer--dark {
  color: var(--color-text-primary);
  stroke-width: 70;
}

.star-layer--fill {
  color: var(--color-warning);
  stroke: none;
}

.empty {
  margin: 0;
  padding: var(--size-16);
  font-size: var(--size-12);
  color: var(--color-text-secondary);
  text-align: center;
}
</style>
