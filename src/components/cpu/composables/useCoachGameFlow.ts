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
 */

import { ref, type Ref } from "vue";

import type { CharacterType, EmotionId } from "@/types/character";
import type {
  CoachChoice,
  CoachExplanation,
  CoachExplanationMessage,
  CoachFlowStone,
  CoachIntervention,
} from "@/types/coach";
import type { BoardState, Position } from "@/types/game";
import type { EvaluatedMove } from "@/types/review";

import {
  describeAttackFlow,
  type AttackStep,
} from "@/logic/cpu/coach/coachAttackFlow";
import { decideIntervention } from "@/logic/cpu/coach/coachDecision";
import {
  buildApprovalMessage,
  buildPraiseMessage,
  buildRedoGuideMessage,
} from "@/logic/cpu/coach/coachDialogues";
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
  onRewind,
  type CoachFlowEffect,
  type CoachFlowResult,
  type CoachFlowState,
} from "@/logic/cpu/coach/coachFlowMachine";
import { glossFor } from "@/logic/cpu/coach/coachGlossary";
import {
  findLosingMove,
  upsertMoveRecord,
  type CoachMoveRecord,
} from "@/logic/cpu/coach/coachLosingChain";
import {
  assessPlayedMove,
  type PlayedAssessment,
} from "@/logic/cpu/coach/coachPlayedAssessment";
import {
  decidePraise,
  praiseShape,
  type CoachPraise,
} from "@/logic/cpu/coach/coachPraise";
import { shouldSkipCoaching } from "@/logic/cpu/coach/coachSkip";
import { findMissedImmediateWin } from "@/logic/cpu/core/immediateWin";
import { PATTERN_SCORES } from "@/logic/cpu/evaluation/patternScores";
import { formatMove } from "@/logic/gameRecordParser";
import { allCandidatesLose } from "@/logic/reviewLogic";
import { useBoardStore } from "@/stores/boardStore";
import { useCpuGameStore } from "@/stores/cpuGameStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import type { CoachMessageOptions } from "./useCpuDialogue";
import type { UseCpuPlayerReturn } from "./useCpuPlayer";

import { useCoachEvaluator } from "./useCoachEvaluator";

/** coach マーク用の dialogueIndex（禁手 -1・CPU 最終手 -2 と衝突させない） */
const COACH_MARK_DIALOGUE_INDEX = -3;

/** デッドライン（CPU 応手準備完了からの猶予、ミリ秒） */
// 実測（2026-07-25 の実プレイ計測）: fullEval は序盤 ~3.1 秒、石数が増えると
// ~5.2 秒まで伸びる。3 秒では隅打ちのような露骨な悪手すらデッドライン負けで
// 取りこぼしたため（指導対局として機能しない）、実測の上振れを吸収できる
// 8 秒に置く。CPU 思考と並列に走るので実際の追加待ちは評価時間との差分のみ。
const DEFAULT_DEADLINE_MS = 8000;

/** 正解打ち直しの承認セリフを見せてから CPU が着手するまでの間（ミリ秒） */
const APPROVAL_LINGER_MS = 1200;

