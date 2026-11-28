/**
 * 指導対局モードの対局フロー統合Composable
 *
 * docs/coach-mode/02-phase2-game-flow.md §2.2。
 *
 * プレイヤー着手直後に coach 評価と CPU 思考を**並列**に開始し、純粋状態機械
 * （`coachFlowMachine.ts`）で合流させる。介入判定は評価完了で即分岐し、CPU 応手は
 * 保留 → 解放/破棄する。副作用（応手適用・介入 UI・undo・後始末）はこの composable が担う。
 *
 * - 世代トークン（activeGeneration + useCpuPlayer.generation）で undo 後に遅延して
 *   届いた応手・評価結果を破棄する
 * - デッドライン（CPU 応手準備完了 +DEFAULT_DEADLINE_MS）超過・評価エラーは介入なしで続行する
 * - 珠型/ブック内・提示手と同じ手の打ち直しは評価をスキップする
 * - 介入は詰みの見逃しだけ（docs/coach-mode/08）。評価は詰み探索だけで、着手前の盤で
 *   決まる部分はプレイヤーの考慮中に先読みする（08 §3.5）
 */

import { ref, watch, type Ref } from "vue";

import type { CharacterType } from "@/types/character";
import type {
  CoachChoice,
  CoachExplanation,
  CoachExplanationMessage,
  CoachFlowStone,
  CoachIntervention,
} from "@/types/coach";
import type { BoardState, Position } from "@/types/game";

import { decideFromCoachEval } from "@/logic/cpu/coach/coachDecision";
import {
  buildApprovalMessage,
  buildRedoGuideMessage,
} from "@/logic/cpu/coach/coachDialogues";
import { COACH_DEADLINE_MS } from "@/logic/cpu/coach/coachEvalLimits";
import {
  buildExplanation,
  buildRedoGuideMarks,
} from "@/logic/cpu/coach/coachExplanation";
import {
  initialCoachFlowState,
  onCpuResult,
  onDeadline,
  onEvalResult,
  onProceed,
  onRedo,
  type CoachFlowEffect,
  type CoachFlowResult,
  type CoachFlowState,
} from "@/logic/cpu/coach/coachFlowMachine";
import { termsIn } from "@/logic/cpu/coach/coachGlossary";
import { shouldSkipCoaching } from "@/logic/cpu/coach/coachSkip";
import { findMissedImmediateWin } from "@/logic/cpu/core/immediateWin";
import { formatMove } from "@/logic/gameRecordParser";
import { isOpeningMove } from "@/logic/reviewLogic";
import { useBoardStore } from "@/stores/boardStore";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import type { CoachMessageOptions } from "./useCpuDialogue";
import type { UseCpuPlayerReturn } from "./useCpuPlayer";

import { useCoachEvaluator } from "./useCoachEvaluator";

/** coach マーク用の dialogueIndex（禁手 -1・CPU 最終手 -2 と衝突させない） */
const COACH_MARK_DIALOGUE_INDEX = -3;

/** デッドライン（CPU 応手準備完了からの猶予、ミリ秒） */
// 評価 1 回の最悪の和（coachEvalLimits.worstCaseMs）より長く取る。CPU 思考と並列に
// 走るので実際の追加待ちは評価時間との差分のみ。
const DEFAULT_DEADLINE_MS = COACH_DEADLINE_MS;

/** 正解打ち直しの承認セリフを見せてから CPU が着手するまでの間（ミリ秒） */
const APPROVAL_LINGER_MS = 1200;

/**
 * ボス指示（2026-08-02）: コーチはフブキ専用。対局相手が誰でも常にフブキの
 * 口調で解説する（みこの分岐は削除済み）。
 */
function toCoachCharacter(_character: CharacterType): "fubuki" {
  return "fubuki";
}

export interface UseCoachGameFlowDeps {
  /** CPU 着手リクエスト（useCpuPlayer） */
  requestMove: UseCpuPlayerReturn["requestMove"];
  /** useCpuPlayer の世代トークン（stale 応答破棄用） */
  cpuGeneration: Ref<number>;
  /** CPU 応手を盤へ適用し通常フローへ復帰する（useCpuGameFlow.applyCpuMove） */
  applyCpuMove: (position: Position) => void;
  /** 通常の CPU 着手（評価スキップ時に使う。useCpuGameFlow.cpuMove） */
  plainCpuMove: () => Promise<void>;
  /** 思考中/評価待ちの表示（showDialogue("cpuThinking")） */
  showThinking: () => void;
  /** coach 用発話口（useCpuDialogue.showCoachMessage） */
  showCoachMessage: (options: CoachMessageOptions) => void;
  /** セリフをクリア（useCpuDialogue.clearDialogue） */
  clearDialogue: () => void;
  /** 対局相手キャラ（解説の口調に使う。useCpuDialogue.cpuCharacter） */
  cpuCharacter: Ref<CharacterType>;
  /** デッドライン（テスト用に上書き可能） */
  deadlineMs?: number;
}

