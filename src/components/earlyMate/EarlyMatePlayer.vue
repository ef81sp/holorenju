<script setup lang="ts">
/**
 * 序盤即詰み問題の画面（メニューの「問題」）
 *
 * 1 問は 2 段。受け（相手の活三を止める手を選ぶ）と、任意の詰み（誤着が打たれた
 * 局面を、攻め側として棒四・四四まで打つ）。進行の中身は `composables/earlyMateFlow`。
 *
 * 段が変わっても部品の位置が動かないよう、ボタンは出し入れせずに有効・無効を
 * 切り替え、問題文と「考え中」は高さを固定する。
 */
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";

import type { CharacterType } from "@/types/character";
import type { Position } from "@/types/game";

import CharacterDialog from "@/components/character/CharacterDialog.vue";
import CompactCharacterDialog from "@/components/character/CompactCharacterDialog.vue";
import BackButton from "@/components/common/BackButton.vue";
import CutinOverlay, {
  type CutinType,
} from "@/components/common/CutinOverlay.vue";
import GamePlayerLayout from "@/components/common/GamePlayerLayout.vue";
import SettingsControl from "@/components/common/SettingsControl.vue";
import RenjuBoard, {
  type StoneLabel,
} from "@/components/game/RenjuBoard/RenjuBoard.vue";
import { useCutinDisplay } from "@/composables/useCutinDisplay";
import { useKeyboardNavigation } from "@/composables/useKeyboardNavigation";
import { defenseSideOf, jushuTypeOf } from "@/logic/earlyMate/earlyMateProblem";
import { useAppStore } from "@/stores/appStore";
import { useBoardStore, type Mark } from "@/stores/boardStore";
import { useDialogStore } from "@/stores/dialogStore";
import { useEarlyMateProgressStore } from "@/stores/earlyMateProgressStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import type { FlowMark } from "./composables/earlyMateFlow";

import { useEarlyMateFlow } from "./composables/useEarlyMateFlow";
// oxlint-disable-next-line consistent-type-imports
import EarlyMatePickerDialog from "./EarlyMatePickerDialog.vue";
import EarlyMateProblemInfo from "./EarlyMateProblemInfo.vue";

const appStore = useAppStore();
const boardStore = useBoardStore();
const dialogStore = useDialogStore();
const progressStore = useEarlyMateProgressStore();
const preferencesStore = usePreferencesStore();
// カットイン（あっぱれ・ざんねん）。受けを答えたときと、詰ませたときに出す
const cutinRef = ref<InstanceType<typeof CutinOverlay> | null>(null);
const cutinType = ref<CutinType>("win");
const { isCutinVisible, showCutin } = useCutinDisplay(cutinRef);
const { flow, loading, loadFailed } = useEarlyMateFlow(async (type) => {
  cutinType.value = type;
  // 種類の切り替えが描画されてから出す（先に出すと、前の種類が一瞬見える）
  await nextTick();
  showCutin(type);
});

const layoutRef = ref<InstanceType<typeof GamePlayerLayout> | null>(null);
const pickerRef = ref<InstanceType<typeof EarlyMatePickerDialog> | null>(null);

const GUIDE: CharacterType = "fubuki";

/**
 * 盤面拡大（設定の「盤面拡大モード」）。盤を大きくし、左の欄の見出しと下の吹き出しを
 * 右の欄にまとめる。対象の絞り込み（対局だけ・問題だけ）には依らず、オンなら広げる。
 */
const isLargeBoard = computed(() => preferencesStore.largeBoardEnabled);
const SIDE_NAME = { black: "黒番", white: "白番" } as const;

/** 見出しに出す、問題の説明。 */
const meta = computed(() => {
  const problem = flow.problem.value;
  if (!problem) {
    return "";
  }
  return `${problem.jushu}（${jushuTypeOf(problem.jushu)}）・${SIDE_NAME[defenseSideOf(problem)]}・${problem.shape}`;
});

