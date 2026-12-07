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
import type { CharacterType } from "@/types/character";
import type { CoachFlowStone } from "@/types/coach";
import type { BattleResult, CpuDifficulty } from "@/types/cpu";
import type { Position } from "@/types/game";

import { fallbackPosition } from "@/logic/cpu/core/boardUtils";
import { isForbiddenForBlack } from "@/logic/cpu/wasm/forbiddenAdapter";
import { formatMove } from "@/logic/gameRecordParser";
import { useAppStore } from "@/stores/appStore";
import { useAudioStore } from "@/stores/audioStore";
import { useBoardStore } from "@/stores/boardStore";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { useCpuRecordStore } from "@/stores/cpuRecordStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import type {
  CoachMessageOptions,
  CpuDialogueSituation,
} from "./useCpuDialogue";
import type { UseCpuPlayerReturn } from "./useCpuPlayer";

import {
  useCoachGameFlow,
  type UseCoachGameFlowReturn,
} from "./useCoachGameFlow";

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
  /** useCpuPlayer の世代トークン（coach の stale 応答破棄用） */
  cpuGeneration: Ref<number>;
  /** シチュエーション別セリフ表示（useCpuDialogue） */
  showDialogue: (situation: CpuDialogueSituation) => void;
  /** coach 用発話口（useCpuDialogue） */
  showCoachMessage: (options: CoachMessageOptions) => void;
  /** セリフをクリア（useCpuDialogue） */
  clearDialogue: () => void;
  /** 対局相手キャラ（coach 解説の口調に使う。useCpuDialogue） */
  cpuCharacter: Ref<CharacterType>;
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
  /** coach が対局進行を握っているか（評価中/介入中） */
  isCoachActive: Ref<boolean>;
  /** 解説の続きが残っているか（吹き出しの送りインジケータ用） */
  isCoachAwaitingContinue: Ref<boolean>;
  /** 解説の続きへ送る */
  advanceCoachMessage: () => void;
  /** 解説の切り替えボタン（2つ以上のときだけ出す。07） */
  explanationViews: Ref<{ id: string; label: string }[]>;
  /** 選択中のビュー id */
  activeViewId: Ref<string>;
  /** 解説のビューを切り替える */
  selectExplanationView: (viewId: string) => void;
  /** 現在のビューの仮石（攻めの流れ。振り返りツールと同じ石+番号表示） */
  flowStones: Ref<CoachFlowStone[]>;
  /** 現在表示中の解説に登場する連珠用語のグロス（右パネル表示用。07） */
  glossaryEntries: Ref<{ term: string; text: string }[]>;
  /** 「詰みの流れ」で相手の受けが複数ある局面 */
  flowBranchPoints: UseCoachGameFlowReturn["flowBranchPoints"];
  /** 表示中の解説が盤から外して見せる石（「詰みの流れ」の間の実手） */
  hiddenStone: UseCoachGameFlowReturn["hiddenStone"];
  /** 相手の受けを選び直す */
  selectFlowBranch: UseCoachGameFlowReturn["selectFlowBranch"];
  /** ゲームを開始（onMounted / リマッチ共通の中核処理） */
  startGame: () => void;
  /** プレイヤーの着手処理 */
  handlePlaceStone: (position: Position) => void;
  /** CPUの着手処理（Web Worker経由） */
  cpuMove: () => Promise<void>;
  /**
   * 待ったが押せるか。プレイヤーの手番か終局後で、CPU の思考中・指導中でないとき。
   * CPU の手番（演出待ち・思考・最小待機・承認セリフの間）は押せない
   */
  canUndoNow: ComputedRef<boolean>;
  /** 待った（2手戻す） */
  handleUndo: () => void;
  /** もう一度（リマッチ） */
  handleRematch: () => void;
  /** 振り返りを開く */
  handleOpenReview: () => void;
  /** coach 介入 UI の選択（"redo" / "proceed"）を処理 */
  selectCoachChoice: (choiceId: string) => void;
  /** 進行中の指導を打ち切る（中断時の後始末。SFC の戻る確認から呼ぶ） */
  cancelCoach: () => void;
}

/** CPUの思考開始を見せるための待機時間（ミリ秒） */
const CPU_THINKING_INTRO_MS = 100;

