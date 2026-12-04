<script setup lang="ts">
/**
 * コンパクトダイアログ（盤面拡大モード用）
 *
 * 狭い右パネル向け。小アバター＋キャラ名＋テキストを横並びで表示。
 *
 * `pageLines` を渡すと、セリフをその行数ずつに区切って見せる（押すと次のページ。
 * 最後のページでは、次のセリフがあれば `continue` を出し、無ければ先頭へ戻る）。
 * 列の高さを他の欄に譲るための仕組みで、CPU 対戦が使う。
 */

import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";

import type { DialogMessage } from "@/types/character";

import DialogText from "@/components/common/DialogText.vue";

import { CHARACTER_CONFIG } from "./characterConfig";
import CharacterSprite from "./CharacterSprite.vue";
import { advancePage, pageCountOf } from "./dialogPaging";

const {
  message,
  canNavigatePrevious = false,
  canNavigateNext = false,
  pageLines = undefined,
  canContinue = false,
} = defineProps<{
  message: DialogMessage | null;
  canNavigatePrevious?: boolean;
  canNavigateNext?: boolean;
  /** 1 ページの行数。渡すとページ送りにする */
  pageLines?: number;
  /** 次のセリフがあるか（最後のページで押すと `continue` を出す） */
  canContinue?: boolean;
}>();

const emit = defineEmits<{
  dialogClicked: [];
  dialogNext: [];
  dialogPrevious: [];
  continue: [];
}>();

const characterInfo = computed(() => {
  if (!message) {
    return null;
  }
  const charType = message.character as "fubuki" | "miko";
  return CHARACTER_CONFIG[charType];
});

// ── ページ送り ──
const viewportRef = ref<HTMLElement | null>(null);
const contentRef = ref<HTMLElement | null>(null);
const pageIndex = ref(0);
const pageCount = ref(1);
/** 1 ページの高さ（px）。行の高さ × 行数 */
const pageHeight = ref(0);

function measurePages(): void {
  const viewport = viewportRef.value;
  const content = contentRef.value;
  if (pageLines === undefined || !viewport || !content) {
    pageCount.value = 1;
    pageIndex.value = 0;
    return;
  }
  const lineHeight = parseFloat(getComputedStyle(viewport).lineHeight);
  pageHeight.value = Number.isFinite(lineHeight) ? lineHeight * pageLines : 0;
  pageCount.value = pageCountOf(content.offsetHeight, pageHeight.value);
  pageIndex.value = Math.min(pageIndex.value, pageCount.value - 1);
}

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  measurePages();
  if (typeof ResizeObserver !== "undefined" && contentRef.value) {
    resizeObserver = new ResizeObserver(measurePages);
    resizeObserver.observe(contentRef.value);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
});

// セリフが替わったら先頭のページから見せる。
watch(
  () => message,
  async () => {
    pageIndex.value = 0;
    await nextTick();
    measurePages();
  },
);

const pageOffset = computed(() => `${-pageIndex.value * pageHeight.value}px`);

/** 押したときの送り（キー操作からも呼ぶ） */
function advance(): void {
  const next = advancePage(pageIndex.value, pageCount.value, canContinue);
  pageIndex.value = next.page;
  if (next.continued) {
    emit("continue");
  }
  emit("dialogClicked");
}

defineExpose({ advance });
</script>

<template>
  <div
    v-if="message && characterInfo"
    class="compact-dialog"
    :class="{ 'is-paged': pageLines !== undefined }"
    :style="{ borderColor: characterInfo.borderColor }"
    @click="advance"
  >
    <!-- アバター（小） -->
    <div
      class="compact-avatar"
      :style="{ backgroundColor: characterInfo.avatarBg }"
    >
      <CharacterSprite
        :character="message.character"
        :emotion-id="message.emotion"
        :is-active="true"
      />
    </div>

    <!-- テキスト部分 -->
    <div class="compact-dialog-body">
      <div class="compact-dialog-header">
        <div
          class="compact-character-name"
          :style="{ color: characterInfo.nameColor }"
        >
          {{ characterInfo.name }}
        </div>
        <!-- ページ送りの位置（1/n）と、次のセリフがある印 -->
        <div
          v-if="pageCount > 1 || canContinue"
          class="compact-page-indicator"
          aria-hidden="true"
        >
          <span v-if="pageCount > 1">{{ pageIndex + 1 }}/{{ pageCount }}</span>
          <span>▶</span>
        </div>
        <div
          v-if="canNavigatePrevious || canNavigateNext"
          class="compact-nav-buttons"
        >
          <button
            class="compact-nav-button"
            :disabled="!canNavigatePrevious"
            @click.stop="emit('dialogPrevious')"
          >
            ◀
          </button>
          <button
            class="compact-nav-button"
            :disabled="!canNavigateNext"
            @click.stop="emit('dialogNext')"
          >
            ▶
          </button>
        </div>
      </div>
      <div
        ref="viewportRef"
        class="compact-dialog-text"
        :style="
          pageLines === undefined ? undefined : { '--page-lines': pageLines }
        "
      >
        <div
          ref="contentRef"
          class="compact-dialog-pages"
          :style="{ transform: `translateY(${pageOffset})` }"
        >
          <DialogText :nodes="message.text" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.compact-dialog {
  display: flex;
  gap: var(--size-6);
  align-items: stretch;
  padding: var(--size-6);
  background: white;
  border-radius: var(--size-8);
  border: var(--size-2) solid;
  box-shadow: 0 var(--size-2) var(--size-6) rgba(0, 0, 0, 0.08);
  cursor: pointer;
  user-select: none;
}

.compact-avatar {
  flex-shrink: 0;
  width: var(--size-48);
  align-self: center;
  aspect-ratio: 1;
  border-radius: var(--size-6);
  border: var(--size-1) solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.compact-dialog-body {
  flex: 1;
  min-width: 0;
  align-self: flex-start;
}

.compact-dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--size-1);
}

.compact-character-name {
  font-weight: 500;
  font-size: var(--font-size-10);
}

.compact-nav-buttons {
  display: flex;
  gap: var(--size-4);
}

.compact-nav-button {
  padding: var(--size-1) var(--size-4);
  background: transparent;
  border: none;
  cursor: pointer;
  font-size: var(--font-size-8);
  color: var(--color-text-secondary);
  transition: color 0.2s;
}

.compact-nav-button:hover:not(:disabled) {
  color: var(--color-fubuki-primary);
}

.compact-nav-button:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.compact-dialog-text {
  font-size: var(--font-size-12);
  line-height: 1.4;
}

/* ページ送り: 決まった行数だけ見せ、続きは押して送る。 */
.is-paged .compact-avatar {
  align-self: flex-start;
}

.is-paged .compact-dialog-text {
  max-height: calc(var(--page-lines) * 1lh);
  overflow: hidden;
}

/* 行の高さを枠と揃える（揃っていないと、ページの境目で行が切れる）。 */
.is-paged .compact-dialog-text :deep(.rich-text) {
  line-height: inherit;
}

.compact-page-indicator {
  display: flex;
  gap: var(--size-4);
  font-size: var(--size-10);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}
</style>
