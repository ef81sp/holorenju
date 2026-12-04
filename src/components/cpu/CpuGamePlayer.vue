<script setup lang="ts">
/**
 * CPU対戦画面
 *
 * ScenarioPlayerと同じグリッドレイアウトを使用
 * CPUはWeb Worker経由で非同期実行してUIブロッキングを回避
 */

import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";

import CharacterSprite from "@/components/character/CharacterSprite.vue";
import CompactCharacterDialog from "@/components/character/CompactCharacterDialog.vue";
import BackButton from "@/components/common/BackButton.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import CutinOverlay from "@/components/common/CutinOverlay.vue";
import DialogText from "@/components/common/DialogText.vue";
import FeatureConfirmDialog from "@/components/common/FeatureConfirmDialog.vue";
import GamePlayerLayout from "@/components/common/GamePlayerLayout.vue";
import SettingsControl from "@/components/common/SettingsControl.vue";
import RenjuBoard, {
  type StoneLabel,
} from "@/components/game/RenjuBoard/RenjuBoard.vue";
import { useBoardAnnouncer } from "@/composables/useBoardAnnouncer";
import { useCutinDisplay } from "@/composables/useCutinDisplay";
import { useKeyboardNavigation } from "@/composables/useKeyboardNavigation";
import { THREAT_VIEW_ID } from "@/logic/cpu/coach/coachExplanation";
import { useAppStore } from "@/stores/appStore";
import { useBoardStore, type Mark } from "@/stores/boardStore";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { useDialogStore } from "@/stores/dialogStore";
import { usePreferencesStore } from "@/stores/preferencesStore";
import { CHARACTER_DISPLAY_NAMES } from "@/types/character";

import CoachSidePanel from "./CoachSidePanel.vue";
import { useCpuDialogue } from "./composables/useCpuDialogue";
import { useCpuGameFlow } from "./composables/useCpuGameFlow";
import { useCpuPlayer } from "./composables/useCpuPlayer";
import { useForbiddenMark } from "./composables/useForbiddenMark";
import CpuCharacterPanel from "./CpuCharacterPanel.vue";
import CpuDebugInfo from "./CpuDebugInfo.vue";
import CpuGameStatus from "./CpuGameStatus.vue";

const appStore = useAppStore();
const cpuGameStore = useCpuGameStore();
const boardStore = useBoardStore();
const dialogStore = useDialogStore();
const preferencesStore = usePreferencesStore();

// CPU Player (Web Worker経由)
const { isThinking, lastResponse, generation, requestMove } = useCpuPlayer();

// セリフ・表情管理
const {
  cpuCharacter,
  currentEmotion,
  showDialogue,
  showCoachMessage,
  clearDialogue,
  initCharacter,
} = useCpuDialogue();

// 吹き出しの顔と名前は、出ているセリフの話し手に合わせる
// （指導のセリフは、対局相手がみこでもフブキが話す）
const dialogSpeaker = computed(
  () => dialogStore.currentMessage?.character ?? cpuCharacter.value,
);
const dialogSpeakerStyle = computed(() =>
  dialogSpeaker.value === "fubuki"
    ? {
        name: CHARACTER_DISPLAY_NAMES.fubuki,
        bg: "var(--color-fubuki-bg)",
        primary: "var(--color-fubuki-primary)",
      }
    : {
        name: CHARACTER_DISPLAY_NAMES.miko,
        bg: "var(--color-miko-bg)",
        primary: "var(--color-miko-primary)",
      },
);
const dialogEmotion = computed(
  () => dialogStore.currentMessage?.emotion ?? currentEmotion.value,
);

// 禁手マーク表示
const { showForbiddenMark, clearForbiddenMark } = useForbiddenMark();

