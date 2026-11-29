<script setup lang="ts">
/**
 * 指導対局の右パネル（解説の切り替え・相手の受けの選択・用語・介入の選択肢）
 *
 * docs/coach-mode/08-forced-win-only.md §4。
 *
 * 上から「解説の切り替え → 相手の受け → 用語」を並べ、介入の選択肢は下端に置く
 * （対局の操作「待った」のすぐ上。押すものを下にまとめる）。用語の欄が残りの高さを
 * 受け持つので、選択肢の位置は内容の量で動かない。
 *
 * 幅が狭いので、ボタンの文言は折り返さない。2 つ並べると収まらない選択肢は縦に積む。
 *
 * 盤面拡大モード（`compact`）は右の列に対局状況とセリフも入るので、出すものが
 * 無い欄（用語の案内、押せない選択肢）は場所を取らず、選択肢は横に並べる。
 */

import { computed, useSlots } from "vue";

import type { CoachFlowBranchPoint } from "@/logic/cpu/coach/coachFlowBranches";

import { formatMove } from "@/logic/gameRecordParser";

interface Choice {
  id: string;
  text: string;
}

const {
  views,
  activeViewId,
  branchPoints,
  glossaryEntries,
  branchTitle = "相手の受けを選ぶ",
  choices = undefined,
  compact = false,
} = defineProps<{
  /** 解説の切り替え（2 つ以上のときだけ出す） */
  views: { id: string; label: string }[];
  activeViewId: string;
  /** 「詰みの流れ」で相手の受けが複数ある局面 */
  branchPoints: CoachFlowBranchPoint[];
  /** 受けの欄の見出し（「相手の攻め」では自分の受けを選ぶ） */
  branchTitle?: string;
  glossaryEntries: { term: string; text: string }[];
  /** 介入の選択肢。無いときは既定の文言を押せない状態で出す（配置を動かさない） */
  choices?: Choice[];
  /** 盤面拡大モードの詰めた並び */
  compact?: boolean;
}>();

defineSlots<{
  /** 選択肢の代わりに下端へ置くもの（終局の結果）。渡すと選択肢は出さない */
  footer?: () => unknown;
}>();

const emit = defineEmits<{
  selectView: [viewId: string];
  selectBranch: [key: string, optionId: string];
  choose: [choiceId: string];
}>();

const slots = useSlots();

/** 出すものがあるか（盤面拡大モードでは、無い間は場所を取らない） */
const hasContent = computed(
  () =>
    views.length > 1 ||
    branchPoints.length > 0 ||
    glossaryEntries.length > 0 ||
    (choices?.length ?? 0) > 0 ||
    slots.footer !== undefined,
);

/**
 * 用語の欄を出すか。用語が無いときの案内は、通常の盤面で、相手の受けの欄が
 * 無いときだけ出す（受けの欄があるときは、その欄に高さを回す）。
 */
const showGlossary = computed(
  () => glossaryEntries.length > 0 || (!compact && branchPoints.length === 0),
);

const PLACEHOLDER_CHOICES: Choice[] = [
  { id: "redo", text: "打ち直す" },
  { id: "proceed", text: "このまま進む" },
];
</script>

