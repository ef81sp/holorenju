/**
 * 指導対局モード（coach）の型定義
 *
 * 設計: docs/coach-mode/00-overview.md, docs/coach-mode/08-forced-win-only.md
 */

import type { EmotionId } from "./character";
import type { Position } from "./game";
import type { ForcedLossType, ForcedWinNode, ForcedWinType } from "./review";

/**
 * 介入カテゴリ（docs/coach-mode/08 §2）。詰みの見逃しだけ。優先度は missedFive
 * （探索前の即時判定）→ missedWin / missedDoubleMise（自分の詰みの見逃し）→
 * allowedLoss（相手の詰みを許した）。自分の詰みがあるとき評価は相手の詰みを
 * 調べないので、後ろの 2 つが同時に成立することは無い。
 */
export type CoachInterventionCategory =
  | "missedFive"
  | "missedWin"
  | "missedDoubleMise"
  | "allowedLoss";

/**
 * 1着手に対する介入判定結果。
 *
 * `coachDecision.decideIntervention` が評価の結果（`CoachEvalResult`）から生成する。
 * 解説用の根拠データ（詰み木・相手の詰み手順）は探索結果からのみ埋める。
 */
export interface CoachIntervention {
  /** 介入カテゴリ */
  category: CoachInterventionCategory;
  /** 提示手（詰みの初手、または検査を通った受け） */
  bestMove: Position;
  /** 実際に打たれた手 */
  playedMove: Position;
  /** 見逃した詰みの種類（missedWin 用） */
  forcedWinType?: ForcedWinType;
  /** 見逃した詰みの詰み木（「詰みの流れ」表示の出どころ） */
  forcedWinTree?: ForcedWinNode;
  /** 両ミセのターゲット位置（missedDoubleMise 用、四三を作る位置） */
  doubleMiseTargets?: Position[];
  /** 実手が相手に許した詰みの種類（allowedLoss 用） */
  opponentThreat?: ForcedLossType;
  /** 実手が許した相手の詰み手順（allowedLoss 用。[攻め, 受け, …] の交互列） */
  opponentThreatSequence?: Position[];
  /**
   * 実手が許した相手の詰みの詰み木（allowedLoss 用。追い詰めのときだけ）。
   * 攻めが相手、受けが自分。「相手の攻め」で自分の受けを選ぶ出どころ。
   */
  opponentThreatTree?: ForcedWinNode;
  /** 相手が次の 1 手で五を作れるか（allowedLoss 用。四が止まっていない） */
  opponentImmediateFive?: boolean;
  /** 相手が次の 1 手で達四を作れるか（allowedLoss 用。活三が止まっていない） */
  opponentOpenFour?: boolean;
  /** 見逃した詰みが、活三を伸ばす達四 1 手か（missedWin 用） */
  ownOpenFour?: boolean;
  /**
   * 実手の四を止めた石が相手の四・活三になる（ノリ手）ことで詰みが生じたか（allowedLoss 用）。
   * このとき `opponentThreatSequence` は [止める手, 自分の受け, 相手の攻め, …]
   * （形が forbidden のときは、止める手だけ）。
   */
  opponentNori?: CoachNori;
}

/**
 * ノリ手（自分の四を止めた相手の石が、相手の四や三になる）の中身。
 */
export interface CoachNori {
  /** 相手が自分の四を止める点（この石が相手の四・活三になる） */
  block: Position;
  /** それを自分が受ける点（活三・四四の狙いのときは、受けの候補の 1 つ） */
  reply: Position;
  /**
   * 止めた石の形。
   * - four: 四。受ける点は 1 つで、受けた後に詰みが続く
   * - open-four: 止められない四（達四・四四）
   * - forbidden: 四。受ける点が自分（黒）の禁手で止められない（`reply` はその点。
   *   手順は止める手だけ）
   * - three: 活三（次に達四）。どこで止めても詰みが続く
   * - double-four: 次に四四を打たれる形。どう受けても詰みが続く
   */
  shape: "four" | "open-four" | "forbidden" | "three" | "double-four";
}

