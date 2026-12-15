/**
 * λ2 df-pn（ミセ手を挟む追い詰め。zig/src/dfpn.zig）の型と結果の読み取り補助
 */

import type { BoardState, Position, StoneColor } from "@/types/game";

export type Lambda2Status = "proven" | "disproven" | "unknown";

export interface Lambda2Options {
  /** ノード上限（四追いの探索も含む。0 = 無制限） */
  maxNodes: number;
  /** 時間上限（ms。0 = 無制限） */
  timeLimitMs: number;
  /** 攻め手の数の上限 */
  maxAttacks: number;
}

export interface Lambda2Result {
  status: Lambda2Status;
  /** 根が攻め方の番で証明できたときの初手 */
  firstMove: Position | null;
  /** 主手順（根の手番から交互）。証明できたときだけ */
  sequence: Position[];
  nodes: number;
}

/** WASM の status バイト → 結果 */
export const LAMBDA2_STATUS: readonly Lambda2Status[] = [
  "unknown",
  "proven",
  "disproven",
];

/** 盤の石の数から手番を決める（黒は偶数個のとき） */
export function sideToMove(board: BoardState): Exclude<StoneColor, null> {
  let n = 0;
  for (const row of board) {
    for (const cell of row) {
      if (cell !== null) {
        n++;
      }
    }
  }
  return n % 2 === 0 ? "black" : "white";
}