/** 石に書く文字（黒石には白、白石には黒）。 */
const stoneLabels = computed(() => {
  const labels = new Map<string, StoneLabel>();
  for (const stone of flow.stones.value) {
    labels.set(`${stone.position.row},${stone.position.col}`, {
      text: stone.label,
      color: stone.color === "black" ? "#ffffff" : "#000000",
    });
  }
  return labels;
});

/**
 * 進行の印を、盤の印に直す。正着は丸、誤着と禁手は ×、ヒントは丸。
 * 正着と誤着は、印の上に文字を添える（2 文字以上の文字は印の上に出る）。
 */
const MARK_STYLE: Record<
  FlowMark["kind"],
  { markType: Mark["markType"]; label?: string }
> = {
  right: { markType: "circle", label: "正着" },
  mistake: { markType: "cross", label: "誤着" },
  hint: { markType: "circle" },
  forbidden: { markType: "cross" },
};
const boardMarks = computed<Mark[]>(() =>
  flow.marks.value.map((mark) => ({
    id: mark.id,
    positions: [mark.position],
    placedAtDialogueIndex: -1,
    ...MARK_STYLE[mark.kind],
  })),
);

const isBoardDisabled = computed(() => !flow.canPlace.value);

/** 左の欄に出す問題文。 */
const statement = computed(() => {
  if (loadFailed.value) {
    return "問題を読み込めませんでした。";
  }
  return loading.value ? "読み込み中" : flow.statement.value;
});

function handlePlace(position: Position): void {
  flow.place(position).catch((error: unknown) => {
    console.error("序盤即詰み問題: 着手の処理に失敗しました", error);
  });
}

function run(action: () => Promise<void>): void {
  action().catch((error: unknown) => {
    console.error("序盤即詰み問題: 操作の処理に失敗しました", error);
  });
}

const keyboardNav = useKeyboardNavigation(
  () => handlePlace({ ...keyboardNav.cursorPosition.value }),
  undefined,
  isBoardDisabled,
);

function handleEscapeKey(event: KeyboardEvent): void {
  // カットインの間のキーは、カットインを閉じるのに使う
  if (isCutinVisible.value) {
    return;
  }
  // ダイアログが開いている間の Esc は、ダイアログを閉じるのに使う
  if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    appStore.goToProblemList();
  }
}

onMounted(async () => {
  // 盤は石を 2 系統（props とストア）で描く。前の画面の石や印を残さない
  boardStore.resetAll();
  await nextTick();
  const boardElement = layoutRef.value?.boardFrameRef;
  if (boardElement) {
    keyboardNav.attachKeyListener(boardElement);
    boardElement.focus({ focusVisible: false } as FocusOptions);
  }
  window.addEventListener("keydown", handleEscapeKey);
});

onUnmounted(() => {
  keyboardNav.detachKeyListener();
  window.removeEventListener("keydown", handleEscapeKey);
});
</script>