/**
 * プレイヤーが介入に対して下した選択（02 §2.5）。
 */
export type CoachChoice = "redo" | "proceed";

/**
 * 指導イベント（1介入 = 1イベント）。
 *
 * 打ち直すと `moveHistory` から実手が消えるため、ここに実手を残さないと
 * 対局後に「何を間違えたか」が失われる（02 §2.5）。対局記録へ保存し、
 * 表示は Phase 4。
 */
export interface CoachEvent {
  /** 介入対象の手のインデックス（0始まり） */
  moveIndex: number;
  /** 介入カテゴリ */
  category: CoachInterventionCategory;
  /** 提示した最善手 */
  bestMove: Position;
  /** プレイヤーが実際に打った手（打ち直しで盤面からは消える手を含む） */
  playedMove: Position;
  /** プレイヤーの選択（打ち直した / このまま進んだ） */
  choice: CoachChoice;
}

/**
 * 解説の1発話（DialogMessage 互換の最小情報。docs/coach-mode/03 §2.1）。
 */
export interface CoachExplanationMessage {
  /** 本文（parseText でリッチテキスト化される） */
  text: string;
  /** 表情 ID */
  emotion: EmotionId;
}

/**
 * 解説が指示する盤面マーク（boardStore.addMarks 互換）。
 */
export interface CoachMark {
  positions: Position[];
  markType: "circle" | "cross" | "arrow";
  label?: string;
}

/**
 * ビューの仮石（振り返りツールの手順プレビューと同じ表示）。
 *
 * 白黒の実石 + 通し番号ラベルで盤に出す（攻め＝奇数、受け＝偶数）。
 */
export interface CoachFlowStone {
  position: Position;
  color: "black" | "white";
  /** 石上の通し番号（"1" 始まり） */
  label: string;
}

/**
 * 解説の1ビュー（docs/coach-mode/08 §4）。
 *
 * 「要点」「詰みの流れ」「相手の攻め」など、話の切り口ごとにセリフと盤面マークを
 * 束ねたもの。右パネルのボタンで切り替える。
 */
export interface CoachExplanationView {
  /** 識別子（切り替えの選択状態に使う） */
  id: string;
  /** 右パネルのボタン文言 */
  label: string;
  /** このビューのセリフ */
  messages: CoachExplanationMessage[];
  /** このビューの盤面マーク */
  marks: CoachMark[];
  /** このビューの仮石（詰みの手順。振り返りツールと同じ石+番号表示） */
  stones?: CoachFlowStone[];
  /**
   * 詰み木（「詰みの流れ」）。あれば、相手の受けを選んで手順をたどれる
   * （`coachFlowBranches`）。`stones` は本線（選択なし）の手順。
   */
  flowTree?: { tree: ForcedWinNode; firstColor: "black" | "white" };
  /**
   * このビューの間、盤から外して見せる石（実手）。「詰みの流れ」は着手前の局面からの
   * 手順なので、実手の石が残っていると手順の石と重なる。
   */
  hiddenStone?: Position;
}

/**
 * 介入カテゴリから生成した解説（純関数 `buildExplanation` の出力）。
 *
 * セリフ・マーク・仮石を探索結果のみを根拠に組み立てたもの。
 */
export interface CoachExplanation {
  /** 全ビュー共通の導入 */
  lead: CoachExplanationMessage;
  /** 話の切り口（1つ以上。先頭が既定。1つだけなら切り替えを出さない） */
  views: CoachExplanationView[];
}

/**
 * `buildExplanation` の追加入力。
 */
export interface CoachExplanationOptions {
  /** プレイヤーの石色（仮石の色に使う。省略時 black） */
  playerColor?: "black" | "white";
}

// ─── 詰み探索だけの評価（docs/coach-mode/08 §3） ─────────────────────