/** 用語グロスの表情 ID（coachDialogues の EMOTION.fubuki.present と揃える）。 */
const GLOSS_EMOTION: EmotionId = 19;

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
    evaluateMove,
    fetchProspectDiff,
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
  /** プレイヤーが自分でビューを選んだか（prospect 到着時に上書きしてよいかの判断） */
  let viewSelectedByUser = false;
  /** 未表示の解説メッセージ（1つずつ見せる） */
  let messageQueue: (CoachExplanationMessage & { glossTerm?: string })[] = [];
  /** 最後のメッセージに添える選択肢 */
  let pendingChoices: { id: string; text: string }[] | null = null;
  /** 指摘が無かった手への称賛（CPU 応手の解放時に見せる） */
  let pendingPraise: CoachPraise | null = null;
  /** 表示中の解説（ビュー切り替えのため保持） */
  let currentExplanation: CoachExplanation | null = null;

  // 現在のライフサイクルの状態機械と付随情報。
  let state: CoachFlowState = initialCoachFlowState();
  let activeGeneration = 0;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let currentIntervention: CoachIntervention | null = null;
  let currentMoveIndex = -1;
  let currentPlayed: Position | null = null;
  // prospect 深掘り（betterMove）用に現ライフサイクルの棋譜・手番を保持。
  let currentMoveHistory = "";
  let currentPlayerFirst = true;
  // 直前に提示した最善手（同じ手を打ち直したら評価スキップ用）。
  let pendingRedo: { moveIndex: number; bestMove: Position } | null = null;
  // 敗着の特定用の評価記録（05 §3）。探索は増やさず、評価済みの情報を残すだけ。
  let moveRecords: readonly CoachMoveRecord[] = [];
  // 直前の解説で「狙える」と名指しした座標（"J11" 形式）。同じ点を打って
  // 指摘対象になったとき、黙って否定せず一言添えるために覚えておく。
  let lastMentionedTargets: ReadonlySet<string> = new Set();
  // 敗勢の提示は1局に1回だけ（毎手言われるとうるさく、敗勢は解消しない）。
  let lostPositionNotified = false;
  // 1局につき用語グロスを出した用語（初出だけ説明するため）。
  let explainedTerms = new Set<string>();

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
        releaseWithPraise(effect.response.position);
        break;
      case "intervene":
        showIntervention(effect.intervention);
        break;
      case "undo":
        clearDialogue();
        boardStore.clearMarks();
        flowStones.value = [];
        cpuGameStore.undoMoves(effect.count);
        break;
      case "settle":
        finish();
        break;
      default:
        break;
    }
  }

  /**
   * 連珠用語の初出に一言グロスを挟む（07 用語グロス）。
   *
   * メッセージ列を表示キューに積む直前に呼び、未説明の用語があればビュー本文の
   * 末尾にグロス文を足す。1局につき各用語は初出の1回だけ（`explainedTerms` に記録）。
   */
  function appendGlossaryMessages(
    messages: CoachExplanationMessage[],
  ): (CoachExplanationMessage & { glossTerm?: string })[] {
    const gloss = glossFor(
      messages.map((m) => m.text),
      explainedTerms,
    );
    if (gloss.length === 0) {
      return messages;
    }
    // 「説明済み」の記録はキュー時ではなく**表示時**に行う
    // （showNextExplanationMessage）。キュー時に記録すると、prospect 深掘りの
    // 到着でキューが差し替わったとき、未表示のグロスが説明済み扱いのまま
    // 消える（2026-08-02 の実プレイで発生）。
    return [
      ...messages,
      ...gloss.map((g) => ({
        text: g.text,
        emotion: GLOSS_EMOTION,
        glossTerm: g.term,
      })),
    ];
  }

  /**
   * 介入セリフを吹き出しへ流す。マークは呼び出し側で管理する。
   *
   * 吹き出しは実質 2〜3 行しか入らないため、解説を1つに連結すると溢れて
   * スクロールしないと読めない。1メッセージずつ見せ、最後のメッセージに
   * 選択肢を添える（送りは `advanceMessage`）。
   */
  function showExplanationMessage(
    explanation: CoachExplanation,
    intervention: CoachIntervention,
  ): void {
    // 敗勢は「今の手を打ち直す」ではなく「敗着まで戻る」を選ばせる（05 §4）。
    // 敗着が特定できない敗勢は戻り先が無いので「このまま続ける」のみ。
    if (intervention.category === "lostPosition") {
      pendingChoices =
        intervention.losingMoveIndex === undefined
          ? [{ id: "continue", text: "このまま続ける" }]
          : [
              { id: "rewind", text: "その手まで戻る" },
              { id: "continue", text: "このまま続ける" },
            ];
    } else {
      pendingChoices = [
        { id: "redo", text: "打ち直す" },
        { id: "proceed", text: "このまま進む" },
      ];
    }
    currentExplanation = explanation;
    viewSelectedByUser = false;
    explanationViews.value = explanation.views.map((v) => ({
      id: v.id,
      label: v.label,
    }));
    activeViewId.value = explanation.views[0]?.id ?? "";
    // 導入（共通）→ 選択中ビューの本文、の順に見せる。
    messageQueue = appendGlossaryMessages([
      explanation.lead,
      ...(explanation.views[0]?.messages ?? []),
    ]);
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
    viewSelectedByUser = true;
    applyViewMarks(view);
    messageQueue = appendGlossaryMessages([...view.messages]);
    showNextExplanationMessage();
  }

  /** キューの先頭を表示する。最後の1つには選択肢を添える。 */
  function showNextExplanationMessage(): void {
    const next = messageQueue.shift();
    if (!next) {
      return;
    }
    // グロスは実際に表示された時点で「説明済み」にする（キュー差し替えで
    // 未表示のまま消えても、次の機会にまた出せる）。
    if (next.glossTerm) {
      explainedTerms.add(next.glossTerm);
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

  /**
   * 最善手からの攻めの流れ（予想手順をなぞって得た形の並び）。
   *
   * prospect は1手先の点しか見ないので、数手先の筋はこちらで語る。追加の探索は
   * せず、既に手元にある PV を盤になぞるだけ（06）。
   */
  function attackFlowOf(intervention: CoachIntervention): AttackStep[] {
    const pv = intervention.principalVariation;
    if (!pv?.length || !currentPlayed) {
      return [];
    }
    return describeAttackFlow(
      boardWithoutMove(currentPlayed),
      pv,
      playerColor(),
    );
  }

  /**
   * 実手の対比評価（betterMove の「自分の手の何が足りなかったか」）。
   *
   * 追加の探索はせず、既存の同期判定（shapeOf / 相手脅威検出）を実手に
   * 適用するだけ（07）。betterMove 以外では言えることが無いので呼ばない。
   */
  function playedAssessmentOf(
    intervention: CoachIntervention,
  ): PlayedAssessment {
    if (intervention.category !== "betterMove" || !currentPlayed) {
      return null;
    }
    return assessPlayedMove(
      boardWithoutMove(currentPlayed),
      currentPlayed,
      playerColor(),
    );
  }

  function showIntervention(intervention: CoachIntervention): void {
    currentIntervention = intervention;
    const generation = activeGeneration;
    const attackFlow = attackFlowOf(intervention);
    const playedAssessment = playedAssessmentOf(intervention);
    // 実手が直前の解説で名指しした点なら導入で一言添える。
    const playedWasSuggested = currentPlayed
      ? lastMentionedTargets.has(formatMove(currentPlayed))
      : false;

    // まず PV ベースの解説を即表示（prospect 取得で介入表示をブロックしない）。
    const explanation = buildExplanation(intervention, cpuCharacter.value, {
      attackFlow,
      playedWasSuggested,
      playerColor: playerColor(),
      playedAssessment,
    });
    lastMentionedTargets = new Set(explanation.mentionedTargets ?? []);
    showExplanationMessage(explanation, intervention);

    // betterMove は prospect 内訳を非同期取得し、有意な差分があればセリフを差し替える。
    // マークは変えず、世代・フェーズが一致するときのみ更新（stale 破棄）。
    if (intervention.category === "betterMove") {
      fetchProspectDiff(
        currentMoveHistory,
        currentPlayerFirst,
        intervention.bestMove,
      )
        .then((prospectDiff) => {
          if (
            !prospectDiff ||
            generation !== activeGeneration ||
            state.phase !== "intervening" ||
            currentIntervention !== intervention
          ) {
            return;
          }
          const deep = buildExplanation(intervention, cpuCharacter.value, {
            prospectDiff,
            attackFlow,
            playedWasSuggested,
            playerColor: playerColor(),
            playedAssessment,
          });
          // prospect で狙い点が増えることがある（次手の一言判定用に合算）。
          lastMentionedTargets = new Set([
            ...lastMentionedTargets,
            ...(deep.mentionedTargets ?? []),
          ]);
          // 既に読み進めた分は出し直さない。表示中のビューの本文だけ深掘り版に
          // 差し替える（lead と切り替えボタンは prospect の有無で変わらない）。
          currentExplanation = deep;
          explanationViews.value = deep.views.map((v) => ({
            id: v.id,
            label: v.label,
          }));
          // prospect が届くとビューが増える（「この手の狙い」が生える）。まだ
          // 自分で切り替えていないなら既定ビューへ寄せる。選択済みなら尊重する。
          const view = viewSelectedByUser
            ? (deep.views.find((v) => v.id === activeViewId.value) ??
              deep.views[0])
            : deep.views[0];
          if (!view) {
            return;
          }
          activeViewId.value = view.id;
          applyViewMarks(view);
          if (isAwaitingContinue.value) {
            // まだ導入を読んでいる → 続きを深掘り版に差し替える。
            messageQueue = appendGlossaryMessages([...view.messages]);
            return;
          }
          messageQueue = appendGlossaryMessages(view.messages.slice(-1));
          showNextExplanationMessage();
        })
        .catch(() => {
          // 取得失敗は現状の PV 解説のまま（指導が対局を壊さないこと優先）。
        });
    }
  }

  /**
   * 敗着の特定用に評価結果を残す（05 §3）。打ち直しで同じ手番を打ち直したら
   * 上書きする（moveIndex が鍵）。
   */
  function recordEvaluation(moveIndex: number, evaluated: EvaluatedMove): void {
    moveRecords = upsertMoveRecord(moveRecords, {
      moveIndex,
      allCandidatesLose: allCandidatesLose(evaluated),
      bestMove: evaluated.bestMove,
      playedMove: evaluated.position,
      scoreDiff: evaluated.scoreDiff,
      // 直前の解説で挙げた狙い点なら、後で敗着になったとき言い方を変える。
      wasSuggested: lastMentionedTargets.has(formatMove(evaluated.position)),
    });
  }

  /**
   * 着手前から敗勢が確定している局面の提示（05）。
   *
   * 他の介入が成立しないときだけ呼ぶ（もう何をしても負けなので詰み逃しも
   * 点差の指摘も成立しない）。敗着が特定できないときは何も言わない。
   */
  function buildLostPosition(
    evaluated: EvaluatedMove,
  ): CoachIntervention | null {
    if (lostPositionNotified || !allCandidatesLose(evaluated)) {
      return null;
    }
    const losing = findLosingMove(moveRecords, currentMoveIndex);
    if (!losing) {
      // 分かれ目を示せない（全手番で最善どおり等）。それでも黙って負けさせず、
      // 敗勢だけは伝える（巻き戻し先が無いので選択肢は「このまま続ける」のみ）。
      return {
        category: "lostPosition",
        bestMove: evaluated.bestMove,
        playedMove: evaluated.position,
        scoreDiff: evaluated.scoreDiff,
      };
    }
    return {
      category: "lostPosition",
      bestMove: losing.bestMove,
      playedMove: losing.playedMove,
      losingMoveIndex: losing.moveIndex,
      losingMoveNearBest: losing.nearBest,
      losingMoveWasSuggested: losing.wasSuggested,
      scoreDiff: evaluated.scoreDiff,
    };
  }

  /**
   * CPU 応手を盤へ適用する。好手なら先に称賛セリフを見せる。
   *
   * 称賛は指摘と違い選択肢を出さないので、CPU の応手セリフに即上書きされない
   * よう少しだけ間を置く（打ち直しの承認と同じ扱い）。
   */
  function releaseWithPraise(position: Position): void {
    const praise = pendingPraise;
    pendingPraise = null;
    if (!praise) {
      applyCpuMove(position);
      return;
    }
    const generation = activeGeneration;
    const message = buildPraiseMessage(
      toCoachCharacter(cpuCharacter.value),
      praise,
    );
    showCoachMessage({ text: message.text, emotion: message.emotion });
    setTimeout(() => {
      // 打ち直し・中断で世代が進んでいたらこの応手はもう古い。
      if (generation !== activeGeneration) {
        return;
      }
      applyCpuMove(position);
    }, APPROVAL_LINGER_MS);
  }

  /** 打ち直し待ちの間、提示手のマークとガイドセリフを盤に残す。 */
  function showRedoGuide(bestMove: Position): void {
    flowStones.value = [];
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
    isActive.value = false;
    isAwaitingContinue.value = false;
    messageQueue = [];
    pendingChoices = null;
    pendingPraise = null;
    currentIntervention = null;
    currentExplanation = null;
    explanationViews.value = [];
    activeViewId.value = "";
    viewSelectedByUser = false;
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
      // 評価をスキップする分、敗着特定用の記録もここで上書きする。古い記録
      // （打ち直し前の実手）が残ると、あとで lostPosition になったときに
      // 「すでに打ち直した手」を敗着として指摘してしまう（2026-08-02 実プレイ）。
      moveRecords = upsertMoveRecord(moveRecords, {
        moveIndex,
        allCandidatesLose: false,
        bestMove: playedMove,
        playedMove,
        scoreDiff: 0,
      });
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
    const { playerFirst } = cpuGameStore;
    // prospect 深掘り（betterMove の介入表示後に非同期取得）用に保持。
    currentMoveHistory = moveHistory;
    currentPlayerFirst = playerFirst;

    // ── 探索前の即時チェック: 五の見逃し ──
    // fullEval は詰み検出サブパスのテールが長く、実測で 10〜18 秒かかる局面が
    // ある。デッドラインを超えると介入は破棄されるため、一番わかりやすい
    // 「そこに打てば五だった」がそのまま流れていた（2026-07-25 の実プレイ）。
    // 盤1枚の全走査で分かる判定なので、探索を待たずにここで済ませる。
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
          scoreDiff: PATTERN_SCORES.FIVE,
        }),
      );
      startCpuThinking(generation);
      return;
    }

    // 評価（介入判定は評価完了で即分岐）。
    const evalStartedAt = performance.now();
    evaluateMove(moveHistory, playerFirst)
      .then((evaluated) => {
        if (evaluated) {
          recordEvaluation(moveIndex, evaluated);
        }
        const intervention = evaluated
          ? (decideIntervention(evaluated) ?? buildLostPosition(evaluated))
          : null;
        // 指摘が無いときは、好手なら褒める（CPU 応手の解放前に見せる）。
        pendingPraise =
          !intervention && evaluated ? decidePraise(evaluated) : null;
        // 何が良かったのか伝えるため、打った手が作った形を名指しする
        // （初学者の正の強化。2026-08-02 ボス指摘）。forcedWin でも、四三・
        // 達四そのものを打った瞬間は形で結果を褒めたいので kind を問わず付ける。
        if (pendingPraise && playedMove) {
          const shape = praiseShape(
            boardWithoutMove(playedMove),
            playedMove,
            playerColor(),
          );
          if (shape) {
            pendingPraise = { ...pendingPraise, shape };
          }
        }
        if (import.meta.env.DEV) {
          console.warn(
            `[coach] eval done in ${Math.round(performance.now() - evalStartedAt)}ms`,
            {
              quality: evaluated?.quality,
              scoreDiff: evaluated?.scoreDiff,
              category: intervention?.category,
              praise: pendingPraise?.kind,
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
      if (import.meta.env.DEV && state.phase === "evaluating") {
        console.warn(
          "[coach] deadline exceeded, releasing without intervention",
        );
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
    } else if (choiceId === "rewind") {
      // 敗着の手番までまとめて戻す。戻り先はその手番を「まだ打っていない」状態。
      const { losingMoveIndex, bestMove } = currentIntervention;
      if (losingMoveIndex === undefined) {
        return;
      }
      // 巻き戻しは敗勢を解消するので「1局1回」フラグは立てない。あとで別の
      // 敗勢に落ちたらそれは新しい出来事として改めて伝える（フラグを立てると
      // 巻き戻し後の敗勢で何も言えず、無言のまま負ける。2026-08-02 実プレイ）。
      recordEvent("rewind");
      const count = cpuGameStore.moveHistory.length - losingMoveIndex;
      // 巻き戻した手番の記録は無効になる（打ち直しで別の手を打つため）。
      moveRecords = moveRecords.filter((r) => r.moveIndex < losingMoveIndex);
      pendingRedo = { moveIndex: losingMoveIndex, bestMove };
      dispatch(generation, onRewind(state, count));
      showRedoGuide(bestMove);
    } else if (choiceId === "continue") {
      lostPositionNotified = true;
      recordEvent("continue");
      dispatch(generation, onProceed(state));
      if (state.phase === "awaitingRelease") {
        showThinking();
      }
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
    if (isActive.value) {
      cancelEval();
      boardStore.clearMarks();
      flowStones.value = [];
      clearDialogue();
    }
    isActive.value = false;
    isAwaitingContinue.value = false;
    messageQueue = [];
    pendingChoices = null;
    currentIntervention = null;
    pendingRedo = null;
    // 対局の区切り（中断・リマッチ・勝敗確定）なので敗着の記録も捨てる。
    moveRecords = [];
    lostPositionNotified = false;
    lastMentionedTargets = new Set();
    explainedTerms = new Set();
    state = initialCoachFlowState();
    state.phase = "settled";
  }

  return {
    isActive,
    isAwaitingContinue,
    advanceMessage,
    explanationViews,
    activeViewId,
    selectExplanationView,
    flowStones,
    runCoachedMove,
    selectCoachChoice,
    cancel,
  };
}
