<script setup lang="ts">
/**
 * ゲームプレイヤー共通レイアウト
 *
 * ScenarioPlayerとCpuGamePlayerで共通のグリッドレイアウトを提供。
 * grid-template-columns: 4fr 8fr 4fr
 * grid-template-rows: 7fr 2fr
 */

import { ref, computed } from "vue";

import { useBoardSize } from "@/components/scenarios/ScenarioPlayer/composables/useBoardSize";

const { largeBoard = false, tallInfo = false } = defineProps<{
  largeBoard?: boolean;
  /**
   * 右の説明部を下端まで伸ばす（セリフ部は左 2 列だけを使う）。
   * 右に並べるものが多い画面（指導対局）で使う。
   */
  tallInfo?: boolean;
}>();

// boardFrameRefを親に公開
const boardFrameRef = ref<HTMLElement | null>(null);
const { boardSize: boardSizeValue } = useBoardSize(boardFrameRef);
const boardSize = computed(() => boardSizeValue.value);

// Exposeでbordサイズと参照を親に公開
defineExpose({
  boardFrameRef,
  boardSize,
});
</script>

<template>
  <div
    :class="[
      'game-player-layout',
      { 'large-board': largeBoard, 'tall-info': tallInfo },
    ]"
  >
    <!-- 操作セクション（左上 4×7）-->
    <div class="control-section-slot">
      <div class="control-header">
        <div class="back-button-area">
          <slot name="back-button" />
        </div>
        <div class="header-controls">
          <slot name="header-controls" />
        </div>
      </div>
      <div class="control-info-wrapper">
        <slot name="control-info" />
      </div>
    </div>

    <!-- 連珠盤セクション（中央 8×7）-->
    <div
      id="board-anchor"
      ref="boardFrameRef"
      class="board-section-wrapper"
      tabindex="0"
      role="application"
      aria-label="連珠盤"
      aria-describedby="board-instructions"
      style="anchor-name: --board-area"
    >
      <slot
        name="board"
        :board-size="boardSize"
      />
      <p
        id="board-instructions"
        class="visually-hidden"
      >
        WASDキーでカーソル移動、Spaceキーで着手。座標は中心がH8、左下がA1、右上がO15、。
      </p>
    </div>

    <!-- 説明・コントロール部（右側 4×7）-->
    <div class="info-section-slot">
      <slot name="info" />
    </div>

    <!-- セリフ部（下段全幅、中央寄せ）-->
    <div class="dialog-section-slot">
      <slot name="dialog" />
    </div>
  </div>
</template>

<style scoped>
.game-player-layout {
  width: 100%;
  height: 100%;
  display: grid;
  /* 段の比と間隔。スロットの中身が同じ区切りに揃えるときに参照する
     （指導対局の右パネル: CpuGamePlayer の .info-content.is-coach）。 */
  --game-layout-board-row: 7fr;
  --game-layout-dialog-row: 2fr;
  --game-layout-gap: var(--size-14);
  grid-template-columns: 4fr 8fr 4fr;
  grid-template-rows: var(--game-layout-board-row) var(--game-layout-dialog-row);
  padding: var(--size-14);
  gap: var(--game-layout-gap);
  box-sizing: border-box;
  position: relative;
  overflow: hidden;
}

.control-section-slot {
  grid-column: 1;
  grid-row: 1;
  display: flex;
  flex-direction: column;
  gap: var(--size-12);
  overflow: hidden;
}

/* 左列（overflow: hidden）の残りの高さを越えない。ふだんは中身の高さのまま、
   中身が列より高いときだけ縮む。中身の側は min-height: 0 と overflow-y: auto の
   要素を持ち、そこでスクロールさせる（列の下端で切れて見えなくならないように）。 */
.control-info-wrapper {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.control-header {
  display: flex;
  align-items: center;
  gap: var(--size-8);
}

.back-button-area {
  flex: 1;
  min-width: 0;
  container-type: inline-size;
}

.header-controls {
  display: flex;
  align-items: center;
  gap: var(--size-8);
  flex-shrink: 0;
}

.board-section-wrapper {
  grid-column: 2;
  grid-row: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  min-height: 0;
  position: relative;
  outline-offset: var(--size-2);
}

.board-section-wrapper:focus-visible {
  outline: var(--size-2) solid var(--color-primary);
  border-radius: var(--size-4);
}

.info-section-slot {
  grid-column: 3;
  grid-row: 1;
  overflow-y: auto;
}

.dialog-section-slot {
  grid-column: 1 / -1;
  grid-row: 2;
  display: flex;
  justify-content: center;
  min-height: 0;
}

/* 右の説明部を下端まで伸ばす */
.tall-info .info-section-slot {
  grid-row: 1 / -1;
}

.tall-info .dialog-section-slot {
  grid-column: 1 / 3;
}

/* 盤面拡大モード */
.game-player-layout.large-board {
  grid-template-columns: 2fr 9fr 5fr;
  grid-template-rows: 1fr;
}

.large-board .control-info-wrapper {
  display: none;
}

.large-board .dialog-section-slot {
  display: none;
}
</style>