/** 着手前の盤で見つけた自分の詰み（初手の検査を通ったもの）。 */
export interface CoachOwnWin {
  type: ForcedWinType;
  /** 詰みの初手（提示する手） */
  firstMove: Position;
  /** 詰み木（「詰みの流れ」表示の出どころ。取れないときは無し） */
  tree?: ForcedWinNode;
  /** 両ミセの手の一覧（どれを打っても見逃しではない） */
  doubleMiseMoves: Position[];
  /** 両ミセで四三ができる点（type が double-mise のとき） */
  doubleMiseTargets?: Position[];
  /** 詰みが、活三を伸ばす達四 1 手か */
  openFour?: boolean;
}

/**
 * 先読みの結果（08 §3.5）。着手前の盤だけで決まる部分（手順 1・2）。
 */
export interface CoachPrecomputeResult {
  ownWin: CoachOwnWin | null;
  /**
   * 直前の相手の手から始まる相手の詰み（要求で確認を指定したときだけ入る。
   * 詰みの初手でなければ null）。相手の詰みの手順に入ったことの知らせに使う。
   */
  opponentLine?: CoachOpponentWin | null;
}

/** 実手の後の盤で見つけた相手の詰み。 */
export interface CoachOpponentWin {
  type: ForcedLossType;
  /** [攻め, 受け, 攻め, …] の交互列（ノリ手なら先頭が四を止める手） */
  sequence: Position[];
  /**
   * 相手の詰みの詰み木（追い詰めのときだけ。攻めが相手、受けが自分）。
   * 受けは、手数が長くなる（長く粘る）ものを先頭に並べる。
   */
  tree?: ForcedWinNode;
  /** 相手が次の 1 手で五を作れるか（四が止まっていない） */
  immediateFive: boolean;
  /** 相手が次の 1 手で達四を作れるか（活三が止まっていない） */
  openFour: boolean;
  /** 実手の四を止めた石が相手の四・活三になって生じた詰みか（ノリ手） */
  nori?: CoachNori;
}

/**
 * 評価の結果（事実の列）。介入の要否は `coachDecision` が決める。
 */
export interface CoachEvalResult {
  ownWin: CoachOwnWin | null;
  /** 実手が詰みの手か（ownWin があるときだけ意味を持つ） */
  playedWins: boolean;
  /** 実手の後に生じた相手の詰み（ownWin があるときは調べない） */
  opponentWin: CoachOpponentWin | null;
  /** 検査を通った受け（相手の詰みが残らない手）。無ければ null */
  safeDefense: Position | null;
}

/**
 * worker への要求（`review.worker` が `coachMode` の有無で振り返りの要求と見分ける）。
 *
 * - warmup: WASM を読み込むだけ（最初の探索に読み込みの時間を乗せない）
 * - precompute: `moveHistory` の局面（プレイヤーの着手前）で、自分の詰みの検出と
 *   初手の検査を先に走らせる
 * - eval: `moveHistory` の `moveIndex` 番目を実手として評価する。`precomputed` が
 *   あればその続きから走る
 */
export type CoachWorkerRequest =
  | { coachMode: "warmup" }
  | {
      coachMode: "precompute";
      requestId: number;
      moveHistory: string;
      /** 最後の手（相手の手）が、相手の詰みの初手かを調べる */
      checkReply?: boolean;
    }
  | {
      coachMode: "eval";
      requestId: number;
      moveHistory: string;
      moveIndex: number;
      precomputed?: CoachPrecomputeResult;
      /** 受けの検査（手順 5）を省く。相手の詰みの手順に入っている間は使わない */
      skipDefense?: boolean;
    };

/** worker の応答: warmup の完了。 */
export interface CoachWarmupResponse {
  mode: "coachWarmup";
}

/** worker の応答: 先読み（評価に失敗したら result は null）。 */
export interface CoachPrecomputeResponse {
  mode: "coachPrecompute";
  requestId: number;
  result: CoachPrecomputeResult | null;
}

/** worker の応答: 評価（評価に失敗したら result は null）。 */
export interface CoachEvalResponse {
  mode: "coachEval";
  requestId: number;
  result: CoachEvalResult | null;
}

export type CoachWorkerResponse =
  | CoachWarmupResponse
  | CoachPrecomputeResponse
  | CoachEvalResponse;