// CPUの着手マークを宣言的に計算
// boardStore.marksには禁手マークが含まれるため、それと結合
const displayMarks = computed<Mark[]>(() => {
  const marks: Mark[] = [...boardStore.marks];

  // CPUの最後の着手位置があれば、circleマークを追加
  const cpuPos = cpuGameStore.lastCpuMovePosition;
  if (cpuPos) {
    marks.push({
      id: "cpu-last-move",
      positions: [cpuPos],
      markType: "circle",
      placedAtDialogueIndex: -2,
    });
  }

  return marks;
});

// 指導対局の「攻めの流れ」仮石（振り返りツールと同じ石+番号表示）。
// 空点にのみ合成する（実石を上書きしない）。
// 「詰みの流れ」の間は実手の石を外す（着手前の局面からの手順を見せる）。
const displayBoardState = computed(() => {
  const stones = flowStones.value;
  const hidden = hiddenStone.value;
  if (stones.length === 0 && !hidden) {
    return boardStore.board;
  }
  const board = boardStore.board.map((row) => [...row]);
  if (hidden) {
    const row = board[hidden.row];
    if (row) {
      row[hidden.col] = null;
    }
  }
  for (const stone of stones) {
    if (!board[stone.position.row]?.[stone.position.col]) {
      const row = board[stone.position.row];
      if (row) {
        row[stone.position.col] = stone.color;
      }
    }
  }
  return board;
});

// 仮石の通し番号ラベル。
const stoneLabels = computed<Map<string, StoneLabel>>(() => {
  const labels = new Map<string, StoneLabel>();
  for (const stone of flowStones.value) {
    labels.set(`${stone.position.row},${stone.position.col}`, {
      text: stone.label,
      color: stone.color === "black" ? "#ffffff" : "#000000",
    });
  }
  return labels;
});

// レイアウトコンポーネントの参照
const layoutRef = ref<InstanceType<typeof GamePlayerLayout> | null>(null);

// カットイン
const cutinRef = ref<InstanceType<typeof CutinOverlay> | null>(null);
const { isCutinVisible, showCutin, hideCutin } = useCutinDisplay(cutinRef);

// 戻る確認ダイアログ
const confirmDialogRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

// プレイヤーの石色
const playerColor = computed(() => cpuGameStore.playerColor);

// 盤面読み上げ（初期化順の都合で keyboardNav の後に生成する。
// 対局フロー composable へは getter 経由で遅延注入する）
let boardAnnouncer: ReturnType<typeof useBoardAnnouncer> | undefined =
  undefined;

// 対局進行ロジック（着手・CPU応手・終局・待った・リマッチ・指導対局）
const {
  isBoardDisabled,
  cutinType,
  isCoachActive,
  isCoachAwaitingContinue,
  advanceCoachMessage,
  explanationViews,
  activeViewId,
  selectExplanationView,
  flowStones,
  glossaryEntries,
  flowBranchPoints,
  hiddenStone,
  selectFlowBranch,
  startGame,
  handlePlaceStone,
  handleUndo,
  handleRematch,
  handleOpenReview,
  selectCoachChoice,
  cancelCoach,
} = useCpuGameFlow({
  requestMove,
  isThinking,
  cpuGeneration: generation,
  showDialogue,
  showCoachMessage,
  clearDialogue,
  cpuCharacter,
  initCharacter,
  showForbiddenMark,
  clearForbiddenMark,
  showCutin,
  hideCutin,
  isCutinVisible,
  getBoardAnnouncer: () => boardAnnouncer,
});

// キーボード操作（WASD + Space/Enter で石配置）
const keyboardNav = useKeyboardNavigation(
  () => handlePlaceStone({ ...keyboardNav.cursorPosition.value }),
  undefined,
  isBoardDisabled,
  () => boardAnnouncer?.announceCursorMove(),
);

// 盤面読み上げ（ARIAライブリージョン）
boardAnnouncer = useBoardAnnouncer({
  board: computed(() => boardStore.board),
  cursorPosition: keyboardNav.cursorPosition,
  isCursorActivated: keyboardNav.isCursorActivated,
});

