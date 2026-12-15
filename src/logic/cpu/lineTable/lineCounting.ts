/**
 * ビットマスク版ライン分析プリミティブ
 *
 * Phase 3a でも再利用する基本関数群。
 * analyzeLinePattern はこれらの合成関数として実装する（SRP/DRY）。
 */

/* eslint-disable no-bitwise -- ビットマスク操作に必要 */

import type { EndState } from "../evaluation/patternScores";

import { LINE_LENGTHS } from "./lineMapping";

/**
 * ビットマスク上で bitPos から指定方向に連続する同色ビットを数える（起点は含まない）
 */
function countConsecutive(
  mask: number,
  bitPos: number,
  delta: number,
  lineLength: number,
): number {
  let count = 0;
  let b = bitPos + delta;
  while (b >= 0 && b < lineLength && mask & (1 << b)) {
    count++;
    b += delta;
  }
  return count;
}

/**
 * ビットマスク上の指定位置の端状態を判定
 */
function endStateAt(
  oppMask: number,
  pos: number,
  lineLength: number,
): EndState {
  if (pos < 0 || pos >= lineLength) {
    return "edge";
  }
  if (oppMask & (1 << pos)) {
    return "opponent";
  }
  return "empty";
}

/**
 * 黒 count=4 用のオーバーライン補正付き端状態判定
 *
 * endStateAt で "empty" と判定された端位置の1つ先に自色石がある場合、
 * その方向に伸ばすと6連（長連）になるため "opponent"（塞がり）として返す。
 */
export function endStateForBlackFour(
  oppMask: number,
  ownMask: number,
  pos: number,
  dir: 1 | -1,
  len: number,
): EndState {
  const end = endStateAt(oppMask, pos, len);
  if (end !== "empty") {
    return end;
  }
  const beyond = pos + dir;
  if (beyond >= 0 && beyond < len && ownMask & (1 << beyond)) {
    return "opponent";
  }
  return "empty";
}

/**
 * ビットマスク版 countLine
 *
 * bitPos から両方向に連続する同色石の数を返す（起点含む）。
 */
export function countLineBit(
  blacks: Uint16Array,
  whites: Uint16Array,
  lineId: number,
  bitPos: number,
  color: "black" | "white",
): number {
  const mask =
    color === "black" ? (blacks[lineId] ?? 0) : (whites[lineId] ?? 0);
  const len = LINE_LENGTHS[lineId] ?? 0;
  return (
    countConsecutive(mask, bitPos, 1, len) +
    countConsecutive(mask, bitPos, -1, len) +
    1
  );
}