<template>
  <div class="early-mate-player">
    <h1 class="visually-hidden">序盤即詰</h1>
    <GamePlayerLayout
      ref="layoutRef"
      :large-board="isLargeBoard"
    >
      <template #back-button>
        <BackButton @back="appStore.goToProblemList()" />
      </template>

      <template #header-controls>
        <SettingsControl />
      </template>

      <template #control-info>
        <EarlyMateProblemInfo
          :problem-id="flow.problem.value?.id ?? null"
          :meta="meta"
          :statement="statement"
          :thinking="flow.thinking.value"
        />
      </template>

      <template #board="{ boardSize }">
        <RenjuBoard
          :disabled="isBoardDisabled"
          :stage-size="boardSize"
          :player-color="flow.sideToMove.value"
          :board-state="flow.board.value"
          :stone-labels="stoneLabels"
          :marks="boardMarks"
          :cursor-position="
            keyboardNav.isCursorActivated.value
              ? keyboardNav.cursorPosition.value
              : undefined
          "
          @place-stone="handlePlace"
        />
        <CutinOverlay
          ref="cutinRef"
          :type="cutinType"
          :anchor="'board-anchor'"
        />
      </template>

      <template #info>
        <div
          class="info"
          :class="{ 'is-large': isLargeBoard }"
        >
          <!-- 盤面拡大のときは、左の欄の見出しと下の吹き出しをここへ出す -->
          <template v-if="isLargeBoard">
            <EarlyMateProblemInfo
              :problem-id="flow.problem.value?.id ?? null"
              :meta="meta"
              :statement="statement"
              :thinking="flow.thinking.value"
              compact
            />
            <div
              class="guide-compact"
              aria-live="polite"
            >
              <CompactCharacterDialog
                v-if="dialogStore.currentMessage"
                :message="dialogStore.currentMessage"
              />
            </div>
          </template>
          <div class="actions">
            <button
              type="button"
              class="action"
              :class="{ 'is-primary': flow.canStartMate.value }"
              :disabled="!flow.canStartMate.value"
              @click="flow.startMate()"
            >
              詰ます
            </button>
            <button
              type="button"
              class="action"
              :class="{ 'is-primary': flow.finished.value }"
              :disabled="loading"
              @click="flow.next()"
            >
              次の問題
            </button>
            <button
              type="button"
              class="action"
              :disabled="!flow.canHint.value"
              @click="flow.hint()"
            >
              ヒント
            </button>
            <button
              type="button"
              class="action"
              :disabled="!flow.canHint.value"
              @click="run(flow.replay)"
            >
              手順を見る
            </button>
            <button
              type="button"
              class="action"
              :class="{ 'is-primary': flow.phase.value === 'lost' }"
              :disabled="!flow.canRetry.value"
              @click="flow.retry()"
            >
              やり直す
            </button>
            <button
              type="button"
              class="action"
              :disabled="loading"
              @click="pickerRef?.showModal()"
            >
              問題を選ぶ
            </button>
          </div>
        </div>
      </template>

      <template #dialog>
        <!-- フブキの台詞が答え合わせの中身なので、変わるたびに読み上げる -->
        <div
          class="guide"
          aria-live="polite"
        >
          <CharacterDialog
            :message="dialogStore.currentMessage"
            hide-navigation
            :left-character="{
              character: GUIDE,
              emotion: dialogStore.currentMessage?.emotion ?? 0,
              isActive: true,
            }"
          />
        </div>
      </template>
    </GamePlayerLayout>

    <EarlyMatePickerDialog
      ref="pickerRef"
      v-model:filter="flow.filter.value"
      :all="flow.problems.value"
      :filtered="flow.filtered.value"
      :current-id="flow.problem.value?.id ?? null"
      :record-of="progressStore.recordOf"
      @select="flow.start"
    />
  </div>
</template>

<style scoped>
.early-mate-player {
  width: 100%;
  height: 100%;
}

.guide {
  display: flex;
  justify-content: center;
  width: 100%;
  height: 100%;
}

.info {
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  padding: var(--size-8);
}

.info.is-large {
  gap: var(--size-8);
}

/* 台詞の出入りでボタンが動かないよう、吹き出しの場所を取っておき、ボタンは下端に置く */
.guide-compact {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
}

.is-large .actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--size-6);
}

.action {
  padding: var(--size-8) var(--size-12);
  border: var(--size-2) solid var(--color-border-heavy);
  border-radius: var(--size-8);
  background: var(--color-bg-white);
  font: inherit;
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s;
}

.action:hover:not(:disabled),
.action:focus-visible {
  border-color: var(--color-fubuki-600);
  background: var(--color-fubuki-100);
}

.action.is-primary {
  border-color: var(--color-fubuki-600);
  background: var(--color-fubuki-600);
  color: var(--color-bg-white);
}

.action.is-primary:hover:not(:disabled),
.action.is-primary:focus-visible {
  background: var(--color-fubuki-700);
}

.action:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
