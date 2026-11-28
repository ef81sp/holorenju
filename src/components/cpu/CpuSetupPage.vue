<script setup lang="ts">
/**
 * ホロメン対戦設定画面
 *
 * キャラクターと先後手を選択してゲームを開始する
 */

import { computed, ref } from "vue";

import PageHeader from "@/components/common/PageHeader.vue";
// oxlint-disable-next-line consistent-type-imports
import CpuRecordDialog from "./CpuRecordDialog.vue";
// oxlint-disable-next-line consistent-type-imports
import GameRecordImportDialog from "./GameRecordImportDialog.vue";
// oxlint-disable-next-line consistent-type-imports
import JushuSelectDialog from "./JushuSelectDialog.vue";
import { getCharacterSpriteUrl } from "@/logic/characterSprites";
import { useAppStore } from "@/stores/appStore";
import { usePreferencesStore } from "@/stores/preferencesStore";
import type { CharacterType } from "@/types/character";
import type { CpuDifficulty } from "@/types/cpu";

const appStore = useAppStore();
const preferencesStore = usePreferencesStore();

const recordDialogRef = ref<InstanceType<typeof CpuRecordDialog> | null>(null);
const importDialogRef = ref<InstanceType<typeof GameRecordImportDialog> | null>(
  null,
);
const jushuDialogRef = ref<InstanceType<typeof JushuSelectDialog> | null>(null);

// 選択状態（ストアに値がなければ未選択）
const selectedDifficulty = ref<CpuDifficulty | null>(
  preferencesStore.lastCpuDifficulty ?? null,
);
const selectedFirst = ref<boolean | null>(
  preferencesStore.lastCpuPlayerFirst ?? null,
);

// 珠型選択状態
const selectedJushu = ref<string | null>(preferencesStore.lastCpuJushu);
const selectedFixedDirection = ref(preferencesStore.lastCpuFixedDirection);

// 指導対局トグル（前回値を記憶）
const coachEnabled = ref(preferencesStore.coachEnabled);

const jushuDisplayLabel = computed(() =>
  selectedJushu.value ? selectedJushu.value : "ランダム",
);

function handleJushuSelect(jushu: string, fixedDirection: boolean): void {
  selectedJushu.value = jushu;
  selectedFixedDirection.value = fixedDirection;
}

function handleJushuClear(): void {
  selectedJushu.value = null;
}

const isReady = computed(
  () => selectedDifficulty.value !== null && selectedFirst.value !== null,
);

/**
 * キャラクターカードの定義
 * TODO: 将来的にキャラクターを追加する際はここに追加
 * - キャラクターごとに複数の難易度を持つ構成
 * - 星の数で強さを表現
 */
interface CharacterCard {
  key: CpuDifficulty;
  character: CharacterType;
  name: string;
  stars: number;
}

const characterCards: CharacterCard[] = [
  { key: "beginner", character: "miko", name: "みこ", stars: 1 },
  { key: "easy", character: "miko", name: "みこ", stars: 2 },
  { key: "medium", character: "fubuki", name: "フブキ", stars: 3 },
  { key: "hard", character: "fubuki", name: "フブキ", stars: 4 },
];

/** スプライトシートからキャラクター顔画像のスタイルを取得（emotionId=0） */
const getFaceStyle = (
  character: CharacterType,
): { backgroundImage: string; backgroundPosition: string } => ({
  backgroundImage: `url(${getCharacterSpriteUrl(character, 1)})`,
  backgroundPosition: "0px 0px",
});

const handleStartGame = (): void => {
  if (selectedDifficulty.value === null || selectedFirst.value === null) {
    return;
  }
  preferencesStore.lastCpuDifficulty = selectedDifficulty.value;
  preferencesStore.lastCpuPlayerFirst = selectedFirst.value;
  preferencesStore.lastCpuJushu = selectedJushu.value;
  preferencesStore.lastCpuFixedDirection = selectedFixedDirection.value;
  preferencesStore.coachEnabled = coachEnabled.value;
  appStore.startCpuGame(
    selectedDifficulty.value,
    selectedFirst.value,
    selectedJushu.value ?? undefined,
    selectedJushu.value ? selectedFixedDirection.value : undefined,
  );
};

const handleBack = (): void => {
  appStore.goToMenu();
};
</script>