// Escキー用の追加ハンドラー
function handleEscapeKey(event: KeyboardEvent): void {
  if (isCutinVisible.value) {
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    showBackConfirmDialog();
  }
}

/**
 * 指導の解説は1メッセージずつ見せる（吹き出しに 2〜3 行しか入らないため）。
 * 続きがあるときは Space / Enter でも送れるようにする（盤は介入中 disabled
 * なので着手キーとは競合しない）。
 */
function handleCoachAdvanceKey(event: KeyboardEvent): void {
  if (isCutinVisible.value) {
    return;
  }
  if (event.key !== " " && event.key !== "Enter") {
    return;
  }
  // 盤面拡大: 介入の間は、セリフのページ送りも同じキーで行う。
  if (isLargeBoard.value && isCoachActive.value) {
    event.preventDefault();
    compactDialogRef.value?.advance();
    return;
  }
  if (isCoachAwaitingContinue.value) {
    event.preventDefault();
    advanceCoachMessage();
  }
}

// ゲーム開始
onMounted(async () => {
  startGame();

  await nextTick();
  const boardElement = layoutRef.value?.boardFrameRef;
  if (boardElement) {
    keyboardNav.attachKeyListener(boardElement);
    boardElement.focus({ focusVisible: false } as FocusOptions);
  }
  window.addEventListener("keydown", handleEscapeKey);
  window.addEventListener("keydown", handleCoachAdvanceKey);

  // 盤面拡大確認ダイアログ
  if (
    !preferencesStore.largeBoardHasBeenAsked &&
    !preferencesStore.largeBoardEnabled
  ) {
    largeBoardConfirmRef.value?.showModal();
  }
});

onUnmounted(() => {
  keyboardNav.detachKeyListener();
  window.removeEventListener("keydown", handleEscapeKey);
  window.removeEventListener("keydown", handleCoachAdvanceKey);
  // セリフをクリア
  dialogStore.reset();
});

// 戻る確認ダイアログを表示
function showBackConfirmDialog(): void {
  // ゲーム終了後は確認不要
  if (cpuGameStore.isGameOver) {
    handleConfirmBack();
    return;
  }
  confirmDialogRef.value?.showModal();
}

// 戻る確認
function handleConfirmBack(): void {
  // 進行中の指導評価があれば打ち切る（保留応手の破棄と worker 後始末）。
  cancelCoach();
  cpuGameStore.resetGame();
  appStore.goToCpuSetup();
}

// 指導介入の選択（打ち直す / このまま進む）
function handleCoachChoice(choiceId: string): void {
  selectCoachChoice(choiceId);
}

// 盤面拡大確認ダイアログ
const largeBoardConfirmRef = ref<InstanceType<
  typeof FeatureConfirmDialog
> | null>(null);

function handleLargeBoardEnable(): void {
  preferencesStore.largeBoardEnabled = true;
  preferencesStore.largeBoardHasBeenAsked = true;
}

function handleLargeBoardDismiss(): void {
  preferencesStore.largeBoardHasBeenAsked = true;
}

// 盤面拡大モード
const isLargeBoard = computed(() => preferencesStore.isLargeBoardForCpuPlay);

/** 受けの欄の見出し。「相手の攻め」では、受けるのは自分。 */
const branchTitle = computed(() =>
  activeViewId.value === THREAT_VIEW_ID
    ? "自分の受けを選ぶ"
    : "相手の受けを選ぶ",
);

/** 盤面拡大の吹き出しの 1 ページの行数 */
const COMPACT_DIALOG_PAGE_LINES = 3;
const compactDialogRef = ref<InstanceType<
  typeof CompactCharacterDialog
> | null>(null);

/**
 * 指導の解説を出している間か（介入から、打ち直し待ちのガイドが終わるまで）。
 *
 * 終局は含めない。打ち直しの手で勝つと解説の表示が残るが、終局の操作
 * （もう一度・振り返り）を隠してはいけない。
 */
