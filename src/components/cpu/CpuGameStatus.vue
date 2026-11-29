<script setup lang="ts">
/**
 * CPU対戦ステータス表示
 *
 * 手数、ターン、思考中状態を表示
 */

import { computed, ref } from "vue";

import { useCpuGameStore } from "@/stores/cpuGameStore";
import { DIFFICULTY_ARIA_LABELS, DIFFICULTY_LABELS } from "@/types/cpu";
import IconButton from "@/components/common/IconButton.vue";
import ContentCopyIcon from "@/assets/icons/content_copy.svg?component";
import CheckIcon from "@/assets/icons/check.svg?component";

// 座標を棋譜形式に変換
function formatPosition(row: number, col: number): string {
  const colLetter = String.fromCharCode("A".charCodeAt(0) + col);
  const rowNumber = 15 - row;
  return `${colLetter}${rowNumber}`;
}

const cpuGameStore = useCpuGameStore();

const { compact = false, hideHistory = false } = defineProps<{
  compact?: boolean;
  /** 棋譜の欄を出さない（盤面拡大の指導対局で、解説の間だけ場所を空ける） */
  hideHistory?: boolean;
}>();

const difficultyLabel = computed(
  () => DIFFICULTY_LABELS[cpuGameStore.difficulty] ?? cpuGameStore.difficulty,
);

const difficultyAriaLabel = computed(
  () =>
    DIFFICULTY_ARIA_LABELS[cpuGameStore.difficulty] ?? cpuGameStore.difficulty,
);

const turnLabel = computed(() => {
  if (cpuGameStore.isPlayerTurn) {
    return "あなたの番";
  }
  return "相手の番";
});

const turnColor = computed(() =>
  cpuGameStore.currentTurn === "black" ? "●" : "○",
);

// 棋譜表示用
const formattedMoves = computed(() =>
  cpuGameStore.moveHistory.map((pos) => formatPosition(pos.row, pos.col)),
);

// コピー機能
const isCopied = ref(false);

async function handleCopy(): Promise<void> {
  if (cpuGameStore.moveHistory.length === 0) {
    return;
  }
  const notation = formattedMoves.value.join(" ");
  await navigator.clipboard.writeText(notation);
  isCopied.value = true;
  setTimeout(() => {
    isCopied.value = false;
  }, 1500);
}
</script>

<template>
  <div :class="['cpu-game-status', { compact }]">
    <div class="status-row">
      <span class="status-label">難易度</span>
      <span
        class="status-value"
        :aria-label="difficultyAriaLabel"
      >
        {{ difficultyLabel }}
      </span>
    </div>
    <div
      v-if="cpuGameStore.jushuName"
      class="status-row"
    >
      <span class="status-label">珠型</span>
      <span class="status-value">{{ cpuGameStore.jushuName }}</span>
    </div>
    <div class="status-row">
      <span class="status-label">手数</span>
      <span class="status-value">{{ cpuGameStore.moveCount }}</span>
    </div>
    <div class="status-row turn-row">
      <span class="status-label">ターン</span>
      <span class="status-value">
        <span
          class="turn-stone"
          :class="{ white: cpuGameStore.currentTurn === 'white' }"
        >
          {{ turnColor }}
        </span>
        {{ turnLabel }}
      </span>
    </div>
  </div>

  <!-- 棋譜カード -->
  <div
    v-if="!hideHistory"
    class="move-history-card"
  >
    <div class="section-header">
      <h4 class="section-title">棋譜</h4>
      <IconButton
        v-if="cpuGameStore.moveHistory.length > 0"
        size="xs"
        variant="ghost"
        :tone="isCopied ? 'accent' : 'default'"
        aria-label="棋譜をコピー"
        @click="handleCopy"
      >
        <CheckIcon v-if="isCopied" />
        <ContentCopyIcon v-else />
      </IconButton>
    </div>
    <div
      v-if="cpuGameStore.moveHistory.length === 0"
      class="empty-history"
    >
      まだ着手がありません
    </div>
    <ol
      v-else
      class="move-history-list"
    >
      <li
        v-for="(move, index) in formattedMoves"
        :key="index"
        class="move-item"
        :class="{ black: index % 2 === 0, white: index % 2 === 1 }"
      >
        {{ move }}
      </li>
    </ol>
  </div>
</template>

<style scoped>
.cpu-game-status {
  display: flex;
  flex-direction: column;
  gap: var(--size-10);
  padding: var(--size-12);
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
}

.status-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--size-8);
}

.status-label {
  font-size: var(--size-12);
  color: var(--color-text-secondary);
}

.status-value {
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
}

.turn-row .status-value {
  display: flex;
  align-items: center;
  gap: var(--size-4);
}

.turn-stone {
  font-size: var(--size-16);
}

.turn-stone.white {
  color: #888;
}

/* コンパクトモード: 横並びテーブル */
.compact {
  flex-direction: row;
  gap: 0;
  padding: var(--size-8);
}

.compact .status-row {
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: var(--size-2);
}

.compact .status-row:not(:last-of-type) {
  border-right: 1px solid var(--color-border-light);
}

.compact .status-label {
  font-size: var(--size-10);
}

.compact .status-value {
  font-size: var(--size-12);
}

.move-history-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: var(--size-12);
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
  min-height: 0;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--size-8);
}

.section-title {
  font-size: var(--size-12);
  font-weight: 500;
  color: var(--color-text-secondary);
  margin: 0;
}

.empty-history {
  font-size: var(--size-11);
  color: var(--color-text-tertiary);
  text-align: center;
}

/* 欄の幅いっぱいに、同じ幅の升目で詰めて並べる。 */
.move-history-list {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--size-28), 1fr));
  align-content: start;
  gap: var(--size-2);
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--size-10);
  min-height: 0;
}

.move-item {
  padding: var(--size-1) 0;
  border-radius: var(--size-2);
  text-align: center;
  white-space: nowrap;
}

.move-item.black {
  background: var(--color-stone-black);
  color: var(--color-stone-white);
}

.move-item.white {
  background: var(--color-stone-white);
  color: var(--color-stone-black);
  border: 1px solid var(--color-border-light);
}
</style>
