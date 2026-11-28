<script setup lang="ts">
/**
 * CPU対戦画面
 *
 * ScenarioPlayerと同じグリッドレイアウトを使用
 * CPUはWeb Worker経由で非同期実行してUIブロッキングを回避
 */

import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";

import BackButton from "@/components/common/BackButton.vue";
import FeatureConfirmDialog from "@/components/common/FeatureConfirmDialog.vue";
import RenjuBoard, {
  type StoneLabel,
} from "@/components/game/RenjuBoard/RenjuBoard.vue";
import CutinOverlay from "@/components/common/CutinOverlay.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import SettingsControl from "@/components/common/SettingsControl.vue";
import GamePlayerLayout from "@/components/common/GamePlayerLayout.vue";
import DialogText from "@/components/common/DialogText.vue";
import CharacterSprite from "@/components/character/CharacterSprite.vue";
import CpuGameStatus from "./CpuGameStatus.vue";
import CpuCharacterPanel from "./CpuCharacterPanel.vue";
import CompactCharacterDialog from "@/components/character/CompactCharacterDialog.vue";
import CpuDebugInfo from "./CpuDebugInfo.vue";
import { useCpuPlayer } from "./composables/useCpuPlayer";
import { useCpuDialogue } from "./composables/useCpuDialogue";
import { useForbiddenMark } from "./composables/useForbiddenMark";
import { useCpuGameFlow } from "./composables/useCpuGameFlow";
import { useBoardAnnouncer } from "@/composables/useBoardAnnouncer";
import { useCutinDisplay } from "@/composables/useCutinDisplay";
import { useKeyboardNavigation } from "@/composables/useKeyboardNavigation";
import { useAppStore } from "@/stores/appStore";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { useBoardStore, type Mark } from "@/stores/boardStore";
import { useDialogStore } from "@/stores/dialogStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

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
const displayBoardState = computed(() => {
  const stones = flowStones.value;
  if (stones.length === 0) {
    return boardStore.board;
  }
  const board = boardStore.board.map((row) => [...row]);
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
  if (!isCoachAwaitingContinue.value || isCutinVisible.value) {
    return;
  }
  if (event.key === " " || event.key === "Enter") {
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
          :stone-labels="stoneLabels"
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
          :class="{ 'large-board-info': isLargeBoard }"
        >
          <!-- 拡大モード時: CpuGameStatus を右パネル上部に移動 -->
          <CpuGameStatus
            v-if="isLargeBoard"
            compact
          />
          <!-- キャラクター表示（通常モードのみ） -->
          <CpuCharacterPanel
            v-if="!isLargeBoard"
            :character="cpuCharacter"
            :emotion-id="currentEmotion"
          />
          <!-- 拡大モード時: ダイアログを右パネルに統合 -->
          <CompactCharacterDialog
            v-if="isLargeBoard && dialogStore.currentMessage"
            :message="dialogStore.currentMessage"
          />

          <!-- 指導対局が有効な対局中のみ、コーチ系UIを常設表示する。
               指導OFFの通常対局では表示しない（従来どおり）。 -->
          <template v-if="cpuGameStore.coachEnabled">
            <!-- 解説の切り替え（要点 / 詰みの流れ / 相手の攻め。08 §4）。
                 表示内容がその都度変わる動的ボタンのため、常設化はせず
                 発生時のみ描画する。打ち直し待ちの間も残す（打ち直す前に
                 詰みの流れを見直せるように）。 -->
            <div
              v-if="explanationViews.length > 1"
              class="coach-views"
            >
              <button
                v-for="view in explanationViews"
                :key="view.id"
                class="control-button coach-view-button"
                :class="{ 'is-active': view.id === activeViewId }"
                @click="selectExplanationView(view.id)"
              >
                {{ view.label }}
              </button>
            </div>

            <!-- 指導介入の選択肢（打ち直す / このまま進む 等）。
                 出たり消えたりでレイアウトが動くのを避けるため常設し、
                 選択肢が無いときは既定ラベルを disabled で表示する。 -->
            <div class="coach-choices">
              <template v-if="dialogStore.currentMessage?.choices?.length">
                <button
                  v-for="choice in dialogStore.currentMessage.choices"
                  :key="choice.id"
                  class="control-button coach-choice-button"
                  @click="handleCoachChoice(choice.id)"
                >
                  {{ choice.text }}
                </button>
              </template>
              <template v-else>
                <button
                  class="control-button coach-choice-button"
                  disabled
                >
                  打ち直す
                </button>
                <button
                  class="control-button coach-choice-button"
                  disabled
                >
                  このまま進む
                </button>
              </template>
            </div>

            <!-- 用語パネル（解説に出てきた連珠用語の一言説明。07）。
                 常設し、用語が無いときはプレースホルダを表示する。 -->
            <div class="coach-glossary">
              <!-- 見出しは置かない: 右カラムは高さが乏しく、「活三 — 説明」の
                   形で内容が自明なため本文にスペースを譲る（2026-08-02 実機）。 -->
              <dl
                v-if="glossaryEntries.length > 0"
                class="coach-glossary-list"
              >
                <template
                  v-for="entry in glossaryEntries"
                  :key="entry.term"
                >
                  <dt class="coach-glossary-term">{{ entry.term }}</dt>
                  <dd class="coach-glossary-text">{{ entry.text }}</dd>
                </template>
              </dl>
              <p
                v-else
                class="coach-glossary-placeholder"
              >
                解説に出てきた連珠用語をここに説明するよ
              </p>
            </div>
          </template>

          <div class="game-controls">
            <button
              class="control-button"
              :disabled="!cpuGameStore.canUndo || isThinking || isCoachActive"
              @click="handleUndo"
            >
              待った
            </button>
            <div class="endgame-controls">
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
            v-if="cpuGameStore.isGameOver && !isLargeBoard"
            class="game-result"
          >
            <p class="result-message">{{ gameEndMessage }}</p>
            <p class="result-moves">{{ cpuGameStore.moveCount }}手</p>
          </div>
        </div>
      </template>

      <template #dialog>
        <div
          v-if="!isLargeBoard && dialogStore.currentMessage"
          class="character-dialog"
        >
          <div
            class="dialog-avatar"
            :style="{
              backgroundColor:
                cpuCharacter === 'fubuki'
                  ? 'var(--color-fubuki-bg)'
                  : 'var(--color-miko-bg)',
            }"
          >
            <CharacterSprite
              :character="cpuCharacter"
              :emotion-id="currentEmotion"
              :is-active="true"
            />
          </div>
          <div
            class="dialog-bubble"
            :class="{ 'is-clickable': isCoachAwaitingContinue }"
            :style="{
              borderColor:
                cpuCharacter === 'fubuki'
                  ? 'var(--color-fubuki-primary)'
                  : 'var(--color-miko-primary)',
            }"
            @click="advanceCoachMessage"
          >
            <div
              class="dialog-character-name"
              :style="{
                color:
                  cpuCharacter === 'fubuki'
                    ? 'var(--color-fubuki-primary)'
                    : 'var(--color-miko-primary)',
              }"
            >
              {{ cpuCharacter === "fubuki" ? "フブキ" : "みこ" }}
            </div>
            <div class="dialog-text-wrapper">
              <DialogText :nodes="dialogStore.currentMessage.text" />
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

