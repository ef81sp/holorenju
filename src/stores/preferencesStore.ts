/**
 * 設定管理ストア
 */

import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

import type { CpuDifficulty } from "@/types/cpu";

const STORAGE_KEY = "holorenju_preferences";

export type AnimationSpeed = "slowest" | "slow" | "normal" | "fast" | "fastest";
export type TextSize = "normal" | "large";
export type LargeBoardScope = "cpuPlay" | "question" | "both";

interface Preferences {
  animation: {
    enabled: boolean;
    speed: AnimationSpeed; // 石・マーク・ライン
    effectSpeed: AnimationSpeed; // キャラクター・ダイアログ・カットイン
  };
  audio: {
    enabled: boolean; // マスタースイッチ（初回確認まではfalse）
    hasBeenAsked: boolean; // 初回確認済みフラグ
    masterVolume: number; // 0.0-1.0
    bgmEnabled: boolean;
    bgmVolume: number; // 0.0-1.0
    sfxEnabled: boolean;
    sfxVolume: number; // 0.0-1.0
  };
  display: {
    textSize: TextSize;
    largeBoardEnabled: boolean;
    largeBoardScope: LargeBoardScope;
    largeBoardHasBeenAsked: boolean;
  };
  accessibility: {
    boardAnnounce: boolean;
  };
  cpu: {
    fastMove: boolean;
    lastDifficulty: CpuDifficulty;
    lastPlayerFirst: boolean;
    lastJushu: string | null;
    lastFixedDirection: boolean;
    preciseAnalysis: boolean;
    coachEnabled: boolean;
    /** 指導対局: 詰みがある場面で「詰みがあるよ」と知らせる */
    coachWinHint: boolean;
  };
  /** 序盤即詰み問題（メニューの「問題」） */
  earlyMate: {
    /** 受けに答えた後、続けて詰み（誤着の局面を詰ませる）へ自動で進む */
    autoMate: boolean;
  };
  debug: {
    showCpuInfo: boolean;
  };
}

const defaultPreferences: Preferences = {
  animation: {
    enabled: true,
    speed: "normal",
    effectSpeed: "normal",
  },
  audio: {
    enabled: false,
    hasBeenAsked: false,
    masterVolume: 0.8,
    bgmEnabled: true,
    bgmVolume: 0.3,
    sfxEnabled: true,
    sfxVolume: 0.7,
  },
  display: {
    textSize: "normal",
    largeBoardEnabled: false,
    largeBoardScope: "both",
    largeBoardHasBeenAsked: false,
  },
  accessibility: {
    boardAnnounce: true,
  },
  cpu: {
    fastMove: false,
    lastDifficulty: "medium",
    lastPlayerFirst: true,
    lastJushu: null,
    lastFixedDirection: true,
    preciseAnalysis: false,
    coachEnabled: false,
    coachWinHint: true,
  },
  earlyMate: {
    autoMate: false,
  },
  debug: {
    showCpuInfo: false,
  },
};

/**
 * 速度設定ごとの倍率
 */
const SPEED_MULTIPLIERS: Record<AnimationSpeed, number> = {
  slowest: 2.0,
  slow: 1.5,
  normal: 1.0,
  fast: 0.5,
  fastest: 0.25,
};

/**
 * 基準アニメーション時間（秒）
 * normal (x1.0) の場合の時間
 */
const BASE_DURATIONS = {
  stone: 0.4,
  mark: 0.5,
  line: 0.4,
} as const;

/**
 * 基準演出時間（秒）
 */
const BASE_EFFECT_DURATIONS = {
  character: 0.3,
  dialog: 0.15,
  sprite: 0.3,
  cutinOverlay: 0.2,
  cutinDisplay: 0.8, // カットイン表示時間
  cutinClearDisplay: 3.6, // クリアカットイン表示時間（ファンファーレに合わせる）
} as const;

