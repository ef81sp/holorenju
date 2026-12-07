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
 * - 相手の詰みの手順に入ったら、対局を止めずに知らせる（`coachMateNotice`。08 §6.9）。
 *   その間は「ここに受ければ」の介入を出さない
 * - 介入は詰みの見逃しだけ（docs/coach-mode/08）。評価は詰み探索だけで、着手前の盤で
 *   決まる部分はプレイヤーの考慮中に先読みする（08 §3.5）
 */

import { ref, watch, type Ref } from "vue";

import type { CoachFlowBranchPoint } from "@/logic/cpu/coach/coachFlowBranches";
import type { CharacterType } from "@/types/character";
import type {
  CoachChoice,
  CoachFlowStone,
  CoachIntervention,
  CoachOpponentWin,
  CoachPrecomputeResult,
} from "@/types/coach";
import type { BoardState, Position } from "@/types/game";

import {
  decideIntervention,
  decideMissedFive,
} from "@/logic/cpu/coach/coachDecision";
import {
  buildApprovalMessage,
  buildRedoGuideMessage,
  buildWinHintMessage,
  COACH_SPEAKER,
  type CoachCharacter,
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
import {
  afterOpponentReply,
  buildMateNoticeExplanation,
  decideMateNotice,
  type CoachMateNotice,
} from "@/logic/cpu/coach/coachMateNotice";
import {
  shouldSkipCoaching,
  shouldSkipPrecompute,
} from "@/logic/cpu/coach/coachSkip";
import { isSamePosition } from "@/logic/cpu/core/boardUtils";
import { formatMove } from "@/logic/gameRecordParser";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import type { CoachMessageOptions } from "./useCpuDialogue";
import type { UseCpuPlayerReturn } from "./useCpuPlayer";

import { useCoachEvaluator } from "./useCoachEvaluator";
import { useCoachExplanationView } from "./useCoachExplanationView";

/** デッドライン（CPU 応手準備完了からの猶予、ミリ秒） */
// 評価 1 回の最悪の和（coachEvalLimits.worstCaseMs）より長く取る。CPU 思考と並列に
// 走るので実際の追加待ちは評価時間との差分のみ。
const DEFAULT_DEADLINE_MS = COACH_DEADLINE_MS;

/** 正解打ち直しの承認セリフを見せてから CPU が着手するまでの間（ミリ秒） */
const APPROVAL_LINGER_MS = 1200;

/** 指導の話し手は対局相手によらない（`COACH_SPEAKER`）。 */
function toCoachCharacter(_character: CharacterType): CoachCharacter {
  return COACH_SPEAKER;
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
  /** 「詰みの流れ」で相手の受けが複数ある局面 */
  flowBranchPoints: Ref<CoachFlowBranchPoint[]>;
  /** 表示中のビューが盤から外して見せる石（「詰みの流れ」の間の実手） */
  hiddenStone: Ref<Position | null>;
  /** 相手の受けを選び直す */
  selectFlowBranch: (key: string, optionId: string) => void;
  /** プレイヤー着手後に評価と CPU 思考を並列開始する */
  runCoachedMove: () => Promise<void>;
  /** 介入 UI の選択（"redo" / "proceed"）を処理する */
  selectCoachChoice: (choiceId: string) => void;
  /** 進行中の指導を打ち切る（中断・リマッチ・勝敗確定時の後始末） */
  cancel: () => void;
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
  const preferencesStore = usePreferencesStore();
  const {
    precompute,
    evaluateMove,
    abortEvaluation,
    cancel: cancelEval,
  } = useCoachEvaluator(onPrecomputed);

  const isActive = ref(false);
  const view = useCoachExplanationView(showCoachMessage);

  // 現在のライフサイクルの状態機械と付随情報。
  let state: CoachFlowState = initialCoachFlowState();
  let activeGeneration = 0;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let currentIntervention: CoachIntervention | null = null;
  let currentMoveIndex = -1;
  let currentPlayed: Position | null = null;
  // 直前に提示した最善手（同じ手を打ち直したら評価スキップ用）。
  let pendingRedo: { moveIndex: number; bestMove: Position } | null = null;
  // この手の後に見つかった相手の詰み（相手の応手がその初手なら知らせる）。
  let currentOpponentWin: CoachOpponentWin | null = null;
  // 相手の応手を置いた後に出す知らせ（後始末で表示する）。
  let pendingNotice: CoachMateNotice | null = null;
  // 前の手番で知らせを出したか（相手の詰みの手順に入っている）。
  // 確かめられたときだけ真にする。待った・リマッチ・締切の超過・評価を省いた手の
  // 後は偽に戻す（その局面が手順の途中かどうかを確かめていない。偽なら通常の
  // 介入に戻るだけで、誤った知らせにはならない）。
  let inMateLine = false;
  // 今の手を打つ前に、手順に入っていたか（知らせの言い方と、介入の抑止に使う）。
  let wasInMateLine = false;
  // 相手の詰みを検出していたのに、相手が別の手を打った局面（その棋譜）。この局面の
  // 先読みで、打たれた手が詰みの初手かを調べ直す。
  let replyCheckKey: string | null = null;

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
        // 検出した詰みの初手ならすぐ知らせ、別の手なら先読みで探し直す。
        ({ notice: pendingNotice, replyCheckKey } = afterOpponentReply(
          currentOpponentWin,
          effect.response.position,
          historyString(),
          cpuGameStore.isGameOver,
        ));
        inMateLine = pendingNotice !== null;
        break;
      case "intervene":
        showIntervention(effect.intervention);
        break;
      case "undo":
        clearDialogue();
        view.clearBoard();
        cpuGameStore.undoMoves(1);
        break;
      case "settle":
        finish();
        break;
      default:
        break;
    }
  }

  function showIntervention(intervention: CoachIntervention): void {
    currentIntervention = intervention;
    const explanation = buildExplanation(intervention, cpuCharacter.value, {
      playerColor: playerColor(),
    });
    view.showExplanation(explanation, [
      { id: "redo", text: "打ち直す" },
      { id: "proceed", text: "このまま進む" },
    ]);
  }

  /** 先読みの結果が届いた。自分の詰みのヒントか、相手の詰みの知らせを出す。 */
  function onPrecomputed(
    positionHistory: string,
    result: CoachPrecomputeResult,
  ): void {
    if (result.ownWin) {
      showWinHint(positionHistory, result);
      return;
    }
    showReplyLineNotice(positionHistory, result);
  }

  /**
   * 相手が検出した手順とは別の手で来たとき、その手から始まる詰みが見つかったら
   * 知らせる（先読みが終わった時点で出るので、相手の着手から少し遅れる）。
   */
  function showReplyLineNotice(
    positionHistory: string,
    result: CoachPrecomputeResult,
  ): void {
    const reply = cpuGameStore.moveHistory[cpuGameStore.moveCount - 1];
    if (
      !result.opponentLine ||
      !reply ||
      isActive.value ||
      pendingRedo ||
      cpuGameStore.isGameOver ||
      !cpuGameStore.isPlayerTurn ||
      positionHistory !== historyString()
    ) {
      return;
    }
    const notice = decideMateNotice(result.opponentLine, reply);
    if (!notice) {
      return;
    }
    inMateLine = true;
    showMateNotice(notice);
  }

  /**
   * 着手前のヒント: 先読みが着手より先に終わり、自分の詰みが見つかったら
   * 「詰みがあるよ」とだけ知らせる（設定でオフにできる）。
   *
   * 打ち直し待ちの間は出さない（提示手を既に示している）。
   */
  function showWinHint(
    positionHistory: string,
    result: CoachPrecomputeResult,
  ): void {
    if (
      !preferencesStore.coachWinHint ||
      !result.ownWin ||
      // 相手の詰みの知らせを出している間は、そのセリフを上書きしない。
      inMateLine ||
      isActive.value ||
      pendingRedo ||
      cpuGameStore.isGameOver ||
      !cpuGameStore.isPlayerTurn ||
      positionHistory !== historyString()
    ) {
      return;
    }
    const hint = buildWinHintMessage(
      toCoachCharacter(cpuCharacter.value),
      result.ownWin.type === "double-mise",
    );
    showCoachMessage({ text: hint.text, emotion: hint.emotion });
  }

  /** 打ち直し待ちの間、提示手のマークとガイドセリフを盤に残す。 */
  function showRedoGuide(bestMove: Position): void {
    view.showGuide(
      buildRedoGuideMarks(bestMove),
      buildRedoGuideMessage(
        toCoachCharacter(cpuCharacter.value),
        formatMove(bestMove),
      ),
    );
  }

  /** 進行中の状態を片付ける（finish と cancel の共通部分）。表示は呼び出し側が決める。 */
  function endLifecycle(): void {
    clearDeadline();
    isActive.value = false;
    currentIntervention = null;
  }

  /**
   * ライフサイクル終了の後始末。CPU 応手適用後・undo 後に呼ぶ。
   *
   * 打ち直しで終わるときは解説を閉じず、打ち直しのガイドに切り替える（提示手の
   * マークとセリフを残し、ビューの切替も使えるままにする。消えたままだと提示手を
   * 覚えていないと打ち直せない）。
   */
  function finish(): void {
    endLifecycle();
    const notice = pendingNotice;
    pendingNotice = null;
    if (pendingRedo) {
      showRedoGuide(pendingRedo.bestMove);
    } else if (notice) {
      showMateNotice(notice);
    } else {
      view.reset();
    }
  }

  /**
   * 相手の詰みの手順に入ったことを知らせる。選択肢は出さない（対局は止めない）。
   * 手順は「相手の攻め」のビューで見られる。次に着手した時点で消える。
   */
  function showMateNotice(notice: CoachMateNotice): void {
    view.reset();
    view.showExplanation(
      buildMateNoticeExplanation(notice, {
        playerColor: playerColor(),
        continued: wasInMateLine,
      }),
      null,
    );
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

    // 打ち直し待ちのガイド（マークとビューの切替）は着手した時点で役目を終える。
    view.reset();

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
      inMateLine = false;
      const approval = buildApprovalMessage(
        toCoachCharacter(cpuCharacter.value),
      );
      showCoachMessage({ text: approval.text, emotion: approval.emotion });
      // 承認セリフを一定時間見せてから CPU が着手する（即上書きを防ぐ）。
      // 待つ間に打ち切られたら（もう一度・戻る）、CPU は打たない。
      const generation = activeGeneration;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, APPROVAL_LINGER_MS);
      });
      if (generation !== activeGeneration) {
        return;
      }
      await plainCpuMove();
      return;
    }
    pendingRedo = null;

    // 珠型/ブック内はスキップ → 通常の CPU 応手。
    if (shouldSkipCoaching(historyString(), moveIndex)) {
      inMateLine = false;
      await plainCpuMove();
      return;
    }

    // ── 評価と CPU 思考を並列開始 ──
    const generation = ++activeGeneration;
    state = initialCoachFlowState();
    currentIntervention = null;
    currentOpponentWin = null;
    pendingNotice = null;
    // この手を打つ前から、相手の詰みの手順に入っていたか。
    wasInMateLine = inMateLine;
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
      ? decideMissedFive(
          boardWithoutMove(playedMove),
          playerColor(),
          playedMove,
        )
      : null;
    if (missedFive) {
      dispatch(generation, onEvalResult(state, missedFive));
      startCpuThinking(generation);
      return;
    }

    // 評価（介入判定は評価完了で即分岐）。
    const evalStartedAt = performance.now();
    // 相手の詰みの手順に入っている間は、受けの検査を省く（結果を使わないのに、
    // 受けが無い局面では予算を使い切り、相手の応手を待たせる）。
    evaluateMove(moveHistory, { skipDefense: wasInMateLine })
      .then((result) => {
        if (generation !== activeGeneration) {
          return;
        }
        currentOpponentWin = result?.opponentWin ?? null;
        const decided =
          result && playedMove ? decideIntervention(result, playedMove) : null;
        // 相手の詰みの手順に入っている間は、「ここに受ければ」の介入を出さない
        // （確かめた手順の途中で、別の受けを勧めることになる。知らせで伝える）。
        const intervention =
          wasInMateLine && decided?.category === "allowedLoss" ? null : decided;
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
      // 後始末（finish）が打ち直しのガイドに切り替える。
      dispatch(generation, onRedo(state));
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
    // 評価も先読みも止める（走っていなければ worker はそのまま）。
    cancelEval();
    // 介入の途中か、盤に指導の表示（打ち直しのガイド、相手の詰みの知らせ）が
    // 残っていれば、そのセリフも消す（表示だけ消えてセリフが残ると、案内している
    // ボタンが無い）。
    if (isActive.value || view.explanationViews.value.length > 0) {
      clearDialogue();
    }
    endLifecycle();
    view.reset();
    pendingRedo = null;
    currentOpponentWin = null;
    pendingNotice = null;
    inMateLine = false;
    wasInMateLine = false;
    replyCheckKey = null;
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
      !shouldSkipPrecompute(cpuGameStore.moveCount)
        ? historyString()
        : null,
    (positionHistory) => {
      if (positionHistory !== null) {
        precompute(positionHistory, {
          checkReply: positionHistory === replyCheckKey,
        });
      }
    },
    { immediate: true },
  );

  return {
    isActive,
    isAwaitingContinue: view.isAwaitingContinue,
    advanceMessage: view.advanceMessage,
    explanationViews: view.explanationViews,
    activeViewId: view.activeViewId,
    selectExplanationView: view.selectExplanationView,
    flowStones: view.flowStones,
    glossaryEntries: view.glossaryEntries,
    flowBranchPoints: view.flowBranchPoints,
    hiddenStone: view.hiddenStone,
    selectFlowBranch: view.selectFlowBranch,
    runCoachedMove,
    selectCoachChoice,
    cancel,
  };
}
