/**
 * 強制勝ち検出（VCF/VCT/両ミセ/Mise-VCF）
 *
 * review.worker.ts から SRP 切り出し。
 */

import type { BoardState, Position } from "@/types/game";
import type { ForcedWinNode, ForcedWinType } from "@/types/review";

import type { VCTSearchOptions, VCTSequenceResult } from "../search/types";
import type { WasmSearchEngine } from "../wasm/searchEngine";

import { validateVCTSequence } from "../search/vctValidation";
// #37 P3 PR5/PR5b/PR6: 四三判定・両ミセ手・脅威手列挙を Zig 単一ソース経由に（合法局面で TS と一致、未ロード時 TS フォールバック）。
import {
  createsFourThree,
  findDoubleMiseMoves,
  findThreatMoves,
} from "../wasm/threatAdapter";
import { filterByCounterThreats } from "./forcedLossCheck";
import {
  REVIEW_FORCED_WIN_LIMITS,
  type ForcedWinSearchLimits,
} from "./reviewConstants";
import {
  wasmFindVCFSequence,
  wasmFindMiseVCFSequence,
  wasmFindVCTSequence,
  wasmFindVCTSequenceFromFirstMove,
} from "./wasmAdapters";

export interface ForcedWinInfo {
  firstMove: Position;
  sequence: Position[];
  isForbiddenTrap: boolean;
  /** 詰み木（#22。VCT/Mise-VCF は Zig 由来。VCF/両ミセ/単一初手は fullEval で合成） */
  tree?: ForcedWinNode;
}

export interface ForcedWinDetectionResult {
  forcedWin: ForcedWinInfo | null;
  forcedWinType: ForcedWinType | undefined;
  doubleMiseMoves: Position[];
  doubleMiseBestMove: Position | null;
}

/** フォールバック時の最大初手検証数 */
const VCT_FALLBACK_MAX_FIRST_MOVES = 40;

/** フォールバック時の1手あたりVCT探索ノード数上限 */
const VCT_FALLBACK_MAX_NODES = 100_000;

/**
 * 脅威手を1手ずつ findVCTSequenceFromFirstMove で検証する
 *
 * findVCTSequence の補完。findVCTSequence は全脅威手を再帰的に探索
 * するため、リスト後方にある VCT を見つけられないことがある。
 * 本関数は各脅威手に独自の TimeLimiter を割り当てるため、
 * 前の手の探索に影響されない。
 *
 * findVCTSequence との違い:
 * - ブランチ収集は行わない（findVCTSequenceFromFirstMove の制約）
 * - 最初に見つかった有効な VCT で即座に返す（最短探索はしない）
 * - 最大 VCT_FALLBACK_MAX_FIRST_MOVES 手まで検証
 */
function findVCTByFirstMoveIteration(
  board: BoardState,
  color: "black" | "white",
  options: VCTSearchOptions,
  wasmSearchEngine: WasmSearchEngine,
): VCTSequenceResult | null {
  const threats = findThreatMoves(board, color);
  // options.timeLimit は「初手を試すループ全体の予算」として扱う。個別探索は
  // ノード上限（VCT_FALLBACK_MAX_NODES）で抑える。振り返りの既定は Infinity
  // なので従来どおり全初手を試す。coach は有限なので途中で打ち切る。
  const budgetMs = options.timeLimit ?? Infinity;
  const startedAt = performance.now();
  const perMoveOptions: VCTSearchOptions = {
    ...options,
    timeLimit: Infinity,
    maxNodes: VCT_FALLBACK_MAX_NODES,
    vcfOptions: {
      ...options.vcfOptions,
    },
    collectBranches: false,
  };
  for (let i = 0; i < threats.length && i < VCT_FALLBACK_MAX_FIRST_MOVES; i++) {
    if (performance.now() - startedAt >= budgetMs) {
      break;
    }
    const threat = threats[i]!;
    const result = wasmFindVCTSequenceFromFirstMove(
      wasmSearchEngine,
      board,
      threat,
      color,
      perMoveOptions,
    );
    if (result && validateVCTSequence(board, color, result.sequence)) {
      return result;
    }
  }
  return null;
}

/**
 * VCT 本体 + 初手イテレーションのフォールバックを、合わせて
 * `options.timeLimit` に収める。
 *
 * フォールバックは初手ごとに探索を回すため、本体と同じ上限を素で渡すと工程全体
 * では上限の何倍にもなる（coach で実測 8.6 秒。2026-07-25）。本体が使った分を
 * 差し引いて渡す。
 */
