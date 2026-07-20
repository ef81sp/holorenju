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
 * inaccuracy 帯（150〜400）の介入は初期リリースでは無効（頻発による鬱陶しさ回避）。
 * 定数ではなく context として渡し、後で難易度連動などに調整できる余地を残す。
 */
export interface CoachDecisionContext {
  /** inaccuracy 帯でも betterMove として介入するか（既定 false） */
  interveneOnInaccuracy?: boolean;
}
