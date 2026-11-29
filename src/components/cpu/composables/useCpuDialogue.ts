/**
 * CPU対戦用セリフ・表情管理Composable
 *
 * 難易度に応じたキャラクター割り当て、シチュエーション別セリフ・表情を管理
 */

import { ref, type Ref } from "vue";

import type { CharacterType, DialogChoice, EmotionId } from "@/types/character";
import type { CpuDifficulty } from "@/types/cpu";

import { parseText } from "@/logic/textParser";
import { useDialogStore } from "@/stores/dialogStore";

/**
 * セリフ表示シチュエーション
 */
export type CpuDialogueSituation =
  | "gameStart" // ゲーム開始
  | "cpuThinking" // CPU思考中
  | "playerGoodMove" // プレイヤー好手
  | "cpuAdvantage" // CPU優勢
  | "playerWin" // プレイヤー勝利
  | "cpuWin"; // CPU勝利

/**
 * 難易度とキャラクターのマッピング
 */
const DIFFICULTY_CHARACTER_MAP: Record<CpuDifficulty, CharacterType> = {
  beginner: "miko", // ★ → ミコ
  easy: "miko", // ★★ → ミコ
  medium: "fubuki", // ★★★ → フブキ
  hard: "fubuki", // ★★★★ → フブキ
};

/**
 * シチュエーション別の表情マッピング（フブキ）
 */
const FUBUKI_EMOTIONS: Record<CpuDialogueSituation, EmotionId> = {
  gameStart: 0, // 通常の説明・挨拶
  cpuThinking: 1, // 提案・考え中
  playerGoodMove: 26, // 驚き・ツッコミ
  cpuAdvantage: 19, // 強調・重要な説明
  playerWin: 11, // 心配・不安
  cpuWin: 37, // 笑い・楽しい
};

/**
 * シチュエーション別の表情マッピング（ミコ）
 */
const MIKO_EMOTIONS: Record<CpuDialogueSituation, EmotionId> = {
  gameStart: 19,
  cpuThinking: 15, // 困惑・考え中
  playerGoodMove: 29, // 驚愕
  cpuAdvantage: 35, // 感心・理解
  playerWin: 14, // 落ち込み・悲しみ
  cpuWin: 26, // 感嘆・喜び
};

/**
 * キャラクター別・シチュエーション別のセリフパターン
 */
const CPU_DIALOGUES: Record<
  Exclude<CharacterType, "narration">,
  Record<CpuDialogueSituation, string[]>
> = {
  fubuki: {
    gameStart: [
      "こんこんきーつね！",
      "よろしくお願いしますっ",
      "いい勝負しようねぇ",
    ],
    cpuThinking: [
      "うーん、どこかなぁ...",
      "ちょっと待ってねー",
      "ここかな...ここかな...",
      "ふむふむ...",
      "なるほどねぇ",
    ],
    playerGoodMove: ["ないすー！", "やるじゃん！", "いいねぇ〜"],
    cpuAdvantage: [
      "ほいっ",
      "ふっふっふ",
      "さぁ、どうする？",
      "ここだねぇ",
      "こっちも負けないよ！",
    ],
    playerWin: ["やられたー", "すーばーらーしい！", "なかなかやりますねぇ……"],
    cpuWin: [
      "白上の勝ちっ！",
      "ありがとう、楽しかった！",
      "ふふっ、いい勝負だったね",
    ],
  },
  miko: {
    gameStart: [
      "にゃっはろー！",
      "っしゃおらぁ！",
      "エリートみこの実力見せるよ！",
    ],
    cpuThinking: [
      "んーとんーと...",
      "どこがいいかなぁ",
      "わがんない...ここ！",
      "えーっと...",
      "むむむ...",
    ],
    playerGoodMove: ["ぅえっ！？", "えーずるい！", "うわっ、やるじゃん！"],
    cpuAdvantage: [
      "ていっ",
      "うりゃ！",
      "見てて見てて！",
      "ここぉ！",
      "いけるいける！",
    ],
    playerWin: [
      "だあっ",
      "ぐぬぬ...もう一回！",
      "くっそー...次は負けないから！",
    ],
    cpuWin: ["やったー！みこの勝ちー！", "エリートですから！", "どやぁ……"],
  },
};

