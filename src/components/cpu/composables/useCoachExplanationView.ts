/**
 * 指導対局の解説の表示（セリフの送り・ビュー切替・盤面マーク・仮石・用語パネル）
 *
 * docs/coach-mode/07-explanation-views.md、08-forced-win-only.md §4。
 *
 * 対局の進行（評価、CPU 応手の保留、打ち直し）は `useCoachGameFlow` が持つ。ここは
 * 「組み立て済みの解説（`CoachExplanation`）をどう見せるか」だけを担う。
 */

import { ref, type Ref } from "vue";

import type {
  CoachExplanation,
  CoachExplanationMessage,
  CoachExplanationView,
  CoachFlowStone,
  CoachMark,
} from "@/types/coach";
import type { Position } from "@/types/game";

import { buildAlternatingStones } from "@/logic/cpu/coach/coachExplanation";
import {
  resolveFlowLine,
  type CoachFlowBranchPoint,
} from "@/logic/cpu/coach/coachFlowBranches";
import { termsIn } from "@/logic/cpu/coach/coachGlossary";
import { useBoardStore } from "@/stores/boardStore";

import type { CoachMessageOptions } from "./useCpuDialogue";

/** coach マーク用の dialogueIndex（禁手 -1・CPU 最終手 -2 と衝突させない） */
const COACH_MARK_DIALOGUE_INDEX = -3;

export interface CoachChoiceOption {
  id: string;
  text: string;
}

export interface UseCoachExplanationViewReturn {
  /** 解説の続きが残っているか（吹き出しに送りインジケータを出す） */
  isAwaitingContinue: Ref<boolean>;
  /** 解説の切り替えボタン（右パネル。2つ以上のときだけ出す） */
  explanationViews: Ref<{ id: string; label: string }[]>;
  /** 選択中のビュー id */
  activeViewId: Ref<string>;
  /** 選択中のビューの仮石（詰みの手順。振り返りツールと同じ石+番号表示） */
  flowStones: Ref<CoachFlowStone[]>;
  /** 表示中の解説に登場する連珠用語（右パネルの用語パネル） */
  glossaryEntries: Ref<{ term: string; text: string }[]>;
  /** 「詰みの流れ」で相手の受けが複数ある局面（右パネルで受けを選ぶ） */
  flowBranchPoints: Ref<CoachFlowBranchPoint[]>;
  /** 表示中のビューが盤から外して見せる石（「詰みの流れ」の間の実手） */
  hiddenStone: Ref<Position | null>;
  /** 相手の受けを選び直す（盤の手順を差し替える） */
  selectFlowBranch: (key: string, optionId: string) => void;
  /**
   * 解説を出す。導入 → 既定ビューの本文の順に 1 つずつ見せ、最後に選択肢を添える。
   * `choices` が null なら選択肢を出さない（対局を止めない知らせ）。
   */
  showExplanation: (
    explanation: CoachExplanation,
    choices: CoachChoiceOption[] | null,
  ) => void;
  /** ビューを切り替える（セリフと盤面マークを同時に差し替える） */
  selectExplanationView: (viewId: string) => void;
  /** 続きのセリフへ送る */
  advanceMessage: () => void;
  /**
   * 打ち直しのガイドに切り替える。選択肢を外し、ガイドのマークとセリフを出す。
   * ビューの切替ボタンは残す（打ち直す前に「詰みの流れ」を見直せるように）。
   */
  showGuide: (marks: CoachMark[], message: CoachExplanationMessage) => void;
  /** 盤上の表示（マーク・仮石）と用語パネルを消す */
  clearBoard: () => void;
  /** 表示の状態をすべて初期化する */
  reset: () => void;
}