const isCoachExplaining = computed(
  () =>
    cpuGameStore.coachEnabled &&
    !cpuGameStore.isGameOver &&
    (explanationViews.value.length > 0 ||
      (dialogStore.currentMessage?.choices?.length ?? 0) > 0),
);

/** 終局の結果を、指導対局の右パネル（選択肢の場所）に出すか */
const showResultInCoachPanel = computed(
  () =>
    cpuGameStore.coachEnabled && cpuGameStore.isGameOver && !isLargeBoard.value,
);

// ゲーム終了メッセージ
const gameEndMessage = computed(() => {
  if (!cpuGameStore.isGameOver) {
    return "";
  }
  if (cpuGameStore.winner === cpuGameStore.playerColor) {
    return "あなたの勝ち！";
  }
  if (cpuGameStore.winner === cpuGameStore.cpuColor) {
    return "相手の勝ち...";
  }
  return "引き分け";
});
</script>

<template>
  <div class="cpu-game-player">
    <h1 class="visually-hidden">ホロメン対戦</h1>
    <GamePlayerLayout
      ref="layoutRef"
      :large-board="isLargeBoard"
      :tall-info="cpuGameStore.coachEnabled"
    >
      <template #back-button>
        <BackButton @back="showBackConfirmDialog" />
      </template>

      <template #header-controls>
        <SettingsControl />
      </template>

      <template #control-info>
        <CpuGameStatus />
      </template>

      <template #board="{ boardSize }">
        <RenjuBoard
          :disabled="isBoardDisabled"
          :stage-size="boardSize"
          :player-color="playerColor"
          :board-state="displayBoardState"
          :occupancy-board-state="boardStore.board"
          :stone-labels="stoneLabels"
          :hidden-stone="hiddenStone ?? undefined"
          :marks="displayMarks"
          :cursor-position="
            keyboardNav.isCursorActivated.value
              ? keyboardNav.cursorPosition.value
              : undefined
          "
          @place-stone="handlePlaceStone"
        />
        <CutinOverlay
          ref="cutinRef"
          :type="cutinType"
          :anchor="'board-anchor'"
        />
      </template>

      <template #info>
        <div
          class="info-content"
          :class="{
            'large-board-info': isLargeBoard,
            'is-coach': cpuGameStore.coachEnabled && !isLargeBoard,
          }"
        >
          <!-- 拡大モード時: CpuGameStatus を右パネル上部に移動 -->
          <CpuGameStatus
            v-if="isLargeBoard"
            compact
            :hide-history="isCoachExplaining"
          />
          <!-- キャラクター表示（通常モードのみ）。指導対局では出さない
               （下の吹き出しの左に同じ顔が出るので二重になる） -->
          <CpuCharacterPanel
            v-if="!isLargeBoard && !cpuGameStore.coachEnabled"
            :character="cpuCharacter"
            :emotion-id="currentEmotion"
          />
          <!-- 拡大モード時: ダイアログを右パネルに統合 -->
          <!-- 長いセリフは 3 行ずつのページ送り（列の高さを他の欄に譲る）。
               指導の解説に続きがあるときは、最後のページで押すと次へ送る -->
          <CompactCharacterDialog
            v-if="isLargeBoard && dialogStore.currentMessage"
            ref="compactDialogRef"
            :message="dialogStore.currentMessage"
            :page-lines="COMPACT_DIALOG_PAGE_LINES"
            :can-continue="isCoachAwaitingContinue"
            @continue="advanceCoachMessage"
          />

          <!-- 指導対局の右パネル（解説の切り替え・相手の受け・用語・選択肢）。
               指導オフの対局では出さない。 -->
          <CoachSidePanel
            v-if="cpuGameStore.coachEnabled"
            :views="explanationViews"
            :active-view-id="activeViewId"
            :branch-points="flowBranchPoints"
            :branch-title="branchTitle"
            :glossary-entries="glossaryEntries"
            :choices="dialogStore.currentMessage?.choices"
            :compact="isLargeBoard"
            @select-view="selectExplanationView"
            @select-branch="selectFlowBranch"
            @choose="handleCoachChoice"
          >
            <!-- 終局の結果。下の段は対局の操作で埋まるので、選択肢の場所に出す -->
            <template
              v-if="showResultInCoachPanel"
              #footer
            >
              <div class="game-result">
                <p class="result-message">{{ gameEndMessage }}</p>
                <p class="result-moves">{{ cpuGameStore.moveCount }}手</p>
              </div>
            </template>
          </CoachSidePanel>

          <!-- 盤より下の段に置くもの（指導対局では、上の段を盤の高さに揃える） -->
          <div class="info-lower">
            <div class="game-controls">
              <!-- 盤面拡大の指導対局では、介入の間は出さない（押せない間の場所を解説に回す） -->
              <button
                v-if="!(isLargeBoard && isCoachActive)"
                class="control-button"
                :disabled="!cpuGameStore.canUndo || isThinking || isCoachActive"
                @click="handleUndo"
              >
                待った
              </button>
              <div
                v-if="!(isLargeBoard && isCoachExplaining)"
                class="endgame-controls"
              >
                <button
                  v-if="cpuGameStore.isGameOver"
                  class="control-button primary"
                  @click="handleRematch"
                >
                  もう一度
                </button>
                <button
                  v-if="cpuGameStore.isGameOver"
                  class="control-button"
                  @click="handleOpenReview"
                >
                  振り返り
                </button>
              </div>
            </div>

            <!-- CPUデバッグ情報 -->
            <CpuDebugInfo
              v-if="preferencesStore.showCpuInfo"
              :response="lastResponse"
            />

            <!-- ゲーム終了時のメッセージ（通常モードのみ） -->
            <div
              v-if="
                cpuGameStore.isGameOver &&
                !isLargeBoard &&
                !showResultInCoachPanel
              "
              class="game-result"
            >
              <p class="result-message">{{ gameEndMessage }}</p>
              <p class="result-moves">{{ cpuGameStore.moveCount }}手</p>
            </div>
          </div>
        </div>
      </template>

      <template #dialog>
        <div
          v-if="!isLargeBoard && dialogStore.currentMessage"
          class="character-dialog"
          :class="{ 'is-two-column': cpuGameStore.coachEnabled }"
        >
          <div
            class="dialog-avatar"
            :style="{ backgroundColor: dialogSpeakerStyle.bg }"
          >
            <CharacterSprite
              :character="dialogSpeaker"
              :emotion-id="dialogEmotion"
              :is-active="true"
            />
          </div>
          <div
            class="dialog-bubble"
            :class="{ 'is-clickable': isCoachAwaitingContinue }"
            :style="{ borderColor: dialogSpeakerStyle.primary }"
            @click="advanceCoachMessage"
          >
            <div
              class="dialog-character-name"
              :style="{ color: dialogSpeakerStyle.primary }"
            >
              {{ dialogSpeakerStyle.name }}
            </div>
            <div class="dialog-scroll">
              <div class="dialog-text-wrapper">
                <DialogText :nodes="dialogStore.currentMessage.text" />
              </div>
            </div>
            <!-- 指導の解説に続きがあるときの送りインジケータ -->
            <div
              v-if="isCoachAwaitingContinue"
              class="dialog-continue"
            >
              ▼
            </div>
          </div>
        </div>
        <div
          v-else-if="!isLargeBoard"
          class="help-text"
        >
          <p v-if="!cpuGameStore.isGameOver && cpuGameStore.isPlayerTurn">
            盤面をクリック、またはWASDキー+Spaceで石を置けます
          </p>
          <p v-else-if="!cpuGameStore.isGameOver && !cpuGameStore.isPlayerTurn">
            考え中です...
          </p>
        </div>
      </template>
    </GamePlayerLayout>

    <!-- 盤面読み上げ用ARIAライブリージョン -->
    <div
      aria-live="polite"
      class="visually-hidden"
    >
      {{ boardAnnouncer?.politeMessage.value }}
    </div>
    <div
      aria-live="assertive"
      class="visually-hidden"
    >
      {{ boardAnnouncer?.assertiveMessage.value }}
    </div>

    <!-- 盤面拡大確認ダイアログ -->
    <FeatureConfirmDialog
      ref="largeBoardConfirmRef"
      title="盤面拡大設定"
      message="盤面を拡大して表示しますか？"
      note="この設定は後から設定画面で変更できます"
      primary-text="拡大する"
      secondary-text="そのまま"
      @primary="handleLargeBoardEnable"
      @secondary="handleLargeBoardDismiss"
    />

    <!-- 戻る確認ダイアログ -->
    <ConfirmDialog
      ref="confirmDialogRef"
      title="対局を中断しますか？"
      message="現在の対局を終了して、設定画面に戻ります。"
      confirm-text="戻る"
      cancel-text="続ける"
      @confirm="handleConfirmBack"
    />
  </div>
