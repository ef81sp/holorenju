<script setup lang="ts">
import { useTemplateRef } from "vue";

import { useFitText } from "@/composables/useFitText";

interface ScenarioCardProps {
  id: string;
  title: string;
  description: string;
  isCompleted?: boolean;
  scenarioIndex: number;
}

const props = defineProps<ScenarioCardProps>();

const emit = defineEmits<{
  select: [scenarioId: string];
}>();

// 説明文がカードからはみ出すときは字を縮めて収める
const descriptionRef = useTemplateRef<HTMLElement>("description");
useFitText(descriptionRef, () => props.description);

const handleStart = (): void => {
  emit("select", props.id);
};
</script>

<template>
  <div
    class="scenario-card"
    :class="{ completed: isCompleted }"
  >
    <div class="scenario-index">{{ scenarioIndex }}</div>
    <div
      v-if="isCompleted"
      class="completed-badge"
    >
      ✓ クリア済み
    </div>
    <div class="card-content">
      <h3 class="card-title">{{ title }}</h3>
      <p
        ref="description"
        class="card-description"
      >
        {{ description }}
      </p>
      <button
        class="start-button"
        @click="handleStart"
      >
        {{ isCompleted ? "再挑戦" : "開始" }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.scenario-card {
  position: relative;
  background: white;
  border-radius: var(--size-12);
  padding: var(--size-12) var(--size-16);
  box-shadow: 0 var(--size-5) var(--size-16) rgba(0, 0, 0, 0.1);
  transition: all 0.3s ease;
  border: var(--size-2) solid transparent;
  height: var(--size-180);

  &:hover {
    box-shadow: 0 var(--size-8) var(--size-20) rgba(0, 0, 0, 0.15);
    border-color: var(--color-cyan-400);
  }
}

.scenario-card.completed {
  background: linear-gradient(135deg, #fff 0%, var(--color-success-light) 100%);
  border-color: var(--color-success);
}

.scenario-index {
  position: absolute;
  top: var(--size-6);
  right: var(--size-6);
  background: var(--color-holo-cyan);
  color: white;
  width: var(--size-28);
  height: var(--size-28);
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  font-size: var(--font-size-12);
  font-weight: bold;
}

.completed-badge {
  position: absolute;
  top: calc(-1 * var(--size-20));
  left: calc(-1 * var(--size-8));
  background: var(--color-success);
  color: white;
  font-size: var(--font-size-12);
  padding: var(--size-5) var(--size-10);
  border-radius: var(--size-12);
  font-weight: bold;
  box-shadow: 0 var(--size-2) var(--size-8) rgba(72, 187, 120, 0.4);
}

.card-content {
  display: flex;
  flex-direction: column;
  gap: var(--size-8);
  height: 100%;
}

.card-title {
  font-size: var(--font-size-16);
  font-weight: bold;
  color: var(--color-text-primary);
  margin: 0;
  line-height: 1.3;
}

.card-description {
  /* --fit-text-scale は useFitText がはみ出しに応じて下げる */
  font-size: calc(var(--font-size-12) * var(--fit-text-scale, 1));
  color: var(--color-text-secondary);
  margin: 0;
  line-height: 1.4;
  overflow: hidden;
  flex-grow: 1;
}

.start-button {
  align-self: flex-end;
  padding: var(--size-6) var(--size-16);
  background: var(--gradient-main);
  color: var(--color-text-primary);
  border: none;
  border-radius: var(--size-6);
  font-size: var(--font-size-12);
  font-weight: bold;
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover {
    transform: scale(1.05);
    box-shadow: 0 var(--size-5) var(--size-12) rgba(95, 222, 236, 0.4);
  }
  &:active {
    transform: scale(0.98);
  }
}

.scenario-card.completed .start-button {
  background: linear-gradient(135deg, var(--color-success) 0%, #38b2ac 100%);
}
</style>
