/**
 * CPU対戦の対局進行ロジックを管理するComposable
 *
 * `CpuGamePlayer.vue` から着手ハンドラ・CPU応手・終局処理・待った・
 * リマッチといったゲームフローを切り出したもの。UI（ref/DOM）には依存せず、
 * SFC 側で生成した各 composable の口を注入して使う。
 *
 * Phase 2 で「プレイヤー着手後に coach 評価を挟み、CPU 応手を保留/解放/破棄する」
 * 分岐がこの composable に入る。CPU 応手の適用点は `applyCpuMove` に集約してあり、
 * `cpuMove` 内の requestMove 解決と `applyCpuMove` の間が coach 分岐の挿入箇所。
 */

import { computed, ref, type ComputedRef, type Ref } from "vue";

import type { CutinType } from "@/components/common/CutinOverlay.vue";
import type { useBoardAnnouncer } from "@/composables/useBoardAnnouncer";
import type { BattleResult, CpuDifficulty } from "@/types/cpu";
import type { Position } from "@/types/game";

import { isForbiddenForBlack } from "@/logic/cpu/wasm/forbiddenAdapter";
import { formatMove } from "@/logic/gameRecordParser";
import { useAppStore } from "@/stores/appStore";
import { useAudioStore } from "@/stores/audioStore";
import { useBoardStore } from "@/stores/boardStore";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { useCpuRecordStore } from "@/stores/cpuRecordStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import type { CpuDialogueSituation } from "./useCpuDialogue";
import type { UseCpuPlayerReturn } from "./useCpuPlayer";

/**
 * useCpuGameFlow の依存注入
 *
 * SFC 側で生成済みの composable の口を受け取る。`getBoardAnnouncer` は
 * boardAnnouncer が keyboardNav の後（= flow の後）に生成されるため、
 * 遅延解決できるよう getter として渡す。
 */
export interface UseCpuGameFlowDeps {
  /** CPU着手リクエスト（useCpuPlayer） */
  requestMove: UseCpuPlayerReturn["requestMove"];
  /** CPU思考中フラグ（useCpuPlayer） */
  isThinking: Ref<boolean>;
  /** シチュエーション別セリフ表示（useCpuDialogue） */
  showDialogue: (situation: CpuDialogueSituation) => void;
  /** 難易度に応じたキャラ初期化（useCpuDialogue） */
  initCharacter: (difficulty: CpuDifficulty) => void;
  /** 禁手マーク表示（useForbiddenMark） */
  showForbiddenMark: (position: Position) => void;
  /** 禁手マーククリア（useForbiddenMark） */
  clearForbiddenMark: () => void;
  /** カットイン表示（useCutinDisplay） */
  showCutin: (type: CutinType) => void;
  /** カットイン非表示（useCutinDisplay） */
  hideCutin: () => void;
  /** カットイン表示中フラグ（useCutinDisplay） */
  isCutinVisible: Ref<boolean>;
  /** 盤面読み上げ（初期化順の都合で遅延解決する） */
  getBoardAnnouncer: () => ReturnType<typeof useBoardAnnouncer> | undefined;
}

export interface UseCpuGameFlowReturn {
  /** 盤面入力を無効化すべきか */
  isBoardDisabled: ComputedRef<boolean>;
  /** カットイン種別（勝敗演出。テンプレートの CutinOverlay に渡す） */
  cutinType: Ref<"win" | "draw" | "lose">;
  /** ゲームを開始（onMounted / リマッチ共通の中核処理） */
  startGame: () => void;
  /** プレイヤーの着手処理 */
  handlePlaceStone: (position: Position) => void;
  /** CPUの着手処理（Web Worker経由） */
  cpuMove: () => Promise<void>;
  /** 待った（2手戻す） */
  handleUndo: () => void;
  /** もう一度（リマッチ） */
  handleRematch: () => void;
  /** 振り返りを開く */
  handleOpenReview: () => void;
}

/** CPUの思考開始を見せるための待機時間（ミリ秒） */
const CPU_THINKING_INTRO_MS = 100;