<template>
  <div class="cpu-setup-page">
    <PageHeader
      title="ホロメン対戦"
      show-back
      @back="handleBack"
    />
    <div class="content">
      <div class="setup-container">
        <!-- キャラクター選択 -->
        <fieldset class="setup-section">
          <legend class="section-title">ホロメンを選択</legend>
          <div class="character-grid">
            <label
              v-for="card in characterCards"
              :key="card.key"
              class="character-card"
            >
              <input
                v-model="selectedDifficulty"
                type="radio"
                name="character"
                :value="card.key"
                class="visually-hidden"
              />
              <span
                class="card-face"
                :style="getFaceStyle(card.character)"
              />
              <span class="card-name">{{ card.name }}</span>
              <span class="card-stars">{{ "★".repeat(card.stars) }}</span>
            </label>
          </div>
        </fieldset>

        <!-- 先後手選択 -->
        <fieldset class="setup-section">
          <legend class="section-title">先後手を選択</legend>
          <div class="order-buttons">
            <label class="order-button">
              <input
                v-model="selectedFirst"
                type="radio"
                name="player-order"
                :value="true"
                class="visually-hidden"
              />
              <span class="order-icon">●</span>
              <div class="order-text">
                <span class="order-label">先手（黒）</span>
                <span class="order-description">あなたから打ち始めます</span>
              </div>
            </label>
            <label class="order-button">
              <input
                v-model="selectedFirst"
                type="radio"
                name="player-order"
                :value="false"
                class="visually-hidden"
              />
              <span class="order-icon white">○</span>
              <div class="order-text">
                <span class="order-label">後手（白）</span>
                <span class="order-description">相手から打ち始めます</span>
              </div>
            </label>
          </div>
        </fieldset>

        <!-- 任意設定（珠型・指導対局）は横に並べて縦を詰める -->
        <div class="option-row">
          <!-- 珠型選択 -->
          <fieldset class="setup-section">
            <legend class="section-title">珠型（オプション）</legend>
            <button
              type="button"
              class="jushu-select-button"
              @click="jushuDialogRef?.showModal()"
            >
              <span class="jushu-label">{{ jushuDisplayLabel }}</span>
              <span class="jushu-arrow">▼</span>
            </button>
          </fieldset>

          <!-- 指導対局トグル -->
          <fieldset class="setup-section">
            <legend class="section-title">指導対局（オプション）</legend>
            <label class="coach-toggle">
              <input
                v-model="coachEnabled"
                type="checkbox"
                class="coach-toggle-input"
              />
              <span class="coach-toggle-text">
                <span class="coach-toggle-label">
                  詰みの見逃しを教えてもらう
                </span>
                <span class="coach-toggle-description">
                  詰みや受けを見逃したとき、打ち直せます
                </span>
              </span>
            </label>
          </fieldset>
        </div>

        <!-- ボタン群 -->
        <div class="action-buttons">
          <div class="start-area">
            <p
              class="setup-hint"
              :class="{ hidden: isReady }"
            >
              ホロメンと先後手を選択してください
            </p>
            <button
              class="start-button"
              :disabled="!isReady"
              @click="handleStartGame"
            >
              対戦開始
            </button>
          </div>
          <button
            class="record-button"
            @click="recordDialogRef?.showModal()"
          >
            対戦記録
          </button>
          <button
            class="record-button"
            @click="importDialogRef?.showModal()"
          >
            棋譜読込
          </button>
        </div>
      </div>
    </div>

    <CpuRecordDialog ref="recordDialogRef" />
    <GameRecordImportDialog ref="importDialogRef" />
    <JushuSelectDialog
      ref="jushuDialogRef"
      :selected-jushu="selectedJushu"
      :fixed-direction="selectedFixedDirection"
      @select="handleJushuSelect"
      @clear="handleJushuClear"
    />
  </div>
</template>

<style scoped>
.cpu-setup-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  padding: var(--size-24) var(--size-20);
  box-sizing: border-box;
}

.content {
  flex: 1;
  display: flex;
  align-items: safe center;
  justify-content: center;
  overflow-y: auto;
}

.setup-container {
  display: flex;
  flex-direction: column;
  gap: var(--size-16);
  max-width: var(--size-600);
  width: 100%;
}

.setup-section {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
  border: none;
  padding: 0;
  margin: 0;
}

/* 任意設定を2列に並べる（縦に積むと 960x540 でスクロールが必要になる）。 */
.option-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--size-16);
  align-items: stretch;
}

/* 珠型のドロップダウンを指導対局のトグルと同じ高さまで広げる。 */
.option-row .jushu-select-button {
  flex: 1;
}

.section-title {
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
  padding: 0;
}

.character-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--size-6);
}

.character-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--size-2);
  padding: var(--size-6);
  background: var(--color-background-secondary);
  border: var(--size-2) solid transparent;
  border-radius: var(--size-10);
  cursor: pointer;
  transition: all 0.2s ease;
}

.character-card:hover {
  transform: translateY(calc(-1 * var(--size-2)));
  box-shadow: 0 var(--size-4) var(--size-12) rgba(0, 0, 0, 0.15);
}

.character-card:has(input:checked) {
  border-color: var(--color-primary);
  background: var(--color-primary-light);
}

.character-card:has(input:focus-visible) {
  animation: focus-pulse 1.5s ease-in-out infinite;
}

.card-face {
  width: var(--size-48);
  height: var(--size-48);
  background-size: calc(var(--size-48) * 4) calc(var(--size-48) * 2);
  border-radius: 50%;
}

