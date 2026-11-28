/**
 * 振り返り評価の探索パラメータ定数
 *
 * review.worker.ts と抽出モジュールの両方から参照する SSoT。
 */

import { DIFFICULTY_PARAMS } from "@/types/cpu";

import type {
  MiseVCFSearchOptions,
  VCFSearchOptions,
  VCTSearchOptions,
} from "../search/types";

import { REVIEW_MISE_VCF_OPTIONS, REVIEW_VCF_OPTIONS } from "./forcedLossCheck";

/** 振り返り専用の探索パラメータ（hardから分離し深度を引き上げ） */
export const REVIEW_SEARCH_PARAMS = {
  depth: 8,
  maxNodes: 1_000_000, // 2M → 1M: 探索時間半減
  evaluationOptions: DIFFICULTY_PARAMS.hard.evaluationOptions,
} as const;

/** 確定局面（被追詰/必勝）の minimax ノード上限（候補表示用、精密モードのみ） */
export const REVIEW_REDUCED_NODES = 500_000;

/**
 * 振り返り解析プロファイル
 *
 * 高速モード: main 相当の時間制限ベース探索
 * 精密モード: ノード数制限 + Aspiration Window 段階的拡大 + PV 事後検証
 */
/**
 * 高速モード時間上限の根拠（2026-06-14, profile-review 実測）:
 * - eval=hard 配線(A1)とセットで運用する前提で 5_000ms。
 * - 旧 15_000 比で 1局解析時間 -約47%。
 * - 白14 F11 のような中盤深度感受性手は eval=hard が depth6 で実スコア(-2588)を見せるため、
 *   tl=5000 でも判定品質を維持できる（実測 excellent）。
 * - eval=hard を切ると(検証時の evalOptionsOverride=0)、tl=5000 では深度不足で判定崩壊する。
 *   A1 と A4 は必ずセット。
 */
export const REVIEW_PROFILE_FAST = {
  maxNodes: 2_000_000,
  timeLimit: 5_000 as number | undefined,
  absoluteTimeLimit: 10_000 as number | undefined,
  aspirationWidths: undefined as number[] | undefined,
  verifyCandidatesBudget: "dynamic" as "dynamic" | number,
  enablePVVerification: false,
  clearTT: true,
  // 評価オプションフラグの上書き（profile-review の --eval=none 検証用）。
  // undefined のとき REVIEW_SEARCH_PARAMS.evaluationOptions（hard 相当）が使われる。
  evalOptionsOverride: undefined as number | undefined,
};

export const REVIEW_PROFILE_PRECISE = {
  maxNodes: 1_000_000,
  timeLimit: 15_000 as number | undefined,
  absoluteTimeLimit: 20_000 as number | undefined,
  aspirationWidths: [75, 200, 500] as number[] | undefined,
  verifyCandidatesBudget: Infinity as "dynamic" | number,
  enablePVVerification: true,
  clearTT: false,
  evalOptionsOverride: undefined as number | undefined,
};

/**
 * 指導対局モード（coach）プロファイル（docs/coach-mode/01 §2.1）。
 *
 * FAST をベースに、対局中の単発評価としてウォールタイムを抑える調整を加える:
 * - minimax timeLimit は **FAST と同じ 5,000ms を維持**（しきい値 150/400/2500 は
 *   FAST で較正済み。短縮は較正前提を崩すため行わない）
 * - `clearTT: false`: 同一対局の連続局面評価なので TT 持ち越しが効く
 *   （決定論性の要求は振り返りより弱い）
 * - `verifyCandidatesBudget`: 小さい固定値。候補検証は allowedLoss の回避可能性
 *   判定（安全な bestMove の再計算）に必要なので 0 にはせず、時間だけ抑える
 *
 * 詰み検出サブパスの上限は VCT リトライ側（COACH_VCT_RETRY_OPTIONS）で対処する。
 */
export const COACH_PROFILE = {
  maxNodes: 2_000_000,
  timeLimit: 5_000 as number | undefined,
  absoluteTimeLimit: 10_000 as number | undefined,
  aspirationWidths: undefined as number[] | undefined,
  verifyCandidatesBudget: 2_000 as "dynamic" | number,
  enablePVVerification: false,
  clearTT: false,
  evalOptionsOverride: undefined as number | undefined,
};