export interface UseCoachGameFlowReturn {
  /** coach が対局進行を握っているか（評価中/介入中）。盤面無効化・undo 抑止に使う */
  isActive: Ref<boolean>;
  /** 解説の続きが残っているか（吹き出しに送りインジケータを出す） */
  isAwaitingContinue: Ref<boolean>;
  /** 続きのセリフへ送る */
  advanceMessage: () => void;
  /** 解説の切り替えボタン（2つ以上のときだけ出す） */
  explanationViews: Ref<{ id: string; label: string }[]>;
  /** 選択中のビュー id */
  activeViewId: Ref<string>;
  /** 解説のビューを切り替える */
  selectExplanationView: (viewId: string) => void;
  /** 現在のビューの仮石（攻めの流れ。振り返りツールと同じ石+番号表示） */
  flowStones: Ref<CoachFlowStone[]>;
  /** 現在表示中の解説に登場する連珠用語のグロス（右パネル表示用。07） */
  glossaryEntries: Ref<{ term: string; text: string }[]>;
  /** プレイヤー着手後に評価と CPU 思考を並列開始する */
  runCoachedMove: () => Promise<void>;
  /** 介入 UI の選択（"redo" / "proceed"）を処理する */
  selectCoachChoice: (choiceId: string) => void;
  /** 進行中の指導を打ち切る（中断・リマッチ・勝敗確定時の後始末） */
  cancel: () => void;
}

function isSamePosition(a: Position, b: Position): boolean {
  return a.row === b.row && a.col === b.col;
}