.card-name {
  font-size: var(--size-10);
  font-weight: 500;
  color: var(--color-text-primary);
}

.card-stars {
  font-size: var(--size-10);
  color: #f59e0b;
  letter-spacing: -0.1em;
}

.order-buttons {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--size-8);
}

.order-button {
  display: flex;
  align-items: center;
  gap: var(--size-10);
  padding: var(--size-10) var(--size-16);
  background: var(--color-background-secondary);
  border: var(--size-2) solid transparent;
  border-radius: var(--size-10);
  cursor: pointer;
  transition: all 0.2s ease;
}

.order-button:hover {
  transform: translateY(calc(-1 * var(--size-2)));
  box-shadow: 0 var(--size-4) var(--size-12) rgba(0, 0, 0, 0.15);
}

.order-button:has(input:checked) {
  border-color: var(--color-primary);
  background: var(--color-primary-light);
}

.order-button:has(input:focus-visible) {
  animation: focus-pulse 1.5s ease-in-out infinite;
}

.order-icon {
  font-size: var(--size-24);
  line-height: 1;
  flex-shrink: 0;
}

.order-icon.white {
  color: #888;
}

.order-text {
  display: flex;
  flex-direction: column;
  gap: var(--size-2);
  text-align: left;
}

.order-label {
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
}

.order-description {
  font-size: var(--size-10);
  color: var(--color-text-secondary);
}

.jushu-select-button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: var(--size-10) var(--size-16);
  background: var(--color-background-secondary);
  border: var(--size-2) solid var(--color-border-light);
  border-radius: var(--size-10);
  cursor: pointer;
  transition: all 0.2s ease;
}

.jushu-select-button:hover {
  border-color: var(--color-primary);
  box-shadow: 0 var(--size-2) var(--size-8) rgba(0, 0, 0, 0.1);
}

.jushu-label {
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
}

.jushu-arrow {
  font-size: var(--size-10);
  color: var(--color-text-secondary);
}

.coach-toggle {
  display: flex;
  align-items: center;
  gap: var(--size-10);
  padding: var(--size-10) var(--size-16);
  background: var(--color-background-secondary);
  border: var(--size-2) solid transparent;
  border-radius: var(--size-10);
  cursor: pointer;
  transition: all 0.2s ease;
}

.coach-toggle:hover {
  border-color: var(--color-primary);
}

.coach-toggle:has(input:checked) {
  border-color: var(--color-primary);
  background: var(--color-primary-light);
}

.coach-toggle:has(input:focus-visible) {
  animation: focus-pulse 1.5s ease-in-out infinite;
}

.coach-toggle-input {
  width: var(--size-20);
  height: var(--size-20);
  flex-shrink: 0;
  cursor: pointer;
}

.coach-toggle-text {
  display: flex;
  flex-direction: column;
  gap: var(--size-2);
  text-align: left;
}

.coach-toggle-label {
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
}

.coach-toggle-description {
  font-size: var(--size-10);
  color: var(--color-text-secondary);
}

.action-buttons {
  display: flex;
  gap: var(--size-8);
}

.start-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--size-4);
}

.setup-hint {
  margin: 0;
  font-size: var(--size-10);
  color: var(--color-text-secondary);
  text-align: center;
}

.setup-hint.hidden {
  visibility: hidden;
}

.start-button {
  width: 100%;
  padding: var(--size-12) var(--size-24);
  background: var(--gradient-button-primary);
  border: none;
  border-radius: var(--size-10);
  font-size: var(--size-16);
  font-weight: 500;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: all 0.2s ease;
}

.start-button:hover:not(:disabled) {
  transform: translateY(calc(-1 * var(--size-2)));
  box-shadow: 0 var(--size-6) var(--size-16) rgba(0, 0, 0, 0.2);
}

.start-button:active:not(:disabled) {
  transform: translateY(0);
}

.start-button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.record-button {
  align-self: flex-end;
  padding: var(--size-12) var(--size-16);
  background: var(--color-background-secondary);
  border: var(--size-2) solid var(--color-border-light);
  border-radius: var(--size-10);
  font-size: var(--size-14);
  font-weight: 500;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: all 0.2s ease;
}

.record-button:hover {
  transform: translateY(calc(-1 * var(--size-2)));
  border-color: var(--color-primary);
  box-shadow: 0 var(--size-4) var(--size-12) rgba(0, 0, 0, 0.15);
}

@keyframes focus-pulse {
  0%,
  100% {
    box-shadow:
      0 0 0 1px var(--color-primary),
      0 0 0 var(--size-2) rgba(95, 222, 236, 0.4);
  }
  50% {
    box-shadow:
      0 0 0 var(--size-2) var(--color-primary),
      0 0 0 var(--size-6) rgba(95, 222, 236, 0.2);
  }
}
</style>