.info-content {
  display: flex;
  flex-direction: column;
  gap: var(--size-16);
  padding: var(--size-12);
  height: 100%;
}

.info-content.large-board-info {
  gap: var(--size-8);
  overflow-y: auto;
}

.game-controls {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
}

.coach-choices {
  display: flex;
  gap: var(--size-8);
}

/* 解説の切り替え。選択肢より小さく、縦積みにせず1行に収める。 */
.coach-views {
  display: flex;
  gap: var(--size-4);
}

.coach-view-button {
  flex: 1;
  padding: var(--size-8) var(--size-4);
  font-size: var(--size-12);
}

.coach-view-button.is-active {
  background: var(--gradient-button-primary);
  border-color: transparent;
  font-weight: 500;
}

.coach-choice-button {
  flex: 1;
}

/* 用語パネル（右パネル下部。学習シナリオの情報パネルに寄せた見た目）。 */
.coach-glossary {
  padding: var(--size-8);
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
  /* 高さ100%のflex列内で潰れて1行だけ見切れるのを防ぐ（2026-08-02 実機）。
     残余スペースに伸び、収まらない分はパネル内スクロール。 */
  flex: 1 1 auto;
  min-height: var(--size-48);
  max-height: var(--size-150);
  overflow-y: auto;
}

.coach-glossary-list {
  margin: 0;
}

/* 用語がまだ出てきていないときのプレースホルダ。 */
.coach-glossary-placeholder {
  margin: 0;
  font-size: var(--size-12);
  color: var(--color-text-secondary);
  opacity: 0.6;
}

/* 右カラムは狭いので「用語 — 説明」を1つの折り返し行に流し込む。 */
.coach-glossary-term {
  display: inline;
  font-size: var(--size-12);
  font-weight: 500;
  color: var(--color-text-primary);
  margin: 0;
}

.coach-glossary-term::after {
  content: " — ";
  color: var(--color-text-secondary);
  font-weight: 300;
}

.coach-glossary-text {
  display: inline;
  font-size: var(--size-11);
  color: var(--color-text-secondary);
  margin: 0;
  line-height: 1.4;
}

.coach-glossary-text::after {
  content: "";
  display: block;
  margin-bottom: var(--size-4);
}

.coach-choice-button:first-child {
  background: var(--gradient-button-primary);
  border-color: transparent;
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
  height: 100%;
  /* 収まらないセリフは吹き出し内でスクロールさせる（画面外に描画させない）。 */
  overflow-y: auto;
  padding: var(--size-8);
  background: white;
  border-radius: var(--size-12);
  border: var(--size-2) solid;
  box-shadow: 0 var(--size-5) var(--size-8) rgba(0, 0, 0, 0.1);
  position: relative;
}

.dialog-character-name {
  font-weight: 500;
  font-size: var(--size-14);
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
