<script setup lang="ts">
/**
 * 問題の種類の選択（メニューの「問題」）
 *
 * 種類ごとのカードを並べる。いまは「序盤即詰」だけ。種類を足すときは、
 * `problemSets` にカードを足し、その画面へ進む処理を `open` に書く。
 */
import { computed, onMounted, ref } from "vue";

import type { EarlyMateProblem } from "@/types/earlyMate";

import PageHeader from "@/components/common/PageHeader.vue";
import { useAppStore } from "@/stores/appStore";
import { useEarlyMateProgressStore } from "@/stores/earlyMateProgressStore";

const appStore = useAppStore();
const earlyMateProgress = useEarlyMateProgressStore();

interface ProblemSet {
  key: "earlyMate";
  label: string;
  description: string;
  gradient: string;
  /** 試験的に出している種類 */
  beta: boolean;
  open: () => void;
}

const problemSets: ProblemSet[] = [
  {
    key: "earlyMate",
    label: "序盤即詰",
    description:
      "序盤で受けを誤ると、すぐに詰まされる局面。正しい受けを選び、誤った受けを詰ませよう",
    gradient: "var(--gradient-difficulty-1)",
    beta: true,
    open: () => appStore.openEarlyMate(),
  },
];

/** 序盤即詰の問題（進み具合を数えるために読み込む。失敗したら数は出さない）。 */
const earlyMateProblems = ref<EarlyMateProblem[]>([]);
onMounted(async () => {
  try {
    const data = await import("@/assets/early-mate-problems.json");
    // JSON の型は文字列の詳細を落とすので、unknown を挟んで型を付ける
    earlyMateProblems.value = data.default as unknown as EarlyMateProblem[];
  } catch (error) {
    console.error("序盤即詰の問題を読み込めませんでした", error);
  }
});

/** 種類ごとの進み具合（受けを当てた問題の数）。 */
const progress = computed<
  Record<ProblemSet["key"], { done: number; total: number }>
>(() => {
  const summary = earlyMateProgress.summary(earlyMateProblems.value);
  return {
    earlyMate: { done: summary.defenseRight, total: summary.total },
  };
});
</script>

<template>
  <div class="problem-list-page">
    <PageHeader
      title="問題を選択"
      show-back
      @back="appStore.goToMenu()"
    />
    <div class="content">
      <div class="problem-grid">
        <button
          v-for="(set, index) in problemSets"
          :key="set.key"
          class="problem-card"
          :style="{ background: set.gradient }"
          @click="set.open()"
        >
          <div class="card-header">
            <span class="card-ordinal">{{ index + 1 }}</span>
            <span class="card-label">{{ set.label }}</span>
            <span
              v-if="set.beta"
              class="card-beta"
            >
              β
            </span>
          </div>
          <p class="card-description">{{ set.description }}</p>
          <div class="progress-info">
            <span class="progress-text">
              受け {{ progress[set.key].done }} / {{ progress[set.key].total }}
            </span>
            <progress
              class="progress-bar"
              :value="progress[set.key].done"
              :max="Math.max(1, progress[set.key].total)"
            />
          </div>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 見た目は「ステップを選択」（DifficultyPage）に揃える */
.problem-list-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  padding: var(--size-40) var(--size-20);
  overflow-y: auto;
  box-sizing: border-box;
}

.content {
  flex: 1;
  display: grid;
  place-items: center;
}

.problem-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--size-20);
  width: 100%;
  align-content: center;
}

.problem-card {
  padding: var(--size-14);
  border: var(--size-2) solid var(--color-border-heavy);
  border-radius: var(--size-16);
  cursor: pointer;
  transition:
    transform 0.25s ease,
    box-shadow 0.25s ease;
  box-shadow: 0 var(--size-5) var(--size-16) rgba(0, 0, 0, 0.1);
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: var(--size-12);
  align-items: start;
  text-align: left;
  min-height: var(--size-150);
}

.problem-card:hover,
.problem-card:focus-visible {
  transform: translateY(calc(-1 * var(--size-5)));
  box-shadow: 0 var(--size-10) var(--size-24) rgba(0, 0, 0, 0.2);
}

.problem-card:active {
  transform: translateY(calc(-1 * var(--size-2)));
}

.card-header {
  display: flex;
  align-items: center;
  gap: var(--size-10);
  font-weight: 700;
  font-size: var(--font-size-18);
  color: var(--color-text-primary);
}

.card-ordinal {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--size-28);
  height: var(--size-28);
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.15);
  color: rgba(0, 0, 0, 0.7);
  font-size: var(--font-size-14);
  font-weight: 700;
  flex-shrink: 0;
}

.card-label {
  line-height: 1.3;
}

.card-beta {
  padding: 0 var(--size-6);
  border-radius: var(--size-8);
  background: var(--color-fubuki-600);
  color: var(--color-bg-white);
  font-size: var(--size-10);
}

.card-description {
  margin: 0;
  color: var(--color-text-secondary);
  line-height: 1.5;
  font-size: var(--font-size-12);
}

.progress-info {
  display: flex;
  flex-direction: column;
  gap: var(--size-5);
}

.progress-text {
  font-size: var(--font-size-12);
  color: var(--color-text-primary);
  font-weight: 600;
}

.progress-bar {
  width: 100%;
  height: var(--size-8);
  border-radius: var(--size-6);
  overflow: hidden;
  appearance: none;
  -webkit-appearance: none;
  background: rgba(0, 0, 0, 0.1);
}

.progress-bar::-webkit-progress-bar {
  background: rgba(255, 255, 255, 0.35);
  border-radius: var(--size-6);
}

.progress-bar::-webkit-progress-value {
  background: rgba(17, 24, 39, 0.7);
  border-radius: var(--size-6);
  transition: width 0.3s ease;
}

.progress-bar::-moz-progress-bar {
  background: rgba(17, 24, 39, 0.7);
  border-radius: var(--size-6);
  transition: width 0.3s ease;
}
</style>