/** 振り返り用VCT探索パラメータ（forcedWin表示用、分岐収集あり） */
export const REVIEW_VCT_OPTIONS_WITH_BRANCHES: VCTSearchOptions = {
  maxDepth: 6,
  // 歯止めは **timeLimit（10s）** で、maxNodes は暴走時の安全弁という役割分担。#104
  // 10s を超える場合は VCT を表示しない（forcedWin sequence は minimax PV にフォールバック）。
  timeLimit: 10_000,
  // #119 で VCT 経路のノード計上が機能するようになり、旧 500_000 は 10s より
  // はるかに手前（実測 約2.5s）で効く実効上限に変わってしまった。
  // その結果これまで 10s 以内に出ていた追い詰めまで消える回帰が出たため、
  // 時間上限が先に効く水準まで引き上げる（実測ベース: 14 石局面の
  // collect 探索は約 70s / 数百万ノード規模なので、10s ぶんの余裕を見て 5M）。
  maxNodes: 5_000_000,
  vcfOptions: {
    maxDepth: 16,
  },
  collectBranches: true,
};

/**
 * 指導対局モード（coach）用の強制勝ち検出（VCF / ミセ四追い / VCT）の上限。
 *
 * 2026-07-25 の実測（`scripts/coach-eval-profile.ts`）で、fullEval の 10〜35 秒の
 * ほぼ全部が `detectForcedWin` だと判明した。振り返り用の既定は VCF 5,000ms +
 * ミセ四追い 5,000ms + **VCT は timeLimit: Infinity** で、積み上がると数十秒になる。
 * 振り返り（オフライン解析）には妥当でも、着手ごとに走る coach では介入が
 * デッドライン負けして「何も言わない」結果にしかならない。
 *
 * 打ち切りは「見つからなかった」に倒れるだけで誤検出は生まない（安全側）。
 * 深い追い詰めを取りこぼす代わりに、拾えた分は必ず表示できる状態を選ぶ。
 * 最悪でも VCF + ミセ四追い + VCT = 5.5 秒に収まる。
 */
export interface ForcedWinSearchLimits {
  vcf: VCFSearchOptions;
  miseVcf: MiseVCFSearchOptions;
  vct: VCTSearchOptions;
  /**
   * VCT 本体 + 初手総当たりのフォールバックを合わせた時間上限（ms）。
   * 省略時は無制限（フォールバックは 1 手あたりの上限だけで全初手を試す）。
   */
  vctTotalBudgetMs?: number;
}

export const COACH_VCF_OPTIONS: VCFSearchOptions = {
  maxDepth: 16,
  timeLimit: 1_500,
  maxNodes: 200_000,
};

export const COACH_MISE_VCF_OPTIONS: MiseVCFSearchOptions = {
  vcfOptions: { maxDepth: 12, timeLimit: 1_000, maxNodes: 200_000 },
  timeLimit: 1_500,
};

/**
 * coach の VCT 探索。分岐収集は残す（missedWin の手順マークがこれを使う）。
 */
export const COACH_VCT_OPTIONS: VCTSearchOptions = {
  maxDepth: 6,
  timeLimit: 2_500,
  maxNodes: 200_000,
  vcfOptions: {
    maxDepth: 16,
  },
  collectBranches: true,
};

/**
 * 指導対局モード（coach）用の自分の追い詰め（VCT）リトライ探索パラメータ。
 *
 * REVIEW_VCT_OPTIONS_WITH_BRANCHES との違い（docs/coach-mode/01 §2.1）:
 * - `collectBranches: false`: 詰み手順の分岐収集は介入判定には不要。手順表示
 *   （Phase 3）が必要になった介入確定後に遅延実行する
 * - `timeLimit` を有限化（Infinity → 5,000ms）: 単発評価のテールを抑える
 * - `maxNodes` を縮小（500K → 200K）
 */
export const COACH_VCT_RETRY_OPTIONS: VCTSearchOptions = {
  maxDepth: 6,
  timeLimit: 5_000,
  maxNodes: 200_000,
  vcfOptions: {
    maxDepth: 16,
  },
  collectBranches: false,
};

/** 振り返り（オフライン解析）の既定。時間より検出漏れの少なさを優先する。 */
export const REVIEW_FORCED_WIN_LIMITS: ForcedWinSearchLimits = {
  vcf: REVIEW_VCF_OPTIONS,
  miseVcf: REVIEW_MISE_VCF_OPTIONS,
  vct: REVIEW_VCT_OPTIONS_WITH_BRANCHES,
};

/** 指導対局（着手ごとに走る）の上限。デッドライン内に収めることを優先する。 */
export const COACH_FORCED_WIN_LIMITS: ForcedWinSearchLimits = {
  vcf: COACH_VCF_OPTIONS,
  miseVcf: COACH_MISE_VCF_OPTIONS,
  vct: COACH_VCT_OPTIONS,
  vctTotalBudgetMs: COACH_VCT_OPTIONS.timeLimit,
};