export const usePreferencesStore = defineStore("preferences", () => {
  // State
  const preferences = ref<Preferences>(loadFromStorage());

  function loadFromStorage(): Preferences {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as Partial<Preferences>;
        return {
          animation: { ...defaultPreferences.animation, ...parsed.animation },
          audio: { ...defaultPreferences.audio, ...parsed.audio },
          display: { ...defaultPreferences.display, ...parsed.display },
          accessibility: {
            ...defaultPreferences.accessibility,
            ...parsed.accessibility,
          },
          cpu: { ...defaultPreferences.cpu, ...parsed.cpu },
          earlyMate: { ...defaultPreferences.earlyMate, ...parsed.earlyMate },
          debug: { ...defaultPreferences.debug, ...parsed.debug },
        };
      } catch {
        return structuredClone(defaultPreferences);
      }
    }
    // 初回起動: 画面サイズで判定
    // 入れ子ごと複製する（共有すると、設定の変更が既定値そのものを書き換える）。
    const defaults = structuredClone(defaultPreferences);
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 768px)").matches
    ) {
      defaults.display.largeBoardEnabled = true;
      defaults.display.largeBoardHasBeenAsked = true;
    }
    return defaults;
  }

  function saveToStorage(): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences.value));
  }

  // 変更時に自動保存
  watch(preferences, saveToStorage, { deep: true });

  // 個別のgetter/setter
  const animationEnabled = computed({
    get: () => preferences.value.animation.enabled,
    set: (v) => (preferences.value.animation.enabled = v),
  });

  const speed = computed({
    get: () => preferences.value.animation.speed,
    set: (v) => (preferences.value.animation.speed = v),
  });

  const effectSpeed = computed({
    get: () => preferences.value.animation.effectSpeed,
    set: (v) => (preferences.value.animation.effectSpeed = v),
  });

  const textSize = computed({
    get: () => preferences.value.display.textSize,
    set: (v) => (preferences.value.display.textSize = v),
  });

  const largeBoardEnabled = computed({
    get: () => preferences.value.display.largeBoardEnabled,
    set: (v) => (preferences.value.display.largeBoardEnabled = v),
  });

  const largeBoardHasBeenAsked = computed({
    get: () => preferences.value.display.largeBoardHasBeenAsked,
    set: (v) => (preferences.value.display.largeBoardHasBeenAsked = v),
  });

  const largeBoardScope = computed({
    get: () => preferences.value.display.largeBoardScope,
    set: (v) => (preferences.value.display.largeBoardScope = v),
  });

  const isLargeBoardForCpuPlay = computed(
    () =>
      preferences.value.display.largeBoardEnabled &&
      (preferences.value.display.largeBoardScope === "cpuPlay" ||
        preferences.value.display.largeBoardScope === "both"),
  );

  const isLargeBoardForQuestion = computed(
    () =>
      preferences.value.display.largeBoardEnabled &&
      (preferences.value.display.largeBoardScope === "question" ||
        preferences.value.display.largeBoardScope === "both"),
  );

  const boardAnnounce = computed({
    get: () => preferences.value.accessibility.boardAnnounce,
    set: (v) => (preferences.value.accessibility.boardAnnounce = v),
  });

  const fastCpuMove = computed({
    get: () => preferences.value.cpu.fastMove,
    set: (v) => (preferences.value.cpu.fastMove = v),
  });

  const lastCpuDifficulty = computed({
    get: () => preferences.value.cpu.lastDifficulty,
    set: (v) => (preferences.value.cpu.lastDifficulty = v),
  });

  const lastCpuPlayerFirst = computed({
    get: () => preferences.value.cpu.lastPlayerFirst,
    set: (v) => (preferences.value.cpu.lastPlayerFirst = v),
  });

  const lastCpuJushu = computed({
    get: () => preferences.value.cpu.lastJushu,
    set: (v) => (preferences.value.cpu.lastJushu = v),
  });

  const lastCpuFixedDirection = computed({
    get: () => preferences.value.cpu.lastFixedDirection,
    set: (v) => (preferences.value.cpu.lastFixedDirection = v),
  });

  const preciseAnalysis = computed({
    get: () => preferences.value.cpu.preciseAnalysis,
    set: (v) => (preferences.value.cpu.preciseAnalysis = v),
  });

  const coachEnabled = computed({
    get: () => preferences.value.cpu.coachEnabled,
    set: (v) => (preferences.value.cpu.coachEnabled = v),
  });

  const coachWinHint = computed({
    get: () => preferences.value.cpu.coachWinHint,
    set: (v) => (preferences.value.cpu.coachWinHint = v),
  });

  const earlyMateAutoMate = computed({
    get: () => preferences.value.earlyMate.autoMate,
    set: (v) => (preferences.value.earlyMate.autoMate = v),
  });

  const showCpuInfo = computed({
    get: () => preferences.value.debug.showCpuInfo,
    set: (v) => (preferences.value.debug.showCpuInfo = v),
  });

  // Audio getter/setter
  const audioEnabled = computed({
    get: () => preferences.value.audio.enabled,
    set: (v) => (preferences.value.audio.enabled = v),
  });

  const audioHasBeenAsked = computed({
    get: () => preferences.value.audio.hasBeenAsked,
    set: (v) => (preferences.value.audio.hasBeenAsked = v),
  });

  const masterVolume = computed({
    get: () => preferences.value.audio.masterVolume,
    set: (v) => (preferences.value.audio.masterVolume = v),
  });

  const bgmEnabled = computed({
    get: () => preferences.value.audio.bgmEnabled,
    set: (v) => (preferences.value.audio.bgmEnabled = v),
  });

  const bgmVolume = computed({
    get: () => preferences.value.audio.bgmVolume,
    set: (v) => (preferences.value.audio.bgmVolume = v),
  });

  const sfxEnabled = computed({
    get: () => preferences.value.audio.sfxEnabled,
    set: (v) => (preferences.value.audio.sfxEnabled = v),
  });

  const sfxVolume = computed({
    get: () => preferences.value.audio.sfxVolume,
    set: (v) => (preferences.value.audio.sfxVolume = v),
  });

  // 実効音量
  const effectiveBgmVolume = computed(() =>
    preferences.value.audio.enabled && preferences.value.audio.bgmEnabled
      ? preferences.value.audio.masterVolume * preferences.value.audio.bgmVolume
      : 0,
  );

  const effectiveSfxVolume = computed(() =>
    preferences.value.audio.enabled && preferences.value.audio.sfxEnabled
      ? preferences.value.audio.masterVolume * preferences.value.audio.sfxVolume
      : 0,
  );

  // 速度倍率
  const speedMultiplier = computed(
    () => SPEED_MULTIPLIERS[preferences.value.animation.speed],
  );
  const effectSpeedMultiplier = computed(
    () => SPEED_MULTIPLIERS[preferences.value.animation.effectSpeed],
  );

  // アニメーション時間（秒単位）
  const stoneAnimationDuration = computed(() => {
    if (!preferences.value.animation.enabled) {
      return 0;
    }
    return BASE_DURATIONS.stone * speedMultiplier.value;
  });

  const markAnimationDuration = computed(() => {
    if (!preferences.value.animation.enabled) {
      return 0;
    }
    return BASE_DURATIONS.mark * speedMultiplier.value;
  });

  const lineAnimationDuration = computed(() => {
    if (!preferences.value.animation.enabled) {
      return 0;
    }
    return BASE_DURATIONS.line * speedMultiplier.value;
  });

  // 演出時間（秒単位）
  const characterAnimationDuration = computed(
    () => BASE_EFFECT_DURATIONS.character * effectSpeedMultiplier.value,
  );

  const dialogAnimationDuration = computed(
    () => BASE_EFFECT_DURATIONS.dialog * effectSpeedMultiplier.value,
  );

  const spriteAnimationDuration = computed(
    () => BASE_EFFECT_DURATIONS.sprite * effectSpeedMultiplier.value,
  );

  const cutinOverlayDuration = computed(
    () => BASE_EFFECT_DURATIONS.cutinOverlay * effectSpeedMultiplier.value,
  );

  const cutinDisplayDuration = computed(
    () => BASE_EFFECT_DURATIONS.cutinDisplay * effectSpeedMultiplier.value,
  );

  const cutinClearDisplayDuration = computed(
    () => BASE_EFFECT_DURATIONS.cutinClearDisplay * effectSpeedMultiplier.value,
  );

  return {
    // State
    preferences,
    // 個別のgetter/setter
    animationEnabled,
    speed,
    effectSpeed,
    textSize,
    largeBoardEnabled,
    largeBoardHasBeenAsked,
    largeBoardScope,
    isLargeBoardForCpuPlay,
    isLargeBoardForQuestion,
    boardAnnounce,
    fastCpuMove,
    lastCpuDifficulty,
    lastCpuPlayerFirst,
    lastCpuJushu,
    lastCpuFixedDirection,
    preciseAnalysis,
    coachEnabled,
    coachWinHint,
    earlyMateAutoMate,
    showCpuInfo,
    // Audio
    audioEnabled,
    audioHasBeenAsked,
    masterVolume,
    bgmEnabled,
    bgmVolume,
    sfxEnabled,
    sfxVolume,
    effectiveBgmVolume,
    effectiveSfxVolume,
    // 速度倍率
    speedMultiplier,
    effectSpeedMultiplier,
    // 計算されたアニメーション時間
    stoneAnimationDuration,
    markAnimationDuration,
    lineAnimationDuration,
    // 計算された演出時間
    characterAnimationDuration,
    dialogAnimationDuration,
    spriteAnimationDuration,
    cutinOverlayDuration,
    cutinDisplayDuration,
    cutinClearDisplayDuration,
  };
});