/**
 * ランダムに要素を選択
 */
function randomChoice<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)] as T;
}

/**
 * 一意なIDを生成
 */
function generateDialogId(): string {
  return `cpu-dialog-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * 指導のセリフの話し手。セリフがフブキの口調で書かれているので、対局相手が
 * みこでもフブキの顔と名前で出す（ボス指示 2026-11-29）。
 */
export const COACH_SPEAKER: CharacterType = "fubuki";

/**
 * coach 用発話の指定（任意メッセージ + choices + 感情）。
 *
 * 定型状況キー専用の `showDialogue` とは別に、指導介入の任意セリフや
 * 「打ち直す / このまま進む」の選択肢を出すための口（02 §2.3）。
 */
export interface CoachMessageOptions {
  /** 本文（parseText でリッチテキスト化する） */
  text: string;
  /** 表情 ID（省略時は直前の指導のセリフの表情を維持） */
  emotion?: EmotionId;
  /** 選択肢（「打ち直す / このまま進む」など） */
  choices?: DialogChoice[];
}

export interface UseCpuDialogueReturn {
  cpuCharacter: Ref<CharacterType>;
  currentEmotion: Ref<EmotionId>;
  showDialogue: (situation: CpuDialogueSituation) => void;
  /** coach 用発話口（任意メッセージ + choices + 感情） */
  showCoachMessage: (options: CoachMessageOptions) => void;
  clearDialogue: () => void;
  initCharacter: (difficulty: CpuDifficulty) => void;
}

/**
 * CPU対戦用セリフ・表情管理Composable
 */
export function useCpuDialogue(): UseCpuDialogueReturn {
  const dialogStore = useDialogStore();

  const cpuCharacter = ref<CharacterType>("fubuki");
  const currentEmotion = ref<EmotionId>(0);
  /** 指導のセリフの表情（省略時に直前の値を保つ） */
  const coachEmotion = ref<EmotionId>(0);

  /**
   * 難易度からキャラクターを初期化
   */
  function initCharacter(difficulty: CpuDifficulty): void {
    cpuCharacter.value = DIFFICULTY_CHARACTER_MAP[difficulty];
    currentEmotion.value = 0;
    coachEmotion.value = 0;
  }

  /**
   * シチュエーションに応じたセリフを表示
   */
  function showDialogue(situation: CpuDialogueSituation): void {
    const character = cpuCharacter.value;

    // narrationは対象外
    if (character === "narration") {
      return;
    }

    // 表情を更新
    const emotionMap = character === "fubuki" ? FUBUKI_EMOTIONS : MIKO_EMOTIONS;
    currentEmotion.value = emotionMap[situation];

    // セリフを選択
    const dialogues = CPU_DIALOGUES[character][situation];
    const text = randomChoice(dialogues);

    // dialogStoreにメッセージを表示
    dialogStore.showMessage({
      id: generateDialogId(),
      character,
      text: parseText(text),
      emotion: currentEmotion.value,
    });
  }

  /**
   * coach 用の任意メッセージを表示（選択肢付き可）。
   *
   * 話し手は対局相手ではなくフブキ（COACH_SPEAKER）。表情も対局相手のものとは
   * 別に持つ（みこの表情をフブキの顔に持ち込まない）。
   */
  function showCoachMessage(options: CoachMessageOptions): void {
    if (options.emotion !== undefined) {
      coachEmotion.value = options.emotion;
    }
    dialogStore.showMessage({
      id: generateDialogId(),
      character: COACH_SPEAKER,
      text: parseText(options.text),
      emotion: coachEmotion.value,
      choices: options.choices,
    });
  }

  /**
   * セリフをクリア
   */
  function clearDialogue(): void {
    dialogStore.clearMessage();
  }

  return {
    cpuCharacter,
    currentEmotion,
    showDialogue,
    showCoachMessage,
    clearDialogue,
    initCharacter,
  };
}
