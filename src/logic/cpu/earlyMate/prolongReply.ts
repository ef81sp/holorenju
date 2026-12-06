/**
 * 負けと読んだ CPU の受けを、いちばん長く粘れる手に差し替える（序盤即詰み問題の第 2 段）
 *
 * 対局 CPU は、どの手でも負けと読むと、粘りの長さを比べずに最初に見つけた手を返す
 * （問 67 で黒 H5 に、四で先手を取って止める K8 ではなく G4 と受け、3 手で詰んだ）。
 * 受けの候補（`replyCandidates`）ごとに攻め側の勝ち手順を探し、いちばん長いものを選ぶ。
 * 勝ち手順が見つからない受けは選ばない（探索の上限で読み切れなかっただけのことが多く、
 * 選ぶとヒントも示せなくなる）。攻め側に四があれば、止める点だけを候補にする。
 *
 * 受けが四になるときは、攻め側の止めを打たせてから、もう 1 度受けを選ぶ（四で先手を
 * 取ってから受ける）。
 */
import type { BoardState, Position } from "@/types/game";

import type { WasmSearchEngine } from "../wasm/searchEngine";

import {
  type Color,
  fivePoints,
  fourBlock,
  opponentOf,
  withStone,
} from "../coach/coachBoard";
import { isSamePosition } from "../core/boardUtils";
import { EARLY_MATE_HINT_LIMITS } from "./earlyMateLimits";
import { findWinRaw } from "./findWin";
import { replyCandidates } from "./prolongDefense";

/** 四で先手を取る受けを、続けて何回まで読むか */
const MAX_FOUR_CHAIN = 2;

export interface ProlongReplyContext {
  /** 受け番の盤（一時的に石を置くが、戻して返す） */
  board: BoardState;
  defender: Color;
  /** 攻め側の直前の手（受けの候補はこの手の脅威から挙げる） */
  threat: Position;
  /** 対局 CPU が返した手。差し替えられなければこれを返す */
  fallback: Position;
  engine: WasmSearchEngine;
  /** 差し替えにかけてよい時間（ms） */
  budgetMs: number;
}

/** 長さ: 受けの後、攻め側が五を打つまでの手数（受け側の止められない四なら Infinity） */
interface Scored {
  move: Position;
  length: number;
}

/** 期限の手前でやめる幅（ms）。WASM の期限と TS の時計は丸め方が違う */
const DEADLINE_MARGIN_MS = 50;

export function prolongLostReply(context: ProlongReplyContext): Position {
  const { board, defender, threat, fallback, engine, budgetMs } = context;
  const attacker = opponentOf(defender);
  const deadline = performance.now() + budgetMs;
  const remaining = (): number => deadline - performance.now();
  const expired = (): boolean => remaining() <= DEADLINE_MARGIN_MS;

  /**
   * 攻め番の盤で、攻め側の勝ち手順の手数。見つからなければ null（探索の上限で
   * 読み切れなかっただけのことが多いので、粘れる根拠にはしない）
   */
  const winLength = (): number | null => {
    const ms = remaining();
    if (ms <= DEADLINE_MARGIN_MS) {
      return null;
    }
    const line = engine.withDeadline(ms, () =>
      findWinRaw(board, attacker, engine, {
        ...EARLY_MATE_HINT_LIMITS,
        deadlineMs: ms,
      }),
    );
    return line ? line.length : null;
  };

  /** 受け `move` の後の長さ。測れなければ null */
  const lengthAfter = (move: Position, chain: number): number | null =>
    withStone(board, move, defender, () => {
      const four = fourBlock(board, defender);
      switch (four.kind) {
        case "unstoppable":
          return Infinity;
        case "block": {
          if (chain >= MAX_FOUR_CHAIN) {
            return null;
          }
          return withStone(board, four.block, attacker, () => {
            const next = best(null, chain + 1);
            return next ? 2 + next.length : null;
          });
        }
        case "none":
          return winLength();
        default: {
          const exhaustive: never = four;
          return exhaustive;
        }
      }
    });

  /** 受け番の盤で、いちばん長く粘れる受け。1 つも測れなければ null */
  const best = (first: Position | null, chain: number): Scored | null => {
    // 攻め側の四は止めるしかない（ほかの手は次の五で終わる）
    const blocks = fivePoints(board, attacker);
    const candidates =
      blocks.length > 0
        ? blocks
        : [
            ...(first ? [first] : []),
            ...replyCandidates(board, attacker, threat).filter(
              (point) => !first || !isSamePosition(point, first),
            ),
          ];
    let top: Scored | null = null;
    for (const move of candidates) {
      if (expired()) {
        break;
      }
      const length = lengthAfter(move, chain);
      if (length !== null && (!top || length > top.length)) {
        top = { move, length };
      }
      if (length === Infinity) {
        break;
      }
    }
    return top;
  };

  return best(fallback, 0)?.move ?? fallback;
}