</template>

<style scoped>
.cpu-game-player {
  width: 100%;
  height: 100%;
}

/* 左の列: 対局状況の下の残りを棋譜の欄に渡し、長い棋譜は欄の中でスクロールさせる
   （包みが block のままだと欄が伸び続け、列の下端で切れる）。 */
:deep(.control-info-wrapper) {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
  flex: 1;
  min-height: 0;
}

/* 棋譜の欄は中身の高さまで（短いうちは列の下端まで伸ばさない）。 */
:deep(.control-info-wrapper .move-history-card) {
  flex: 0 1 auto;
}

.info-content {
  display: flex;
  flex-direction: column;
  gap: var(--size-16);
  padding: var(--size-12);
  height: 100%;
  box-sizing: border-box;
}

.info-content.large-board-info {
  gap: var(--size-8);
  overflow-y: auto;
}

/* 対局の操作は列の下端に置く（上の欄の出入りで動かさない）。 */
.info-content.large-board-info .game-controls {
  margin-top: auto;
}

/* 通常は包みを無いものとして扱い、中身を .info-content の並びにそのまま入れる。 */
.info-lower {
  display: contents;
}

/* 指導対局: 右の列は盤の段とセリフの段をまたぐ（GamePlayerLayout の tallInfo）。
   列の中を外側と同じ段の比・同じ間隔（GamePlayerLayout の変数）で区切り、上の段（解説・選択肢）の上端と下端を
   盤に揃える。待ったなどは下の段に置く。 */