export function useCoachGameFlow(
  deps: UseCoachGameFlowDeps,
): UseCoachGameFlowReturn {
  const {
    requestMove,
    cpuGeneration,
    applyCpuMove,
    plainCpuMove,
    showThinking,
    showCoachMessage,
    clearDialogue,
    cpuCharacter,
  } = deps;
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;

  const cpuGameStore = useCpuGameStore();
  const boardStore = useBoardStore();
  const preferencesStore = usePreferencesStore();
  const {
    precompute,
    evaluateMove,
    abortEvaluation,
    cancel: cancelEval,
  } = useCoachEvaluator();

  const isActive = ref(false);
  /** 解説の続きが残っているか（吹き出しに送りインジケータを出す） */
  const isAwaitingContinue = ref(false);
  /** 解説の切り替えボタン（右パネル。1つだけなら出さない） */
  const explanationViews = ref<{ id: string; label: string }[]>([]);
  /** 選択中のビュー */
  const activeViewId = ref("");
  /** 選択中のビューの仮石（攻めの流れ。振り返りツールと同じ石+番号表示） */
  const flowStones = ref<CoachFlowStone[]>([]);
  /** 現在表示中の解説に登場する連珠用語のグロス（右パネル表示用。07） */
  const glossaryEntries = ref<{ term: string; text: string }[]>([]);
  /** 未表示の解説メッセージ（1つずつ見せる） */
  let messageQueue: CoachExplanationMessage[] = [];
  /** 最後のメッセージに添える選択肢 */
  let pendingChoices: { id: string; text: string }[] | null = null;
  /** 表示中の解説（ビュー切り替えのため保持） */
  let currentExplanation: CoachExplanation | null = null;

  // 現在のライフサイクルの状態機械と付随情報。
  let state: CoachFlowState = initialCoachFlowState();
  let activeGeneration = 0;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let currentIntervention: CoachIntervention | null = null;
  let currentMoveIndex = -1;
  let currentPlayed: Position | null = null;
  // 直前に提示した最善手（同じ手を打ち直したら評価スキップ用）。
  let pendingRedo: { moveIndex: number; bestMove: Position } | null = null;

  function clearDeadline(): void {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
  }

  /** 状態機械の結果（新状態 + 副作用）を適用する。 */
  function dispatch(generation: number, result: CoachFlowResult): void {
    if (generation !== activeGeneration) {
      return;
    }
    const [nextState, effects] = result;
    state = nextState;
    for (const effect of effects) {
      runEffect(effect);
    }
  }

  function runEffect(effect: CoachFlowEffect): void {
    switch (effect.type) {
      case "release":
        clearDeadline();
        applyCpuMove(effect.response.position);
        break;
      case "intervene":
        showIntervention(effect.intervention);
        break;
      case "undo":
        clearDialogue();
        boardStore.clearMarks();
        flowStones.value = [];
        glossaryEntries.value = [];
        cpuGameStore.undoMoves(1);
        break;
      case "settle":
        finish();
        break;
      default:
        break;
    }
  }

  /**
   * 右側の用語パネルを更新する（07 用語パネル）。
   *
   * lead + 現在表示中のビューの全メッセージのテキストから用語を求め直す。
   * パネルは受動表示なので「初出だけ」のような制限は無く、表示中の解説に
   * 出てくる用語を毎回すべて出す。
   */
  function updateGlossaryEntries(
    lead: CoachExplanationMessage | undefined,
    viewMessages: CoachExplanationMessage[],
  ): void {
    const texts = [lead?.text, ...viewMessages.map((m) => m.text)].filter(
      (t): t is string => t !== undefined,
    );
    glossaryEntries.value = termsIn(texts);
  }

  /**
   * 介入セリフを吹き出しへ流す。マークは呼び出し側で管理する。
   *
   * 吹き出しは実質 2〜3 行しか入らないため、解説を1つに連結すると溢れて
   * スクロールしないと読めない。1メッセージずつ見せ、最後のメッセージに
   * 選択肢を添える（送りは `advanceMessage`）。
   */
  function showExplanationMessage(explanation: CoachExplanation): void {
    pendingChoices = [
      { id: "redo", text: "打ち直す" },
      { id: "proceed", text: "このまま進む" },
    ];
    currentExplanation = explanation;
    explanationViews.value = explanation.views.map((v) => ({
      id: v.id,
      label: v.label,
    }));
    activeViewId.value = explanation.views[0]?.id ?? "";
    // 導入（共通）→ 選択中ビューの本文、の順に見せる。
    messageQueue = [
      explanation.lead,
      ...(explanation.views[0]?.messages ?? []),
    ];
    updateGlossaryEntries(
      explanation.lead,
      explanation.views[0]?.messages ?? [],
    );
    applyViewMarks(explanation.views[0]);
    showNextExplanationMessage();
  }

  /** ビューの盤面マークを差し替える。 */
  function applyViewMarks(
    view: CoachExplanation["views"][number] | undefined,
  ): void {
    boardStore.clearMarks();
    flowStones.value = view?.stones ?? [];
    if (!view) {
      return;
    }
    boardStore.addMarks(
      view.marks.map((mark) => ({
        positions: mark.positions,
        markType: mark.markType,
        label: mark.label,
      })),
      COACH_MARK_DIALOGUE_INDEX,
    );
  }

  /**
   * 解説のビューを切り替える（右パネルのボタンから。07）。
   *
   * セリフと盤面マークを同時に差し替える。導入は再掲せず本文だけ出す。
   */
  function selectExplanationView(viewId: string): void {
    if (!currentExplanation || activeViewId.value === viewId) {
      return;
    }
    const view = currentExplanation.views.find((v) => v.id === viewId);
    if (!view) {
      return;
    }
    activeViewId.value = viewId;
    applyViewMarks(view);
    messageQueue = [...view.messages];
    updateGlossaryEntries(currentExplanation.lead, view.messages);
    showNextExplanationMessage();
  }

  /** キューの先頭を表示する。最後の1つには選択肢を添える。 */
  function showNextExplanationMessage(): void {
    const next = messageQueue.shift();
    if (!next) {
      return;
    }
    const isLast = messageQueue.length === 0;
    showCoachMessage({
      text: next.text,
      emotion: next.emotion,
      choices: isLast ? (pendingChoices ?? undefined) : undefined,
    });
    isAwaitingContinue.value = !isLast;
  }

  /** 続きのセリフへ送る（吹き出しのクリック / キー入力から呼ぶ）。 */
  function advanceMessage(): void {
    if (!isAwaitingContinue.value) {
      return;
    }
    showNextExplanationMessage();
  }

  function showIntervention(intervention: CoachIntervention): void {
    currentIntervention = intervention;
    const explanation = buildExplanation(intervention, cpuCharacter.value, {
      playerColor: playerColor(),
    });
    showExplanationMessage(explanation);
  }

  /** 打ち直し待ちの間、提示手のマークとガイドセリフを盤に残す。 */
  function showRedoGuide(bestMove: Position): void {
    flowStones.value = [];
    // 解説は終わったので用語パネルも消す（07）。
    glossaryEntries.value = [];
    boardStore.addMarks(
      buildRedoGuideMarks(bestMove).map((mark) => ({
        positions: mark.positions,
        markType: mark.markType,
        label: mark.label,
      })),
      COACH_MARK_DIALOGUE_INDEX,
    );
    const guide = buildRedoGuideMessage(
      toCoachCharacter(cpuCharacter.value),
      formatMove(bestMove),
    );
    showCoachMessage({ text: guide.text, emotion: guide.emotion });
  }

  /** ライフサイクル終了の後始末。CPU 応手適用後・undo 後・打ち切り時に呼ぶ。 */
  function finish(): void {
    clearDeadline();
    boardStore.clearMarks();
    flowStones.value = [];
    glossaryEntries.value = [];
    isActive.value = false;
    isAwaitingContinue.value = false;
    messageQueue = [];
    pendingChoices = null;
    currentIntervention = null;
    currentExplanation = null;
    explanationViews.value = [];
    activeViewId.value = "";
  }

  function recordEvent(choice: CoachChoice): void {
    if (!currentIntervention || !currentPlayed) {
      return;
    }
    cpuGameStore.addCoachEvent({
      moveIndex: currentMoveIndex,
      category: currentIntervention.category,
      bestMove: currentIntervention.bestMove,
      playedMove: currentPlayed,
      choice,
    });
  }

  /** 現在の棋譜文字列（gameRecordParser 互換）。 */
  function historyString(): string {
    return cpuGameStore.moveHistory.map((pos) => formatMove(pos)).join(" ");
  }

  async function runCoachedMove(): Promise<void> {
    if (cpuGameStore.isGameOver) {
      return;
    }

    // 打ち直し待ちのガイドマークは着手した時点で役目を終える。
    boardStore.clearMarks();
    flowStones.value = [];

    const moveIndex = cpuGameStore.moveCount - 1;
    const playedMove = cpuGameStore.moveHistory[moveIndex] ?? null;

    // 提示手と同じ手の打ち直し → 評価スキップ + 承認セリフ（結果が自明）。
    if (
      pendingRedo &&
      playedMove &&
      pendingRedo.moveIndex === moveIndex &&
      isSamePosition(playedMove, pendingRedo.bestMove)
    ) {
      pendingRedo = null;
      const approval = buildApprovalMessage(
        toCoachCharacter(cpuCharacter.value),
      );
      showCoachMessage({ text: approval.text, emotion: approval.emotion });
      // 承認セリフを一定時間見せてから CPU が着手する（即上書きを防ぐ）。
      await new Promise<void>((resolve) => {
        setTimeout(resolve, APPROVAL_LINGER_MS);
      });
      await plainCpuMove();
      return;
    }
    pendingRedo = null;

    // 珠型/ブック内はスキップ → 通常の CPU 応手。
    if (shouldSkipCoaching(historyString(), moveIndex)) {
      await plainCpuMove();
      return;
    }

    // ── 評価と CPU 思考を並列開始 ──
    const generation = ++activeGeneration;
    state = initialCoachFlowState();
    currentIntervention = null;
    currentMoveIndex = moveIndex;
    currentPlayed = playedMove;
    isActive.value = true;
    // 評価待ちの表示（fastCpuMove 併用時も評価時間が露出しないよう）。
    showThinking();

    const moveHistory = historyString();

    // ── 探索前の即時チェック: 五の見逃し ──
    // 盤1枚の全走査で分かる判定なので、探索を待たずにここで済ませる（一番
    // わかりやすい「そこに打てば五だった」を、評価の所要時間に左右させない）。
    const missedFive = playedMove
      ? findMissedImmediateWin(
          boardWithoutMove(playedMove),
          playerColor(),
          playedMove,
        )
      : null;
    if (missedFive && playedMove) {
      dispatch(
        generation,
        onEvalResult(state, {
          category: "missedFive",
          bestMove: missedFive,
          playedMove,
          scoreDiff: 0,
        }),
      );
      startCpuThinking(generation);
      return;
    }

    // 評価（介入判定は評価完了で即分岐）。
    const evalStartedAt = performance.now();
    evaluateMove(moveHistory)
      .then((result) => {
        const intervention =
          result && playedMove ? decideFromCoachEval(result, playedMove) : null;
        if (import.meta.env.DEV) {
          console.warn(
            `[coach] eval done in ${Math.round(performance.now() - evalStartedAt)}ms`,
            {
              ownWin: result?.ownWin?.type,
              playedWins: result?.playedWins,
              opponentWin: result?.opponentWin?.type,
              category: intervention?.category,
              phase: state.phase,
            },
          );
        }
        dispatch(generation, onEvalResult(state, intervention));
      })
      .catch(() => {
        // 評価エラーは介入なしで続行（指導が対局を壊さないこと最優先）。
        dispatch(generation, onEvalResult(state, null));
      });

    startCpuThinking(generation);
  }

  /** CPU 思考を並列に走らせ、応手到着で状態機械へ流す。 */
  function startCpuThinking(generation: number): void {
    const cpuPromise = requestMove(
      cpuGameStore.board,
      cpuGameStore.currentTurn,
      cpuGameStore.difficulty,
      preferencesStore.fastCpuMove,
    );
    // requestMove は executor 内で同期的に generation を更新するため直後に読める。
    const cpuGen = cpuGeneration.value;
    cpuPromise.then((response) => {
      // undo 等で新リクエストが出ていれば stale（この応手は古い盤面への手）。
      if (cpuGen !== cpuGeneration.value) {
        return;
      }
      dispatch(generation, onCpuResult(state, response));
      // デッドラインは CPU 応手準備完了から測る。
      startDeadline(generation);
    });
  }

  /** プレイヤーの石色。 */
  function playerColor(): "black" | "white" {
    return cpuGameStore.playerFirst ? "black" : "white";
  }

  /** 実手を取り除いた盤面のコピー（着手前の局面）。 */
  function boardWithoutMove(playedMove: Position): BoardState {
    return cpuGameStore.board.map((line, row) =>
      line.map((cell, col) =>
        row === playedMove.row && col === playedMove.col ? null : cell,
      ),
    );
  }

  function startDeadline(generation: number): void {
    clearDeadline();
    deadlineTimer = setTimeout(() => {
      if (generation === activeGeneration && state.phase === "evaluating") {
        if (import.meta.env.DEV) {
          console.warn(
            "[coach] deadline exceeded, releasing without intervention",
          );
        }
        // 探索は途中で止められない。残すと次の手の先読みや評価がその後ろで
        // 待たされるので、worker ごと止める（08 §6.3）。
        abortEvaluation();
      }
      dispatch(generation, onDeadline(state));
    }, deadlineMs);
  }

  function selectCoachChoice(choiceId: string): void {
    if (!isActive.value || !currentIntervention) {
      return;
    }
    const generation = activeGeneration;
    if (choiceId === "redo") {
      recordEvent("redo");
      const { bestMove } = currentIntervention;
      pendingRedo = {
        moveIndex: currentMoveIndex,
        bestMove,
      };
      dispatch(generation, onRedo(state));
      // undo/settle でマークとセリフが消えたあとに提示手のガイドを残す
      // （消えたままだと提示手を覚えていないと打ち直せない）。
      showRedoGuide(bestMove);
    } else if (choiceId === "proceed") {
      recordEvent("proceed");
      dispatch(generation, onProceed(state));
      // CPU 応手が未着なら選択肢を消して待機表示へ（解放は到着時）。
      if (state.phase === "awaitingRelease") {
        showThinking();
      }
    }
  }

  function cancel(): void {
    // 進行中の評価・CPU 応手コールバックを stale 化する。
    activeGeneration++;
    clearDeadline();
    // 評価も先読みも止める（走っていなければ worker はそのまま）。
    cancelEval();
    if (isActive.value) {
      boardStore.clearMarks();
      flowStones.value = [];
      glossaryEntries.value = [];
      clearDialogue();
    }
    isActive.value = false;
    isAwaitingContinue.value = false;
    messageQueue = [];
    pendingChoices = null;
    currentIntervention = null;
    pendingRedo = null;
    state = initialCoachFlowState();
    state.phase = "settled";
  }

  // ── 先読み（08 §3.5）──
  // プレイヤーの手番が始まったら、着手前の盤だけで決まる部分（自分の詰みの検出と
  // 初手の検査）を先に走らせる。CPU の着手・待った・打ち直し・対局開始のどの経路でも
  // 棋譜が変わるので、経路ごとに呼び出しを置かず、ここ 1 か所で見る。
  watch(
    () =>
      cpuGameStore.coachEnabled &&
      !cpuGameStore.isGameOver &&
      cpuGameStore.isPlayerTurn &&
      !isOpeningMove(cpuGameStore.moveCount)
        ? historyString()
        : null,
    (positionHistory) => {
      if (positionHistory !== null) {
        precompute(positionHistory);
      }
    },
    { immediate: true },
  );

  return {
    isActive,
    isAwaitingContinue,
    advanceMessage,
    explanationViews,
    activeViewId,
    selectExplanationView,
    flowStones,
    glossaryEntries,
    runCoachedMove,
    selectCoachChoice,
    cancel,
  };
}
