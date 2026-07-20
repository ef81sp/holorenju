/**
 * 指導対局モード（coach）の型定義
 *
 * 設計: docs/coach-mode/00-overview.md, docs/coach-mode/01-phase1-evaluator.md
 */

import type { Position } from "./game";
import type { ForcedLossType, ForcedWinNode, ForcedWinType } from "./review";

/**
 * 介入カテゴリ（docs/coach-mode/01 §2.4）。優先度は missedWin/allowedLoss（最高）
 * → missedDoubleMise（高）→ betterMove（通常）。
 */
export type CoachInterventionCategory =
  | "missedWin"
  | "allowedLoss"
  | "missedDoubleMise"
  | "betterMove";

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
 * プレイヤーが介入に対して下した選択（docs/coach-mode/02 §2.5）。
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