.info-content.is-coach {
  display: grid;
  grid-template-rows:
    minmax(0, var(--game-layout-board-row))
    minmax(0, var(--game-layout-dialog-row));
  gap: var(--game-layout-gap);
  padding: 0 var(--size-12);
}

.info-content.is-coach > .coach-panel {
  min-height: 0;
  overflow-y: auto;
}

.info-content.is-coach > .info-lower {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
  min-height: 0;
  overflow-y: auto;
}

.game-controls {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
}

.endgame-controls {
  display: flex;
  gap: var(--size-8);
  min-height: var(--size-48);
}

.endgame-controls .control-button {
  flex: 1;
}

.control-button {
  padding: var(--size-12) var(--size-16);
  background: var(--color-background-secondary);
  border: 2px solid var(--color-border-light);
  border-radius: var(--size-8);
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: all 0.2s;
}

.control-button:hover:not(:disabled) {
  background: var(--color-background-hover);
  border-color: var(--color-primary);
}

.control-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.control-button.primary {
  background: var(--gradient-button-primary);
  border-color: transparent;
  color: var(--color-text-primary);
}

.control-button.primary:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(95, 222, 236, 0.4);
}

.game-result {
  flex-shrink: 0;
  margin-top: auto;
  padding: var(--size-16);
  background: var(--color-background-secondary);
  border-radius: var(--size-12);
  text-align: center;
}

