/**
 * 指導対局モードの対局フロー状態機械（純関数）
 *
 * docs/coach-mode/02-phase2-game-flow.md §2.2。
 *
 * プレイヤー着手1回分のライフサイクルを扱う。着手直後に評価と CPU 思考を並列に
 * 開始し、どちらが先に終わっても状態機械で合流させる。副作用（CPU 応手の適用・
 * 介入 UI 表示・undo・後始末）は `CoachFlowEffect` として返し、実行は composable が担う。
 *
 * 状態遷移:
 * ```
 * evaluating ─EVAL(null,cpu未)→ awaitingRelease ─CPU→ settled(release)
 * evaluating ─EVAL(null,cpu済)→ settled(release)
 * evaluating ─EVAL(介入)──────→ intervening ─proceed(cpu済)→ settled(release)
 *                                            ─proceed(cpu未)→ awaitingRelease ─CPU→ settled(release)
 *                                            ─redo/rewind───→ settled(undo)
 * *          ─abort─────────────→ settled(破棄)
 * ```
 */

import type { CoachIntervention } from "@/types/coach";
import type { CpuResponse } from "@/types/cpu";

/** 対局フローのフェーズ */
export type CoachFlowPhase =
  | "evaluating" // 評価中（介入するか未確定）
  | "intervening" // 介入 UI 表示中（プレイヤーの選択待ち）
  | "awaitingRelease" // 介入なし確定・CPU 応手の到着待ち
  | "settled"; // 完了（このライフサイクルは終了）

export interface CoachFlowState {
  phase: CoachFlowPhase;
  /** 評価が確定したか（介入判定 or デッドライン/エラー） */
  evalDone: boolean;
  /** 介入内容（なければ null） */
  intervention: CoachIntervention | null;
  /** CPU 応手が届いたか */
  cpuReady: boolean;
  /** 保留中の CPU 応手 */
  heldResponse: CpuResponse | null;
}

/** 状態機械が要求する副作用 */
export type CoachFlowEffect =
  | { type: "release"; response: CpuResponse } // 保留 CPU 応手を盤へ適用
  | { type: "intervene"; intervention: CoachIntervention } // 介入 UI 表示
  | { type: "undo"; count: number } // 手を取り消す（打ち直し=1 / 敗着まで巻き戻し=n）
  | { type: "settle" }; // 後始末（マーク消去など）

export type CoachFlowResult = readonly [
  CoachFlowState,
  readonly CoachFlowEffect[],
];

/** ライフサイクル開始時の初期状態。 */
export function initialCoachFlowState(): CoachFlowState {
  return {
    phase: "evaluating",
    evalDone: false,
    intervention: null,
    cpuReady: false,
    heldResponse: null,
  };
}

/** 完了して CPU 応手を解放する共通遷移。 */
function settleWithRelease(
  state: CoachFlowState,
  response: CpuResponse,
): CoachFlowResult {
  return [
    { ...state, phase: "settled" },
    [{ type: "release", response }, { type: "settle" }],
  ];
}

/**
 * 評価が確定した（介入内容 or null）。
 *
 * null はデッドライン超過・評価エラー・置換（stale）を含む。
 */
export function onEvalResult(
  state: CoachFlowState,
  intervention: CoachIntervention | null,
): CoachFlowResult {
  if (state.phase === "settled") {
    return [state, []];
  }
  const next = { ...state, evalDone: true, intervention };
  if (intervention) {
    return [
      { ...next, phase: "intervening" },
      [{ type: "intervene", intervention }],
    ];
  }
  // 介入なし: CPU 応手が届いていれば即解放、まだなら到着待ち。
  if (next.cpuReady && next.heldResponse) {
    return settleWithRelease(next, next.heldResponse);
  }
  return [{ ...next, phase: "awaitingRelease" }, []];
}

/**
 * CPU 応手が届いた。
 *
 * 到着待ち（介入なし確定 or 進む選択済み）なら即解放。評価中・介入中は保留する。
 */
export function onCpuResult(
  state: CoachFlowState,
  response: CpuResponse,
): CoachFlowResult {
  if (state.phase === "settled") {
    return [state, []];
  }
  const next = { ...state, cpuReady: true, heldResponse: response };
  if (next.phase === "awaitingRelease") {
    return settleWithRelease(next, response);
  }
  return [next, []];
}

/**
 * デッドライン超過。評価未確定なら介入なしとして続行する。
 */
export function onDeadline(state: CoachFlowState): CoachFlowResult {
  if (state.evalDone || state.phase === "settled") {
    return [state, []];
  }
  return onEvalResult(state, null);
}

/**
 * 「このまま進む」。保留 CPU 応手を解放する（未着なら到着待ち）。
 */
export function onProceed(state: CoachFlowState): CoachFlowResult {
  if (state.phase !== "intervening") {
    return [state, []];
  }
  if (state.cpuReady && state.heldResponse) {
    return settleWithRelease(state, state.heldResponse);
  }
  return [{ ...state, phase: "awaitingRelease" }, []];
}

/**
 * 「打ち直す」。保留 CPU 応手を破棄し、プレイヤーの手を取り消す。
 */
export function onRedo(state: CoachFlowState): CoachFlowResult {
  return onUndoChoice(state, 1);
}

/**
 * 「その手まで戻る」（敗勢の提示。05 §4）。保留 CPU 応手を破棄し、敗着の手番まで
 * まとめて取り消す。`count` は現在の手数と敗着の手番の差。
 */
export function onRewind(
  state: CoachFlowState,
  count: number,
): CoachFlowResult {
  return onUndoChoice(state, count);
}

function onUndoChoice(state: CoachFlowState, count: number): CoachFlowResult {
  if (state.phase !== "intervening") {
    return [state, []];
  }
  return [
    { ...state, phase: "settled", heldResponse: null, cpuReady: false },
    [{ type: "undo", count }, { type: "settle" }],
  ];
}

/**
 * 中断・リマッチ・勝敗確定などによる打ち切り。保留を破棄し後始末のみ行う。
 */
export function onAbort(state: CoachFlowState): CoachFlowResult {
  if (state.phase === "settled") {
    return [state, []];
  }
  return [
    { ...state, phase: "settled", heldResponse: null },
    [{ type: "settle" }],
  ];
}