export function useCpuGameFlow(deps: UseCpuGameFlowDeps): UseCpuGameFlowReturn {
  const {
    requestMove,
    isThinking,
    cpuGeneration,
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
    getBoardAnnouncer,
  } = deps;

  const appStore = useAppStore();
  const cpuGameStore = useCpuGameStore();
  const cpuRecordStore = useCpuRecordStore();
  const boardStore = useBoardStore();
  const preferencesStore = usePreferencesStore();
  const audioStore = useAudioStore();

  // 指導対局フロー（評価と CPU 思考の並列制御・介入 UI）。
  // applyCpuMove / cpuMove は関数宣言のため巻き上げられ、この時点で参照可能。
  const coachFlow = useCoachGameFlow({
    requestMove,
    cpuGeneration,
    applyCpuMove,
    plainCpuMove: cpuMove,
    showThinking: () => showDialogue("cpuThinking"),
    showCoachMessage,
    clearDialogue,
    cpuCharacter,
  });

  // カットイン種別（勝敗演出）
  const cutinType = ref<"win" | "draw" | "lose">("win");

  // 盤面無効化（coach 評価中/介入中も入力を止める）
  const isBoardDisabled = computed(
    () =>
      cpuGameStore.isGameOver ||
      !cpuGameStore.isPlayerTurn ||
      isThinking.value ||
      isCutinVisible.value ||
      coachFlow.isActive.value,
  );

  // 待ったが押せるか。CPU の手番に戻すと、待っていた CPU の手と戻した後の CPU の手が
  // 両方盤に置かれる（worker の応答から最小待機が終わるまでは isThinking が false）
  const canUndoNow = computed(
    () =>
      cpuGameStore.canUndo &&
      (cpuGameStore.isPlayerTurn || cpuGameStore.isGameOver) &&
      !isThinking.value &&
      !coachFlow.isActive.value,
  );

  // CPU の手の要求の世代。対局をやり直したら進め、前の対局への応答を捨てる
  let cpuMoveGeneration = 0;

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

    cpuMoveGeneration++;
    const opening = buildOpeningOption();
    cpuGameStore.startGame(
      appStore.cpuDifficulty,
      appStore.cpuPlayerFirst,
      opening,
      preferencesStore.coachEnabled,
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

    // 既に石がある交点には打てない。盤クリックは RenjuBoard 側で空点しか
    // 拾わないが、キーボード着手（WASD + Space）はカーソル位置をそのまま
    // 渡してくるため、ここで弾かないと同じ座標が moveHistory に二重登録される。
    if (boardStore.board[position.row]?.[position.col] !== null) {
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
      // 打ち直し待ちのガイド（マークと解説の切り替え）は、この手で役目を終える。
      // 勝ちで終わると runCoachedMove を通らないので、ここで片付ける。
      if (cpuGameStore.coachEnabled) {
        coachFlow.cancel();
      }
      handleGameEnd();
      return;
    }

    // CPUの手番。指導対局なら評価と並列に進める（coach が CPU 応手を管理）。
    if (cpuGameStore.coachEnabled) {
      coachFlow.runCoachedMove();
    } else {
      cpuMove();
    }
  }

  // CPUの着手処理（Web Worker経由）
  async function cpuMove(): Promise<void> {
    if (cpuGameStore.isGameOver) {
      return;
    }
    const generation = ++cpuMoveGeneration;

    // 思考中セリフを表示
    showDialogue("cpuThinking");

    // 少し待ってからUI更新（思考開始を見せる）
    await new Promise<void>((resolve) => {
      setTimeout(resolve, CPU_THINKING_INTRO_MS);
    });
    if (generation !== cpuMoveGeneration) {
      return;
    }

    // Worker経由でAIに着手をリクエスト
    const response = await requestMove(
      boardStore.board,
      cpuGameStore.currentTurn,
      cpuGameStore.difficulty,
      preferencesStore.fastCpuMove,
    );
    // 待つ間に対局をやり直した（前の盤への手は置かない）
    if (generation !== cpuMoveGeneration) {
      return;
    }

    // Phase 2: この解決点と applyCpuMove の間に coach 分岐（保留/解放/破棄）が入る
    applyCpuMove(response.position);
  }

  // CPU応手を盤面へ適用する（Phase 2 の差し替え点）
  function applyCpuMove(proposed: Position): void {
    const color = cpuGameStore.currentTurn;
    let position = proposed;
    // 置けない手（埋まった点）なら、空いている点に打つ。打たずに返すと手番が CPU の
    // まま残り、待ったも押せずに対局が止まる
    if (!cpuGameStore.addMove(position, color)) {
      const fallback = fallbackPosition(boardStore.board);
      console.error("CPU の手が置けない:", proposed, "→", fallback);
      if (!fallback || !cpuGameStore.addMove(fallback, color)) {
        return;
      }
      position = fallback;
    }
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

    // 記録を保存（指導対局はイベントログと coached フラグを付ける。02 §2.5）
    cpuRecordStore.addRecord(
      cpuGameStore.difficulty,
      cpuGameStore.playerFirst,
      result,
      cpuGameStore.moveCount,
      moveHistoryStr,
      appStore.cpuJushu ?? undefined,
      cpuGameStore.coachEnabled
        ? { coached: true, events: [...cpuGameStore.coachEvents] }
        : undefined,
    );

    // 勝敗結果を読み上げ
    getBoardAnnouncer()?.announceGameResult(result);

    // カットイン表示（自動消滅タイマー付き）
    showCutin(cutinType.value);
  }

  // 待った機能（2手戻す）。coach 介入中は不可（介入の打ち直しを使う）。
  function handleUndo(): void {
    if (!canUndoNow.value) {
      return;
    }
    hideCutin();
    // 盤に残っている指導の表示（打ち直しのガイド、相手の詰みの知らせ）は、
    // 戻した局面には合わない。
    if (cpuGameStore.coachEnabled) {
      coachFlow.cancel();
    }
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
    // 進行中の指導があれば打ち切ってから再開する。
    coachFlow.cancel();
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
    isCoachActive: coachFlow.isActive,
    isCoachAwaitingContinue: coachFlow.isAwaitingContinue,
    advanceCoachMessage: coachFlow.advanceMessage,
    explanationViews: coachFlow.explanationViews,
    activeViewId: coachFlow.activeViewId,
    selectExplanationView: coachFlow.selectExplanationView,
    flowStones: coachFlow.flowStones,
    glossaryEntries: coachFlow.glossaryEntries,
    flowBranchPoints: coachFlow.flowBranchPoints,
    hiddenStone: coachFlow.hiddenStone,
    selectFlowBranch: coachFlow.selectFlowBranch,
    startGame,
    handlePlaceStone,
    cpuMove,
    canUndoNow,
    handleUndo,
    handleRematch,
    handleOpenReview,
    selectCoachChoice: coachFlow.selectCoachChoice,
    cancelCoach: coachFlow.cancel,
  };
}