export function useCpuGameFlow(deps: UseCpuGameFlowDeps): UseCpuGameFlowReturn {
  const {
    requestMove,
    isThinking,
    showDialogue,
    initCharacter,
    showForbiddenMark,
    clearForbiddenMark,
    showCutin,
    hideCutin,
    isCutinVisible,
    getBoardAnnouncer,
  } = deps;

  const appStore = useAppStore();
  const cpuGameStore = useCpuGameStore();
  const cpuRecordStore = useCpuRecordStore();
  const boardStore = useBoardStore();
  const preferencesStore = usePreferencesStore();
  const audioStore = useAudioStore();

  // カットイン種別（勝敗演出）
  const cutinType = ref<"win" | "draw" | "lose">("win");

  // 盤面無効化
  const isBoardDisabled = computed(
    () =>
      cpuGameStore.isGameOver ||
      !cpuGameStore.isPlayerTurn ||
      isThinking.value ||
      isCutinVisible.value,
  );

  // 珠型オプションの構築
  function buildOpeningOption():
    | { jushu: string; fixedDirection: boolean }
    | undefined {
    return appStore.cpuJushu
      ? {
          jushu: appStore.cpuJushu,
          fixedDirection: appStore.cpuFixedDirection ?? true,
        }
      : undefined;
  }

  // ゲーム開始（onMounted / リマッチ共通）
  function startGame(): void {
    if (!appStore.cpuDifficulty || appStore.cpuPlayerFirst === null) {
      return;
    }

    const opening = buildOpeningOption();
    cpuGameStore.startGame(
      appStore.cpuDifficulty,
      appStore.cpuPlayerFirst,
      opening,
    );

    // キャラクター初期化とゲーム開始セリフ
    initCharacter(appStore.cpuDifficulty);
    showDialogue("gameStart");

    // CPUのターンなら打つ（珠型固定で3手目以降も含む）
    if (!cpuGameStore.isPlayerTurn) {
      cpuMove();
    }
  }

  // プレイヤーの着手処理
  function handlePlaceStone(position: Position): void {
    if (isBoardDisabled.value) {
      return;
    }

    // 黒番の場合は禁手チェック（Zig 単一ソースの thin wasm 経由。#37 P1）
    if (cpuGameStore.currentTurn === "black") {
      if (isForbiddenForBlack(boardStore.board, position.row, position.col)) {
        // 禁手位置にcrossマークを表示
        showForbiddenMark(position);
        return;
      }
    }

    // 禁手マークをクリア
    clearForbiddenMark();

    // 石を配置
    cpuGameStore.addMove(position, cpuGameStore.currentTurn);
    audioStore.playSfx("stone-place");
    getBoardAnnouncer()?.announcePlayerMove(position);

    // 勝敗判定
    if (cpuGameStore.isGameOver) {
      handleGameEnd();
      return;
    }

    // CPUの手番
    cpuMove();
  }

  // CPUの着手処理（Web Worker経由）
  async function cpuMove(): Promise<void> {
    if (cpuGameStore.isGameOver) {
      return;
    }

    // 思考中セリフを表示
    showDialogue("cpuThinking");

    // 少し待ってからUI更新（思考開始を見せる）
    await new Promise<void>((resolve) => {
      setTimeout(resolve, CPU_THINKING_INTRO_MS);
    });

    // Worker経由でAIに着手をリクエスト
    const response = await requestMove(
      boardStore.board,
      cpuGameStore.currentTurn,
      cpuGameStore.difficulty,
      preferencesStore.fastCpuMove,
    );

    // Phase 2: この解決点と applyCpuMove の間に coach 分岐（保留/解放/破棄）が入る
    applyCpuMove(response.position);
  }

  // CPU応手を盤面へ適用する（Phase 2 の差し替え点）
  function applyCpuMove(position: Position): void {
    cpuGameStore.addMove(position, cpuGameStore.currentTurn);
    audioStore.playSfx("stone-place");
    getBoardAnnouncer()?.announceCpuMove(position);

    // 勝敗判定
    if (cpuGameStore.isGameOver) {
      handleGameEnd();
    } else {
      // CPUが着手した後、プレイヤーの番
      showDialogue("cpuAdvantage");
    }
  }

  // ゲーム終了処理
  function handleGameEnd(): void {
    const { winner } = cpuGameStore;
    let result: BattleResult = "draw";

    if (winner === null) {
      result = "draw";
      cutinType.value = "draw";
    } else if (winner === cpuGameStore.playerColor) {
      result = "win";
      cutinType.value = "win";
      showDialogue("playerWin");
      audioStore.playSfx("clear");
    } else {
      result = "lose";
      cutinType.value = "lose";
      showDialogue("cpuWin");
      audioStore.playSfx("incorrect");
    }

    // 棋譜を文字列化
    const moveHistoryStr = cpuGameStore.moveHistory
      .map((pos) => formatMove(pos))
      .join(" ");

    // 記録を保存
    cpuRecordStore.addRecord(
      cpuGameStore.difficulty,
      cpuGameStore.playerFirst,
      result,
      cpuGameStore.moveCount,
      moveHistoryStr,
      appStore.cpuJushu ?? undefined,
    );

    // 勝敗結果を読み上げ
    getBoardAnnouncer()?.announceGameResult(result);

    // カットイン表示（自動消滅タイマー付き）
    showCutin(cutinType.value);
  }

  // 待った機能（2手戻す）
  function handleUndo(): void {
    if (!cpuGameStore.canUndo || isThinking.value) {
      return;
    }
    hideCutin();
    cpuGameStore.undoMoves(2);
    clearForbiddenMark();

    if (!cpuGameStore.isPlayerTurn) {
      cpuMove();
    }
  }

  // もう一度
  function handleRematch(): void {
    if (!appStore.cpuDifficulty || appStore.cpuPlayerFirst === null) {
      return;
    }
    clearForbiddenMark();
    hideCutin();
    startGame();
  }

  // 振り返りを開く
  function handleOpenReview(): void {
    const [latestRecord] = cpuRecordStore.records;
    if (latestRecord?.moveHistory) {
      appStore.openCpuReview(latestRecord.id);
    }
  }

  return {
    isBoardDisabled,
    cutinType,
    startGame,
    handlePlaceStone,
    cpuMove,
    handleUndo,
    handleRematch,
    handleOpenReview,
  };
}