.result-message {
  font-size: var(--size-20);
  font-weight: 700;
  color: var(--color-text-primary);
  margin: 0 0 var(--size-8) 0;
}

.result-moves {
  font-size: var(--size-14);
  color: var(--color-text-secondary);
  margin: 0;
}

.help-text {
  padding: var(--size-12);
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
  text-align: center;
}

.help-text p {
  margin: 0;
  font-size: var(--size-14);
  color: var(--color-text-secondary);
}

.character-dialog {
  display: grid;
  grid-template-columns: 4fr 8fr 4fr;
  /* 行を親の高さに固定する。既定の auto だと長いセリフで行が押し広げられ、
     吹き出しが 960x540 の下端をはみ出して文字が切れる（溢れた分は
     .dialog-bubble 側でスクロールさせる）。 */
  grid-template-rows: minmax(0, 1fr);
  gap: var(--size-12);
  align-items: stretch;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
}

/* 右パネルが下端まで伸びるとき（指導対局）は、右の空き列を持たない。 */
.character-dialog.is-two-column {
  grid-template-columns: 4fr 8fr;
}

.dialog-avatar {
  grid-column: 1;
  justify-self: end;
  align-self: flex-start;
  height: calc(100% - var(--size-8));
  aspect-ratio: 1;
  border-radius: var(--size-8);
  border: var(--size-2) solid var(--color-border);
  box-shadow: 0 var(--size-5) var(--size-5) rgba(0, 0, 0, 0.1);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.dialog-bubble {
  grid-column: 2;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  padding: var(--size-8);
  background: white;
  border-radius: var(--size-12);
  border: var(--size-2) solid;
  box-shadow: 0 var(--size-5) var(--size-8) rgba(0, 0, 0, 0.1);
  position: relative;
}

/* 収まらないセリフはこの中でスクロールさせる（画面外に描画させない）。 */
.dialog-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  /* 中のセリフが、この枠の高さ（cqh）から上の余白を決める。 */
  container-type: size;
}

/* 名前は枠の上辺に載せ、枠の中を 3 行ぶん空ける（指導の解説は 3 行になる。
   文字サイズ「大」でも収まるよう、行間も少し詰める）。 */
.dialog-character-name {
  position: absolute;
  top: 0;
  left: var(--size-12);
  transform: translateY(-50%);
  padding: 0 var(--size-8);
  font-size: var(--size-12);
  font-weight: 500;
  line-height: 1.4;
  background: white;
  border: var(--size-2) solid;
  border-radius: var(--size-8);
}

/* セリフは上寄せ。上の余白は「3 行のときに上下が均等になる」量にする
   （枠の高さ − 3 行ぶんの半分。1〜2 行のときも同じ位置から始まる）。 */
.dialog-text-wrapper {
  line-height: 1.4;
  padding-top: max(0px, calc((100cqh - 3lh) / 2));
}

.dialog-text-wrapper :deep(.rich-text) {
  line-height: inherit;
}

.dialog-bubble.is-clickable {
  cursor: pointer;
}

/* 続きがあることを示す三角。押し下げずに右下へ重ねる。 */
.dialog-continue {
  position: absolute;
  right: var(--size-8);
  bottom: var(--size-4);
  font-size: var(--size-12);
  color: var(--color-text-secondary);
  animation: coach-continue-blink 1.2s ease-in-out infinite;
}

@keyframes coach-continue-blink {
  0%,
  100% {
    opacity: 0.3;
  }
  50% {
    opacity: 1;
  }
}

.dialog-text-wrapper {
  font-size: var(--font-size-14);
}
</style>
