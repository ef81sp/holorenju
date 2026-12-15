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
import type { Lambda2Options } from "../wasm/lambda2";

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

/** 振り返り用VCT探索パラメータ（forcedWin表示用、分岐収集あり） */
export const REVIEW_VCT_OPTIONS_WITH_BRANCHES: VCTSearchOptions = {
  maxDepth: 6,
  // 歯止めは **timeLimit（10s）** で、maxNodes は暴走時の安全弁という役割分担。#104
  // 10s を超える場合は VCT を表示しない（forcedWin sequence は minimax PV にフォールバック）。
  // 振り返りの必勝検出では、本体の探索だけ `vctDirectTimeLimitMs`（1s）で打ち切り、
  // 10s は初手総当たりで見つけた初手の詰み木の引き直しに使う。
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
 * 強制勝ち検出（VCF / ミセ四追い / VCT）の探索上限。
 *
 * 振り返り（オフライン解析）は検出漏れの少なさを優先した既定を使う。着手ごとに
 * 走る指導対局は、同じ検出を短い上限で呼ぶ（`coach/coachEvalLimits`）。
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
  /**
   * VCT 本体（全体の探索）だけの時間上限（ms）。`vct.timeLimit` より短ければこちらを使う。
   * 本体が見つけられなかった局面は、初手総当たりのフォールバックが探す。
   * 省略時・0 以下は `vct.timeLimit` のまま。
   */
  vctDirectTimeLimitMs?: number;
  /**
   * 追い詰め（VCT）で見つからないときに使う λ2 df-pn（ミセ手を挟む追い詰め）の上限。
   * 省略時は λ2 を使わない（指導対局は手ごとに走るので使わない）。
   */
  lambda2?: Lambda2Options;
}

/** 振り返り（オフライン解析）の既定。時間より検出漏れの少なさを優先する。 */
export const REVIEW_FORCED_WIN_LIMITS: ForcedWinSearchLimits = {
  vcf: REVIEW_VCF_OPTIONS,
  miseVcf: REVIEW_MISE_VCF_OPTIONS,
  vct: REVIEW_VCT_OPTIONS_WITH_BRANCHES,
  // 本体の探索は全初手を同じ深さで並べて読むので、1 つの初手の枝が膨らむと
  // 他の初手に届かないまま時間を使い切る（7 棋譜 128 手の実測で、本体が 6〜7 秒
  // かけて見つけられない局面を、初手総当たりが 0.4〜3.5 秒で見つけた）。
  // 本体は短い探索で済む局面（最短手順を返せる）にだけ使い、残りは総当たりに回す。
  // 実測（2026-12-06、同 128 手）: 追い詰めの検出時間 68.9 秒 → 56.0 秒、
  // 検出数 22 は同じ、手順が変わったのは 1 局面（同じ長さの別手順）。
  vctDirectTimeLimitMs: 1_000,
  // ベンチ対局 600 局面の実測（docs/plans/dfpn-lambda2-2026-12-14.md）: VCT で見つからない局面に
  // λ2 を足すと、100 万ノードで λ2 だけの詰み 26 件中 25 件を拾い、1 局面あたり平均 0.25 秒・
  // 最大 2 秒かかる（200 万ノードなら 26 件・平均 0.45 秒・最大 4 秒）。
  // 2026-12-15 に 300 万ノードへ: hard 同士 50 局の敗着（その手の後に相手の必勝が生じた最初の手）の
  // うち、100 万では 5 件を見逃していた（証明に 160〜280 万ノード・1.5〜2.6 秒）。時間の上限
  // （3 秒）は変えないので、遅い端末の待ち時間の上限は同じ。
  lambda2: { maxNodes: 3_000_000, timeLimitMs: 3_000, maxAttacks: 12 },
};