function findVCTWithinBudget(
  board: BoardState,
  color: "black" | "white",
  options: VCTSearchOptions,
  wasmSearchEngine: WasmSearchEngine,
): VCTSequenceResult | null {
  const startedAt = performance.now();
  const direct = wasmFindVCTSequence(wasmSearchEngine, board, color, options);
  if (direct) {
    return direct;
  }
  const remaining =
    (options.timeLimit ?? Infinity) - (performance.now() - startedAt);
  return findVCTByFirstMoveIteration(
    board,
    color,
    { ...options, timeLimit: Math.max(0, remaining) },
    wasmSearchEngine,
  );
}

/**
 * 局面から強制勝ちを検出する
 *
 * 優先順: 1手四三 > 両ミセ ≥ 長VCF > Mise-VCF > VCT
 */
export function detectForcedWin(
  board: BoardState,
  color: "black" | "white",
  opponentHasFour: boolean,
  isLightEval: boolean,
  wasmSearchEngine: WasmSearchEngine,
  limits: ForcedWinSearchLimits = REVIEW_FORCED_WIN_LIMITS,
): ForcedWinDetectionResult {
  // 両ミセ検出（VCF探索より前に1回だけ呼ぶ、~5ms）
  // 相手に活三やミセ手がある場合、両ミセ手で脅威も潰していなければ不成立
  // （相手は四三防御を無視して棒四や四三を打てるため）
  const doubleMiseMoves =
    !isLightEval && !opponentHasFour
      ? filterByCounterThreats(board, color, findDoubleMiseMoves(board, color))
      : [];
  const doubleMiseBestMove =
    doubleMiseMoves.length > 0 ? (doubleMiseMoves[0] ?? null) : null;

  // 拡張VCF/VCT探索（高速パス）
  // 相手の四がある場合はVCF/VCTをスキップ（四を止めなければ即負け）
  // 両ミセがある場合: maxDepth 2 で1手四三を検出（四三はVCF的に3手=depth 2）
  // 両ミセがない場合: 通常のVCF全探索
  // lightEval時: timeLimit を制限（Mise-VCFスキップのため VCF のみで判定）
  let vcfOptions = limits.vcf;
  if (isLightEval) {
    vcfOptions = { ...limits.vcf, timeLimit: 2000, maxNodes: 50_000 };
  } else if (doubleMiseBestMove) {
    vcfOptions = { ...limits.vcf, maxDepth: 2 };
  }
  let vcfResult = null;
  if (!opponentHasFour) {
    vcfResult = wasmFindVCFSequence(wasmSearchEngine, board, color, vcfOptions);
  }

  // 1手四三: VCFの初手が四三を作る場合、両ミセより優先
  // （VCF sequence ≤ 1 は即五/活四、≤ 3 かつ初手が四三なら1手四三）
  const isImmediateFourThree =
    vcfResult &&
    (vcfResult.sequence.length <= 1 ||
      (doubleMiseBestMove &&
        createsFourThree(
          board,
          vcfResult.firstMove.row,
          vcfResult.firstMove.col,
          color,
        )));

  // Mise-VCF検出（VCFも両ミセもない場合のみ、lightEvalではスキップ）
  let miseVcfResult = null;
  if (!isLightEval && !vcfResult && !doubleMiseBestMove && !opponentHasFour) {
    miseVcfResult = wasmFindMiseVCFSequence(
      wasmSearchEngine,
      board,
      color,
      // 振り返り表示で三の代替防御を分岐タブに出すため分岐収集を有効化（issue #18）
      { ...limits.miseVcf, collectBranches: true },
    );
  }

  // forcedWin 構築（優先順: 1手四三 > 両ミセ ≥ 長VCF > Mise-VCF > VCT）
  let forcedWin: ForcedWinInfo | null = null;
  if (isImmediateFourThree) {
    forcedWin = vcfResult;
  } else if (doubleMiseBestMove) {
    forcedWin = {
      firstMove: doubleMiseBestMove,
      sequence: [doubleMiseBestMove],
      isForbiddenTrap: false,
    };
  } else {
    forcedWin =
      vcfResult ??
      miseVcfResult ??
      // VCT探索はlightEvalではスキップ（重いため、fullEvalで検出する）
      (!isLightEval && !opponentHasFour
        ? findVCTWithinBudget(board, color, limits.vct, wasmSearchEngine)
        : null);
  }

  // forcedWinType 判定
  let forcedWinType: ForcedWinType | undefined = undefined;
  if (forcedWin?.isForbiddenTrap) {
    forcedWinType = "forbidden-trap";
  } else if (isImmediateFourThree) {
    forcedWinType = "vcf";
  } else if (doubleMiseBestMove) {
    forcedWinType = "double-mise";
  } else if (vcfResult) {
    forcedWinType = "vcf";
  } else if (miseVcfResult) {
    forcedWinType = "mise-vcf";
  } else if (forcedWin) {
    forcedWinType = "vct";
  }

  return { forcedWin, forcedWinType, doubleMiseMoves, doubleMiseBestMove };
}