<template>
  <div
    class="coach-panel"
    :class="{ 'is-compact': compact, 'has-content': hasContent }"
  >
    <!-- 解説の切り替え（要点 / 詰みの流れ / 相手の攻め） -->
    <div
      v-if="views.length > 1"
      class="view-tabs"
      role="group"
      aria-label="解説の切り替え"
    >
      <button
        v-for="view in views"
        :key="view.id"
        class="view-tab"
        :class="{ 'is-active': view.id === activeViewId }"
        :aria-pressed="view.id === activeViewId"
        @click="emit('selectView', view.id)"
      >
        {{ view.label }}
      </button>
    </div>

    <!-- 相手の受けの選択（追い詰め・両ミセ。受けを変えると盤の手順が変わる） -->
    <div
      v-if="branchPoints.length > 0"
      class="branch-box"
    >
      <p class="box-title">{{ branchTitle }}</p>
      <div
        v-for="point in branchPoints"
        :key="point.key"
        class="branch-row"
        role="group"
        :aria-label="`${point.moveNumber}手目の受け`"
      >
        <span class="branch-number">{{ point.moveNumber }}手目</span>
        <div class="branch-options">
          <button
            v-for="option in point.options"
            :key="option.id"
            class="branch-option"
            :class="{ 'is-active': option.id === point.selectedId }"
            :aria-pressed="option.id === point.selectedId"
            @click="emit('selectBranch', point.key, option.id)"
          >
            {{ formatMove(option.position) }}
          </button>
        </div>
      </div>
    </div>

    <!-- 用語（解説に出てきた連珠用語の一言説明） -->
    <div
      v-if="showGlossary"
      class="glossary"
    >
      <dl
        v-if="glossaryEntries.length > 0"
        class="glossary-list"
      >
        <div
          v-for="entry in glossaryEntries"
          :key="entry.term"
          class="glossary-entry"
        >
          <dt class="glossary-term">{{ entry.term }}</dt>
          <dd class="glossary-text">{{ entry.text }}</dd>
        </div>
      </dl>
      <p
        v-else
        class="glossary-placeholder"
      >
        解説に出てきた連珠用語を
        <br />
        ここに説明するよ
      </p>
    </div>

    <!-- 介入の選択肢（打ち直す / このまま進む） -->
    <slot
      v-if="$slots.footer"
      name="footer"
    />
    <div
      v-else-if="!compact || choices?.length"
      class="choices"
    >
      <button
        v-for="(choice, index) in choices ?? PLACEHOLDER_CHOICES"
        :key="choice.id"
        class="choice-button"
        :class="{ primary: index === 0 }"
        :disabled="!choices"
        @click="emit('choose', choice.id)"
      >
        {{ choice.text }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.coach-panel {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
  /* 通常の盤面では、親（CpuGamePlayer の .info-content.is-coach）が盤の段の高さに
     固定する。盤面拡大モードの伸縮は下の .is-compact で決める。 */
  flex: 1 0 auto;
}

button {
  font-family: inherit;
  color: var(--color-text-primary);
  cursor: pointer;
  white-space: nowrap;
  transition:
    background 0.2s,
    border-color 0.2s;
}

button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 解説の切り替え: 1 本の帯を区切って見せる（選択肢のボタンと見分ける）。 */
.view-tabs {
  display: flex;
  flex-shrink: 0;
  padding: var(--size-2);
  gap: var(--size-2);
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
}

.view-tab {
  flex: 1 1 0;
  min-width: 0;
  padding: var(--size-6) var(--size-2);
  background: transparent;
  border: none;
  border-radius: var(--size-6);
  font-size: var(--size-12);
  font-weight: 300;
}

.view-tab:hover:not(.is-active) {
  background: var(--color-background-hover);
}

.view-tab.is-active {
  background: var(--gradient-button-primary);
  font-weight: 500;
}

/* 中身の高さまで。収まらないときは縮めて、欄の中でスクロールする。 */
.branch-box {
  display: flex;
  flex-direction: column;
  gap: var(--size-4);
  flex: 0 1 auto;
  min-height: var(--size-64);
  padding: var(--size-8);
  overflow-y: auto;
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
}

.box-title {
  margin: 0;
  font-size: var(--size-11);
  color: var(--color-text-secondary);
}

.branch-row {
  display: flex;
  align-items: baseline;
  gap: var(--size-6);
}

.branch-number {
  flex-shrink: 0;
  min-width: var(--size-36);
  font-size: var(--size-11);
  color: var(--color-text-secondary);
  white-space: nowrap;
}

.branch-options {
  display: flex;
  flex-wrap: wrap;
  gap: var(--size-4);
}

.branch-option {
  padding: var(--size-2) var(--size-6);
  background: white;
  border: 1px solid var(--color-border-light);
  border-radius: var(--size-4);
  font-size: var(--size-12);
  font-weight: 300;
}

.branch-option:hover:not(.is-active) {
  border-color: var(--color-primary);
}

.branch-option.is-active {
  background: var(--gradient-button-primary);
  border-color: transparent;
  font-weight: 500;
}

/* 残りの高さを受け持つ。収まらない分は欄の中でスクロールする。 */
.glossary {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: var(--size-48);
  padding: var(--size-8);
  overflow-y: auto;
  background: var(--color-background-secondary);
  border-radius: var(--size-8);
}

.glossary-list {
  display: flex;
  flex-direction: column;
  gap: var(--size-6);
  margin: 0;
}

.glossary-term {
  margin: 0;
  font-size: var(--size-12);
  font-weight: 500;
  color: var(--color-text-primary);
}

.glossary-text {
  margin: 0;
  font-size: var(--size-11);
  line-height: 1.5;
  color: var(--color-text-secondary);
}

/* 用語がまだ出ていないとき。欄の中央に置く。 */
.glossary-placeholder {
  margin: auto;
  font-size: var(--size-11);
  line-height: 1.6;
  text-align: center;
  color: var(--color-text-secondary);
  opacity: 0.7;
}

/* 下端に置く（上の欄の出入りで動かさない）。 */
.choices {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: var(--size-6);
  margin-top: auto;
}

.choice-button {
  padding: var(--size-8) var(--size-12);
  background: var(--color-background-secondary);
  border: 2px solid var(--color-border-light);
  border-radius: var(--size-8);
  font-size: var(--size-14);
  font-weight: 500;
}

.choice-button:hover:not(:disabled) {
  background: var(--color-background-hover);
  border-color: var(--color-primary);
}

.choice-button.primary {
  background: var(--gradient-button-primary);
  border-color: transparent;
}

/* 盤面拡大モード: 右の列に対局状況とセリフも入る。出すものがある間だけ列の残りを
   受け持ち、選択肢を下端に横並びで置く。収まらない欄は、欄の中でスクロールする。 */
.coach-panel.is-compact {
  flex: 0 0 auto;
}

.coach-panel.is-compact.has-content {
  flex: 1 1 0;
  min-height: 0;
  /* 欄を縮めても収まらないときは、下の操作に重ねずパネルの中でスクロールする。 */
  overflow-y: auto;
}

.is-compact .glossary {
  flex: 0 1 auto;
}

.is-compact .choices {
  flex-direction: row;
}

.is-compact .choice-button {
  flex: 1 1 0;
  min-width: 0;
  padding: var(--size-8) var(--size-4);
}
</style>
