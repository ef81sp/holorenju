/**
 * 第 2 段（詰み）の判定
 *
 * 盤だけで決まる同期の判定。第 2 段は自由に打たせる（docs/plans/
 * early-mate-free-play-2026-12-04.md）ので、「詰みが続くか」は判定しない。
 * 打たせないのは、禁手と、相手の四を止めない手だけ。
 *
 * **詰みの完了は、止められない四（棒四・四四）ができたとき。** 五を作るところまでは
 * 打たせない（ボス指示 2026-12-03）。止められない四ができれば、相手がどう受けても
 * 次に五ができる。CPU（受け側）の手も同じ規則で判定する（`outcomeOf`）。
 */
import type { BoardState, Position } from "@/types/game";

import {
  type Color,
  fivePoints,
  opponentOf,
  withStone,
} from "@/logic/cpu/coach/coachBoard";
import { isForbiddenForBlack } from "@/logic/cpu/wasm/forbiddenAdapter";
import { checkWin } from "@/logic/renjuRules";

/**
 * 止められない四の種類。
 * - straightFour: 棒四（1 本の線の上に、五の点が両側に 2 つ）
 * - doubleFour: 四四（五の点が 2 つ以上で、棒四でないもの）
 * - forbiddenBlock: 五の点は 1 つだが、止める点が相手（黒）の禁手
 */
export type UnstoppableFour = "straightFour" | "doubleFour" | "forbiddenBlock";

/** 勝負がついた手。五か、止められない四。 */
export type Outcome = { kind: "five" } | { kind: "mate"; by: UnstoppableFour };

export type AttackJudgement =
  | Outcome
  /** 禁手。打たせない */
  | { kind: "forbidden" }
  /** 相手の四が止まっていない。打たせない */
  | { kind: "fourNotBlocked" }
  /** 打たせる（CPU が受ける） */
  | { kind: "play" };

export type ReplyOutcome =
  /** CPU（受け側）の勝ち */
  | Outcome
  /**
   * 続く。replyIsFour = CPU の受けが四（受け側に五の点ができた。攻め側は止める番）
   */
  | { kind: "continue"; replyIsFour: boolean };

/** 連珠盤の 4 つの線の向き。 */
const AXES = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
] as const;

/**
 * 着手後の盤で、`side` の四が止められないか。止められなければ、その種類を返す。
 * 問題データの手順の焼き込み（scripts/early-mate/bakeLines.ts）も、詰みの終わりを
 * これで決める。
 *
 * @param board `move` を置いた後の盤
 */
export function unstoppableFour(
  board: BoardState,
  side: Color,
  move: Position,
): UnstoppableFour | null {
  const fives = fivePoints(board, side);
  const [first, second] = fives;
  if (!first) {
    return null;
  }
  if (!second) {
    return opponentOf(side) === "black" &&
      isForbiddenForBlack(board, first.row, first.col)
      ? "forbiddenBlock"
      : null;
  }
  // 棒四: 着手を通る 1 本の線の上で、五の点が 5 路離れて 2 つある（_XXXX_）
  const straight = AXES.some(([dr, dc]) =>
    fives.some((a) =>
      fives.some(
        (b) =>
          b.row - a.row === 5 * dr &&
          b.col - a.col === 5 * dc &&
          // 着手が、その 2 点の間にある
          [1, 2, 3, 4].some(
            (k) => a.row + k * dr === move.row && a.col + k * dc === move.col,
          ),
      ),
    ),
  );
  return straight ? "straightFour" : "doubleFour";
}

/**
 * `side` が `move` を打って勝負がつくか（五か、止められない四）。相手の四が残って
 * いるかは見ない（呼ぶ側が先に見る）。
 *
 * @param board 着手前の盤（判定中に一時的に石を置くが、戻して返す）
 */
export function outcomeOf(
  board: BoardState,
  side: Color,
  move: Position,
): Outcome | null {
  return withStone(board, move, side, () => {
    if (checkWin(board, move, side)) {
      return { kind: "five" };
    }
    const by = unstoppableFour(board, side, move);
    return by ? { kind: "mate", by } : null;
  });
}

/** `side` が `move` を打った後に、相手の五の点が残るか。 */
function leavesOpponentFive(
  board: BoardState,
  side: Color,
  move: Position,
): boolean {
  return withStone(
    board,
    move,
    side,
    () => fivePoints(board, opponentOf(side)).length > 0,
  );
}

/**
 * 攻め側（利用者）の 1 手。順序: 五 → 禁手 → 相手の四を止めない手 → 止められない四
 * → 打たせる。五は禁手に優先する。
 *
 * @param board 着手前の盤（判定中に一時的に石を置くが、戻して返す）
 */
export function judgeAttack(
  board: BoardState,
  attacker: Color,
  move: Position,
): AttackJudgement {
  const outcome = outcomeOf(board, attacker, move);
  if (outcome?.kind === "five") {
    return outcome;
  }
  if (attacker === "black" && isForbiddenForBlack(board, move.row, move.col)) {
    return { kind: "forbidden" };
  }
  // 着手の後に相手の五の点が残っていれば、次に五を作られる。五の点が 2 つある
  // とき（棒四・四四）は、1 つを止めても残る
  if (leavesOpponentFive(board, attacker, move)) {
    return { kind: "fourNotBlocked" };
  }
  return outcome ?? { kind: "play" };
}

/** 攻め側の手として打てるか（禁手でも、相手の四を止めない手でもない）。 */
export function isPlayableAttack(
  board: BoardState,
  attacker: Color,
  move: Position,
): boolean {
  if (board[move.row]?.[move.col] !== null) {
    return false;
  }
  const { kind } = judgeAttack(board, attacker, move);
  return kind !== "forbidden" && kind !== "fourNotBlocked";
}

/** 受け側（CPU）の手として置けるか（空点で、黒なら禁手でない）。 */
export function isPlayableReply(
  board: BoardState,
  defender: Color,
  reply: Position,
): boolean {
  if (board[reply.row]?.[reply.col] !== null) {
    return false;
  }
  return !(
    defender === "black" && isForbiddenForBlack(board, reply.row, reply.col)
  );
}

/**
 * 盤から決まる次の一手: 自分に五の点があれば五、相手に五の点があれば（相手の四を）
 * 止める点。どちらも無ければ null。
 */
export function forcedMove(board: BoardState, side: Color): Position | null {
  const [five] = fivePoints(board, side);
  const [block] = fivePoints(board, opponentOf(side));
  return five ?? block ?? null;
}

/**
 * 受け側（CPU）の 1 手の後。CPU の五は CPU の勝ち。CPU が攻め側の四を止めて
 * いなければ、攻め側が先に五を作るので続く。そうでなく CPU の止められない四なら、
 * CPU の勝ち。
 *
 * @param board 着手前の盤（判定中に一時的に石を置くが、戻して返す）
 */
export function judgeReply(
  board: BoardState,
  defender: Color,
  reply: Position,
): ReplyOutcome {
  const outcome = outcomeOf(board, defender, reply);
  if (outcome?.kind === "five") {
    return outcome;
  }
  const attackerFive = leavesOpponentFive(board, defender, reply);
  if (outcome && !attackerFive) {
    return outcome;
  }
  const replyIsFour = withStone(
    board,
    reply,
    defender,
    () => fivePoints(board, defender).length > 0,
  );
  return { kind: "continue", replyIsFour };
}
