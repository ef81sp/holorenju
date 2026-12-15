/**
 * ノード時計: 詰み探索の時間上限を、ノード数で数える設定
 *
 * 壁時計で切る探索は、マシンの速さと負荷で結果が変わる。ノード時計の中では
 * （`WasmSearchEngine.withNodeClock`）、
 *
 * - 詰み探索（VCF / VCT / ミセ VCF）の時間上限 T ms を、ノード上限 T × `nodesPerMs`
 *   に置き換える。時間上限は T × `timeSafetyFactor` に広げ、ふつうのマシンでは
 *   ノード上限が先に効くようにする（時間は遅いマシンでの安全網）
 * - 予算の配分に使う「経過時間」（`WasmSearchEngine.now`）も、探索が数えたノード数を
 *   `nodesPerMs` で割った値にする
 *
 * こうすると、結果は盤面と予算だけで決まる（決定的）。
 */

export interface NodeClock {
  /** 1 ms をノード数に換算する比（ふつうのマシンの探索速度に合わせる） */
  nodesPerMs: number;
  /** 時間上限を何倍に広げて安全網にするか。Infinity なら時間では打ち切らない */
  timeSafetyFactor: number;
}

/**
 * ノード時計の中で、探索 1 回に渡す上限（どちらも WASM の u32。0 = 無制限）。
 *
 * @param timeLimitMs 呼び出し側の時間上限（0 = 無制限。そのときは何も変えない）
 * @param maxNodes 呼び出し側のノード上限（0 = 無制限）。換算より小さければ残す
 */
export function nodeClockLimits(
  clock: NodeClock,
  timeLimitMs: number,
  maxNodes: number,
): { timeLimitMs: number; maxNodes: number } {
  if (timeLimitMs <= 0) {
    return { timeLimitMs, maxNodes };
  }
  const budget = Math.max(1, Math.floor(timeLimitMs * clock.nodesPerMs));
  return {
    timeLimitMs: Number.isFinite(clock.timeSafetyFactor)
      ? Math.ceil(timeLimitMs * clock.timeSafetyFactor)
      : 0,
    maxNodes: maxNodes > 0 ? Math.min(maxNodes, budget) : budget,
  };
}
