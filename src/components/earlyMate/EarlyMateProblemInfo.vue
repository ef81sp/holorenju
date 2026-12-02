<script setup lang="ts">
/**
 * 序盤即詰み問題の見出し（問番号・問題の説明・問題文・「考え中」）
 *
 * ふだんは左の欄に、盤面拡大のときは右の欄に出す。段が変わっても高さが変わらない
 * よう、どの行も高さを固定する。
 */
const {
  problemId,
  meta,
  statement,
  thinking,
  compact = false,
} = defineProps<{
  /** 問番号（問題を読み込む前は null） */
  problemId: number | null;
  /** 問題の説明（珠形・手番・形） */
  meta: string;
  /** 問題文 */
  statement: string;
  /** 判定が長引いている */
  thinking: boolean;
  /** 盤面拡大の右の欄に出すとき（行を詰め、手数の注記を省く） */
  compact?: boolean;
}>();
</script>

<template>
  <div
    class="problem-info"
    :class="{ 'is-compact': compact }"
  >
    <p class="problem-no">
      <template v-if="problemId !== null">問 {{ problemId }}</template>
      <span class="beta">β</span>
    </p>
    <p class="problem-meta">{{ meta }}</p>
    <p
      class="statement"
      aria-live="polite"
    >
      {{ statement }}
    </p>
    <p
      class="thinking"
      :class="{ 'is-visible': thinking }"
      :aria-hidden="!thinking"
    >
      考え中…
    </p>
    <p
      v-if="!compact"
      class="note"
    >
      手数は、棒四・四四ができるまで。
      <br />
      相手と自分の手を合わせて数えます。
    </p>
  </div>
</template>

<style scoped>
.problem-info {
  display: flex;
  flex-direction: column;
  gap: var(--size-6);
  padding: var(--size-8);
}

.problem-info.is-compact {
  gap: var(--size-2);
  padding: 0;
}

.problem-no {
  margin: 0;
  /* 問題を読み込む前も高さを保つ */
  min-height: var(--size-24);
  font-size: var(--size-20);
  font-weight: 500;
  color: var(--color-text-primary);
}

.is-compact .problem-no {
  font-size: var(--size-16);
}

.beta {
  margin-left: var(--size-6);
  padding: 0 var(--size-6);
  border-radius: var(--size-8);
  background: var(--color-fubuki-600);
  color: var(--color-bg-white);
  font-size: var(--size-10);
  vertical-align: middle;
}

.problem-meta {
  margin: 0;
  min-height: var(--size-16);
  font-size: var(--size-12);
  color: var(--color-text-secondary);
}

.statement {
  margin: var(--size-8) 0 0;
  /* 問題文は 1 行。段が変わっても高さを変えない */
  min-height: var(--size-24);
  font-size: var(--size-16);
  font-weight: 500;
  color: var(--color-text-primary);
}

.is-compact .statement {
  margin-top: var(--size-4);
}

/* 場所は常に取っておき、判定が長引いたときだけ見せる */
.thinking {
  margin: 0;
  min-height: var(--size-16);
  font-size: var(--size-12);
  color: var(--color-text-secondary);
  visibility: hidden;
}

.thinking.is-visible {
  visibility: visible;
}

.note {
  margin: var(--size-8) 0 0;
  font-size: var(--size-10);
  color: var(--color-text-secondary);
}
</style>