export function useCoachExplanationView(
  showCoachMessage: (options: CoachMessageOptions) => void,
): UseCoachExplanationViewReturn {
  const boardStore = useBoardStore();

  const isAwaitingContinue = ref(false);
  const explanationViews = ref<{ id: string; label: string }[]>([]);
  const activeViewId = ref("");
  const flowStones = ref<CoachFlowStone[]>([]);
  const glossaryEntries = ref<{ term: string; text: string }[]>([]);
  const flowBranchPoints = ref<CoachFlowBranchPoint[]>([]);
  const hiddenStone = ref<Position | null>(null);

  /** 未表示の解説メッセージ（1つずつ見せる） */
  let messageQueue: CoachExplanationMessage[] = [];
  /** 最後のメッセージに添える選択肢 */
  let pendingChoices: CoachChoiceOption[] | null = null;
  /** 表示中の解説（ビュー切り替えのため保持） */
  let currentExplanation: CoachExplanation | null = null;
  /**
   * 打ち直しのガイド中に盤へ出すマーク（ガイド中でなければ null）。
   *
   * 打ち直すと実手の石は盤から消えるので、ビューが持つ実手の×は出さず、
   * 提示手のガイドだけを出す。
   */
  let guideMarks: CoachMark[] | null = null;
  /** 「詰みの流れ」で選んだ相手の受け（解説ごと。ビューを切り替えても残す） */
  let flowSelection: Record<string, string> = {};

  function clearBoard(): void {
    boardStore.clearMarks();
    flowStones.value = [];
    flowBranchPoints.value = [];
    hiddenStone.value = null;
    glossaryEntries.value = [];
  }

  function reset(): void {
    clearBoard();
    isAwaitingContinue.value = false;
    messageQueue = [];
    pendingChoices = null;
    currentExplanation = null;
    guideMarks = null;
    flowSelection = {};
    explanationViews.value = [];
    activeViewId.value = "";
  }

  /**
   * 用語パネルを更新する。導入と表示中のビューの全メッセージから用語を求め直す。
   * パネルは受動表示なので「初出だけ」のような制限は無い。
   */
  function updateGlossary(
    lead: CoachExplanationMessage,
    viewMessages: CoachExplanationMessage[],
  ): void {
    glossaryEntries.value = termsIn([lead, ...viewMessages].map((m) => m.text));
  }

  /** ビューの盤面マークと仮石を差し替える。 */
  function applyView(view: CoachExplanationView | undefined): void {
    boardStore.clearMarks();
    // 打ち直し待ちの間は、実手の石は既に盤に無い。
    hiddenStone.value = guideMarks ? null : (view?.hiddenStone ?? null);
    if (view?.flowTree) {
      const line = resolveFlowLine(view.flowTree.tree, flowSelection);
      flowStones.value = buildAlternatingStones(
        line.moves,
        view.flowTree.firstColor,
      );
      flowBranchPoints.value = line.branchPoints;
    } else {
      flowStones.value = view?.stones ?? [];
      flowBranchPoints.value = [];
    }
    if (guideMarks) {
      // 仮石の番号「1」が提示手に乗るので、仮石があるときはガイドのマークを重ねない。
      if (flowStones.value.length === 0) {
        boardStore.addMarks(guideMarks, COACH_MARK_DIALOGUE_INDEX);
      }
      return;
    }
    if (view) {
      boardStore.addMarks(view.marks, COACH_MARK_DIALOGUE_INDEX);
    }
  }

  /** キューの先頭を表示する。最後の1つには選択肢を添える。 */
  function showNextMessage(): void {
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

  /**
   * 吹き出しは実質 2〜3 行しか入らないため、解説を1つに連結すると溢れる。
   * 1メッセージずつ見せ、最後のメッセージに選択肢を添える。
   */
  function showExplanation(
    explanation: CoachExplanation,
    choices: CoachChoiceOption[] | null,
  ): void {
    const [defaultView] = explanation.views;
    pendingChoices = choices;
    currentExplanation = explanation;
    flowSelection = {};
    explanationViews.value = explanation.views.map((v) => ({
      id: v.id,
      label: v.label,
    }));
    activeViewId.value = defaultView?.id ?? "";
    messageQueue = [explanation.lead, ...(defaultView?.messages ?? [])];
    updateGlossary(explanation.lead, defaultView?.messages ?? []);
    applyView(defaultView);
    showNextMessage();
  }

  /** 導入は再掲せず、選んだビューの本文だけ出す。 */
  function selectExplanationView(viewId: string): void {
    if (!currentExplanation || activeViewId.value === viewId) {
      return;
    }
    const view = currentExplanation.views.find((v) => v.id === viewId);
    if (!view) {
      return;
    }
    activeViewId.value = viewId;
    applyView(view);
    messageQueue = [...view.messages];
    updateGlossary(currentExplanation.lead, view.messages);
    showNextMessage();
  }

  function selectFlowBranch(key: string, optionId: string): void {
    const view = currentExplanation?.views.find(
      (v) => v.id === activeViewId.value,
    );
    if (!view?.flowTree) {
      return;
    }
    flowSelection = { ...flowSelection, [key]: optionId };
    applyView(view);
  }

  function advanceMessage(): void {
    if (isAwaitingContinue.value) {
      showNextMessage();
    }
  }

  function showGuide(
    marks: CoachMark[],
    message: CoachExplanationMessage,
  ): void {
    guideMarks = marks;
    pendingChoices = null;
    messageQueue = [];
    isAwaitingContinue.value = false;
    // どのビューも選ばれていない状態にする（どのボタンも押せる）。
    activeViewId.value = "";
    glossaryEntries.value = [];
    applyView(undefined);
    showCoachMessage({ text: message.text, emotion: message.emotion });
  }

  return {
    isAwaitingContinue,
    explanationViews,
    activeViewId,
    flowStones,
    glossaryEntries,
    flowBranchPoints,
    hiddenStone,
    selectFlowBranch,
    showExplanation,
    selectExplanationView,
    advanceMessage,
    showGuide,
    clearBoard,
    reset,
  };
}
