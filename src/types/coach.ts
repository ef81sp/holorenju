/**
 * 指導対局モード（coach）の型定義
 *
 * 設計: docs/coach-mode/00-overview.md, docs/coach-mode/01-phase1-evaluator.md
 */

import type { PlayedAssessment } from "@/logic/cpu/coach/coachPlayedAssessment";

import type { EmotionId } from "./character";
import type { Position } from "./game";
import type {
  ForcedLossType,
  ForcedWinNode,
  ForcedWinType,
  ProspectDiff,
} from "./review";

/**
 * 介入カテゴリ（docs/coach-mode/01 §2.4）。優先度は missedFive（最高。探索前の
 * 即時判定）→ missedWin/allowedLoss → missedDoubleMise（高）→ betterMove（通常）
 * → lostPosition（最低。他が成立しない「もう何をしても負け」の局面。05）。
 */
export type CoachInterventionCategory =
  | "missedFive"
  | "missedWin"
  | "allowedLoss"
  | "missedDoubleMise"
  | "betterMove"
  | "lostPosition";

/**
 * 1着手に対する介入判定結果。
 *
 * `coachDecision.decideIntervention` が補正済み `EvaluatedMove` から生成する。
 * 解説用の根拠データ（`forcedWinTree` 等）は評価と同一ソース（エンジン出力）から
 * のみ埋め、後付けの特徴抽出をしない（00 §4.4）。
 */
export interface CoachIntervention {
  /** 介入カテゴリ */
  category: CoachInterventionCategory;
  /** 補正後の最善手（被詰みを許す候補を除外済み） */
  bestMove: Position;
  /** 実際に打たれた手 */
  playedMove: Position;
  /** スコア差（補正後 bestScore - playedScore） */
  scoreDiff: number;
  /**
   * 見逃した強制勝ちの種類（missedWin 用）。
   */
  forcedWinType?: ForcedWinType;
  /**
   * 見逃した強制勝ちの詰み木（Phase 3 の手順表示用）。
   *
   * 介入判定時点では収集しない（collectBranches オフ）。介入確定後に遅延収集する
   * ため、この段階では評価が既に持っていれば参照情報として引き継ぐだけ（01 §2.4）。
   */
  forcedWinTree?: ForcedWinNode;
  /** 両ミセのターゲット位置（missedDoubleMise 用、四三を作る位置） */
  doubleMiseTargets?: Position[];
  /** 実手が相手に許した詰みの種類（allowedLoss 用） */
  opponentThreat?: ForcedLossType;
  /** 実手が許した相手の詰み手順（allowedLoss 用の解説。EvaluatedMove.forcedLossSequence） */
  opponentThreatSequence?: Position[];
  /** 最善手からの予想手順（betterMove 用の解説。bestMove の principalVariation） */
  principalVariation?: Position[];
  /**
   * 敗着の手数（lostPosition 用。0始まりの moveIndex）。
   *
   * `bestMove` / `playedMove` はこの手番のもの（現在の手ではない）。巻き戻し先の
   * 手番でもある（docs/coach-mode/05 §4）。
   */
  losingMoveIndex?: number;
  /**
   * 敗着の実手が最善手とほぼ同等（good域）だったか（lostPosition 用）。
   *
   * true のとき着手時に指摘していない（最善と同等扱い）ので、セリフは
   * 「そこが分かれ目」と断定せず「戻って◯◯を試してみる？」の枠で語る。
   */
  losingMoveNearBest?: boolean;
  /**
   * 敗着がコーチ自身の挙げた狙い点だったか（lostPosition 用）。
   *
   * true のとき「分かれ目」と断罪せず、狙いは認めつつ順番を正す言い方にする。
   */
  losingMoveWasSuggested?: boolean;
}

/**
 * 介入判定の調整可能なパラメータ（01 §2.4）。
 *
 * ボス方針（2026-07-20）: 最善以外は全部指摘してよい → inaccuracy 帯
 * （150〜400）も既定で介入する。good 域（<150）は探索ノイズと区別できない
 * ため常に同等扱い。定数ではなく context として渡し、難易度連動などに
 * 調整できる余地を残す。
 */
export interface CoachDecisionContext {
  /** inaccuracy 帯でも betterMove として介入するか（既定 true） */
  interveneOnInaccuracy?: boolean;
}

/**
 * プレイヤーが介入に対して下した選択。
 *
 * `redo` / `proceed` は通常の介入（02 §2.5）、`rewind` / `continue` は敗勢の
 * 提示に対する選択（05 §4）。
 */
export type CoachChoice = "redo" | "proceed" | "rewind" | "continue";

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
 * 解説の1ビュー（docs/coach-mode/07）。
 *
 * 「狙い」「攻めの流れ」「相手の攻め」など、話の切り口ごとにセリフと盤面マークを
 * 束ねたもの。右パネルのボタンで切り替える。
 */
