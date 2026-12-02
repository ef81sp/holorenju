/**
 * 第 2 段（詰み）の判定
 *
 * 攻め側（利用者）の 1 手を認めるかどうかを決める。設計の要は「認めた手には必ず
 * 検査済みの手順が付いていること」。受けの応手も、その後の局面の勝ち手順も、その
 * 手順から取る。だから受けを別に探す処理も、認めた後で詰みが消える状態も無い
 * （docs/plans/early-mate-problems-2026-12-02.md「探索」）。
 *
 * 誤った「詰みが続く」は、誤った「詰みが見つからない」より害が大きい。疑わしい
 * ものは認めない側（`notFound`）に倒す。
 *
 * 探索は口（`EarlyMateSearcher`）を引数で受ける。五・禁手・四と三の分類は盤だけで
 * 決まるので、探索を待たずに返る。
 */
import type { EarlyMateSearcher } from "@/types/earlyMate";
import type { BoardState, Position } from "@/types/game";

import {
  type Color,
  fivePoints,
  opponentOf,
  withStone,
} from "@/logic/cpu/coach/coachBoard";
import { isSamePosition } from "@/logic/cpu/core/boardUtils";
import { isForbiddenForBlack } from "@/logic/cpu/wasm/forbiddenAdapter";
import {
  classifyThreat,
  findMiseTargets,
} from "@/logic/cpu/wasm/threatAdapter";
import { checkWin } from "@/logic/renjuRules";

export type AttackJudgement =
  /** 禁手。打たせない */
  | { kind: "forbidden" }
  /** 五ができた。終了 */
  | { kind: "five" }
  /** 相手の四が止まっていない。打たせない */
  | { kind: "fourNotBlocked" }
  /** 詰みが見つからない。打たせない */
  | { kind: "notFound" }
  /**
   * 認める。reply = 受けの応手、nextLine = 受けの後の局面の勝ち手順（攻め手から
   * 始まる、攻めと受けの交互。1 手以上ある）
   */
  | { kind: "accepted"; reply: Position; nextLine: Position[] }
  /** 認める。受けが無い（五の点を止める手が禁手）ので、そこで終了 */
  | { kind: "mate" };

export interface AttackInput {
  /** 着手前の盤（攻め番。判定中に一時的に石を置くが、戻して返す） */
  board: BoardState;
  attacker: Color;
  /** この局面までの棋譜 */
  history: string;
  move: Position;
  /** この局面の勝ち手順（攻め手から始まる。攻めと受けの交互） */
  line: Position[];
}

/**
 * 勝ち手順の初手になりうる手か: 四、三、ミセ手（次に四三を狙う手。両ミセを含む）。
 *
 * どの探索も、これ以外の手を勝ち手順の初手として返さない。当てはまらない手は、
 * 探索せずに「詰みを確かめられない」とできる。
 *
 * @param board 着手前の盤（判定中に一時的に石を置くが、戻して返す）
 */
export function isAttackCandidate(
  board: BoardState,
  attacker: Color,
  move: Position,
): boolean {
  return withStone(board, move, attacker, () => {
    const threat = classifyThreat(board, move.row, move.col, attacker);
    return (
      threat.createsFour ||
      threat.createsOpenThree ||
      findMiseTargets(board, move.row, move.col, attacker).length > 0
    );
  });
}

/** 手順から、受けと、受けの後の勝ち手順を取る。 */
function fromLine(
  board: BoardState,
  attacker: Color,
  line: Position[],
): AttackJudgement {
  const [move, reply, ...rest] = line;
  if (!move) {
    return { kind: "notFound" };
  }
  const defender = opponentOf(attacker);
  return withStone(board, move, attacker, () => {
    if (reply) {
      if (rest.length > 0) {
        return { kind: "accepted", reply, nextLine: rest };
      }
      // 手順が受けで終わっている。受けの後に五の点が無ければ認めない
      const fives = withStone(board, reply, defender, () =>
        fivePoints(board, attacker),
      );
      const [five] = fives;
      return five
        ? { kind: "accepted", reply, nextLine: [five] }
        : { kind: "notFound" };
    }
    // 手順が 1 手 = 止められない四。受けは五の点の 1 つ、続きは残りの五の点
    const fives = fivePoints(board, attacker);
    if (fives.length === 0) {
      return { kind: "notFound" };
    }
    const block = fives.find(
      (point) =>
        !(
          defender === "black" &&
          isForbiddenForBlack(board, point.row, point.col)
        ),
    );
    if (!block) {
      return { kind: "mate" };
    }
    const other = fives.find((point) => !isSamePosition(point, block));
    return other
      ? { kind: "accepted", reply: block, nextLine: [other] }
      : { kind: "notFound" };
  });
}

export async function judgeAttack(
  input: AttackInput,
  searcher: EarlyMateSearcher,
): Promise<AttackJudgement> {
  const { board, attacker, history, move, line } = input;
  const defender = opponentOf(attacker);

  // 1. 五・禁手・相手の四（五は禁手に優先する）
  if (withStone(board, move, attacker, () => checkWin(board, move, attacker))) {
    return { kind: "five" };
  }
  if (attacker === "black" && isForbiddenForBlack(board, move.row, move.col)) {
    return { kind: "forbidden" };
  }
  // 着手の後に相手の五の点が残っていれば、次に五を作られる。五の点が 2 つあるとき
  // （達四・四四）は、1 つを止めても残る
  const leavesFour = withStone(
    board,
    move,
    attacker,
    () => fivePoints(board, defender).length > 0,
  );
  if (leavesFour) {
    return { kind: "fourNotBlocked" };
  }

  // 2. 手元の手順の初手なら、その手順を使う（探索しない）
  const [first] = line;
  if (first && isSamePosition(first, move)) {
    return fromLine(board, attacker, line);
  }

  // 3. 四・三・ミセ手のどれでもない手は、どの探索も勝ち手順の初手として返さない
  if (!isAttackCandidate(board, attacker, move)) {
    return { kind: "notFound" };
  }
  const found = await searcher.findWinFrom(history, move);
  const [foundFirst] = found ?? [];
  if (!found || !foundFirst || !isSamePosition(foundFirst, move)) {
    return { kind: "notFound" };
  }
  return fromLine(board, attacker, found);
}