/**
 * 流れビューの仮石（振り返りツールの PV プレビューと同じ表示）。
 *
 * 白黒の実石 + 通し番号ラベルで盤に出す（自分の手＝奇数、相手の受け＝偶数）。
 */
export interface CoachFlowStone {
  position: Position;
  color: "black" | "white";
  /** 石上の通し番号（"1" 始まり） */
  label: string;
}

export interface CoachExplanationView {
  /** 識別子（切り替えの選択状態に使う） */
  id: string;
  /** 右パネルのボタン文言 */
  label: string;
  /** このビューのセリフ */
  messages: CoachExplanationMessage[];
  /** このビューの盤面マーク */
  marks: CoachMark[];
  /** このビューの仮石（攻めの流れ。振り返りツールと同じ石+番号表示） */
  stones?: CoachFlowStone[];
}

/**
 * 介入カテゴリから生成した解説（純関数 `buildExplanation` の出力）。
 *
 * セリフ・マーク・盤上手順をエンジン出力のみを根拠に組み立てたもの（00 §4.4）。
 */
export interface CoachExplanation {
  /** 全ビュー共通の導入（「ここは○○より△△が良かったねぇ」） */
  lead: CoachExplanationMessage;
  /** 話の切り口（1つ以上。先頭が既定。1つだけなら切り替えを出さない） */
  views: CoachExplanationView[];
  /** 盤上で見せる手順（missedWin の詰み手順。先頭手 = bestMove） */
  sequence?: Position[];
  /**
   * この解説で「自分がこれから打つ手」として名指しした座標（"J11" 形式）。
   *
   * 次の手番でプレイヤーがこの点を打って指摘対象になったとき、何の言及も
   * なく否定すると「さっき狙えると言ったのに」と混乱するため、フロー側が
   * 覚えておき `CoachExplanationOptions.playedWasSuggested` に変換する。
   */
  mentionedTargets?: string[];
}

/**
 * `buildExplanation` の追加入力（将来拡張用）。
 *
 * Phase 4 で prospect 評価の空点内訳を受け取り betterMove の解説を深掘りする。
 * 今回は未使用（opts なしで動く）。
 */
export interface CoachExplanationOptions {
  /**
   * 最善手後・実手後の空点プロスペクト内訳（betterMove の深掘り解説用。Phase 4）。
   * 未指定なら Phase 3 の PV ベース解説にフォールバックする。
   */
  prospectDiff?: ProspectDiff;
  /**
   * 最善手からの攻めの流れ（予想手順をなぞって得た「自分の手が作る形」）。
   *
   * prospect は1手先の点しか見ないため、数手先の筋はこちらで語る
   * （`coachAttackFlow.describeAttackFlow` の出力をそのまま渡す）。
   */
  attackFlow?: {
    position: Position;
    shape: string | null;
    /** この手への相手の受け（PV 上の想定。×マークで見せる） */
    reply?: Position;
  }[];
  /**
   * 実手が直前の解説で「狙える」と名指しした点だったか。
   *
   * true なら導入で一言添える（「さっき狙いに挙げた◯◯だけど…」）。
   * コーチが自分で挙げた点を黙って否定しないための文脈（2026-08-02）。
   */
  playedWasSuggested?: boolean;
  /** プレイヤーの石色（攻めの流れの仮石の色に使う。省略時 black） */
  playerColor?: "black" | "white";
  /**
   * 実手の対比評価（betterMove の「自分の手の何が足りなかったか」）。
   *
   * `coachPlayedAssessment.assessPlayedMove` の出力をそのまま渡す。
   * 判定できないとき（言えることが無い）は undefined/null のまま何も語らない。
   */
  playedAssessment?: PlayedAssessment;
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
}

/**
 * 先読みの結果（08 §3.5）。着手前の盤だけで決まる部分（手順 1・2）。
 */
export interface CoachPrecomputeResult {
  ownWin: CoachOwnWin | null;
}

/** 実手の後の盤で見つけた相手の詰み。 */
export interface CoachOpponentWin {
  type: ForcedLossType;
  /** [攻め, 受け, 攻め, …] の交互列 */
  sequence: Position[];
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

/** worker の応答: 先読み（評価に失敗したら result は null）。 */
export interface CoachPrecomputeResponse {
  mode: "coachPrecompute";
  requestId?: number;
  result: CoachPrecomputeResult | null;
}

/** worker の応答: 評価（評価に失敗したら result は null）。 */
export interface CoachEvalResponse {
  mode: "coachEval";
  requestId?: number;
  result: CoachEvalResult | null;
}
