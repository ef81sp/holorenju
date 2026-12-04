/**
 * 第 2 段（詰み）の判定
 *
 * 攻め側（利用者）の 1 手を認めるかどうかを決める。
 *
 * **詰みの完了は、止められない四（棒四・四四）ができたとき。** 五を作るところまでは
 * 打たせない（ボス指示 2026-12-03）。止められない四ができれば、相手がどう受けても
 * 次に五ができる。
 *
 * 設計の要は「認めた手には必ず検査済みの手順が付いていること」。受けの応手も、
 * その後の局面の勝ち手順も、その手順から取る。だから受けを別に探す処理も、認めた後で
 * 詰みが消える状態も無い（docs/plans/early-mate-problems-2026-12-02.md「探索」）。
 *
 * 誤った「詰みが続く」は、誤った「詰みが見つからない」より害が大きい。疑わしい
 * ものは認めない側（`notFound`）に倒す。
 *
 * 探索は口（`EarlyMateSearcher`）を引数で受ける。五・禁手・止められない四・手の
 * 分類は盤だけで決まるので、探索を待たずに返る。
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

/**
 * 止められない四の種類。
 * - straightFour: 棒四（1 本の線の上に、五の点が両側に 2 つ）
 * - doubleFour: 四四（五の点が 2 つ以上で、棒四でないもの）
 * - forbiddenBlock: 五の点は 1 つだが、止める点が相手（黒）の禁手
 */
export type UnstoppableFour = "straightFour" | "doubleFour" | "forbiddenBlock";

export type AttackJudgement =
  /** 禁手。打たせない */
  | { kind: "forbidden" }
  /** 五ができた。終了（止められない四で終えるので、ふつうはここまで来ない） */
  | { kind: "five" }
  /** 止められない四ができた。終了 */
  | { kind: "mate"; by: UnstoppableFour }
  /** 相手の四が止まっていない。打たせない */
  | { kind: "fourNotBlocked" }
  /** 詰みが見つからない。打たせない */
  | { kind: "notFound" }
  /**
   * 認める。reply = 受けの応手、nextLine = 受けの後の局面の勝ち手順（攻め手から
   * 始まる、攻めと受けの交互。1 手以上ある）
   */
  | { kind: "accepted"; reply: Position; nextLine: Position[] };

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

/** 連珠盤の 4 つの線の向き。 */
const AXES = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
] as const;

/**
 * 着手後の盤で、攻め側の四が止められないか。止められなければ、その種類を返す。
 * 問題データの手順の焼き込み（scripts/early-mate/bakeLines.ts）も、詰みの終わりを
 * これで決める。
 *
 * @param board `move` を置いた後の盤
 */
export function unstoppableFour(
  board: BoardState,
  attacker: Color,
  move: Position,
): UnstoppableFour | null {
  const fives = fivePoints(board, attacker);
  const [first, second] = fives;
  if (!first) {
    return null;
  }
  if (!second) {
    return opponentOf(attacker) === "black" &&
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
 * 勝ち手順の初手になりうる手か: 四、三、ミセ手（次に四三を狙う手。両ミセを含む）。
 *
 * どの探索も、これ以外の手を勝ち手順の初手として返さない。当てはまらない手は、
 * 探索せずに「詰み筋が見えない」とできる。焼き込んだ手順（Rapfi の読み）にはこれ以外の
 * 手（相手の四の止めなど）も入るが、判定は手元の手順の手をこの判定より先に認める。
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

/**
 * 手順から、受けと、受けの後の勝ち手順を取る。
 *
 * 止められない四で終わる手順は、最後の手が判定の手順 1 で `mate` になる。ここに
 * 来るのは、受けと続きのある手順だけ。そうでない手順は認めない。
 */
function fromLine(line: Position[]): AttackJudgement {
  const [, reply, ...rest] = line;
  return reply && rest.length > 0
    ? { kind: "accepted", reply, nextLine: rest }
    : { kind: "notFound" };
}

export async function judgeAttack(
  input: AttackInput,
  searcher: EarlyMateSearcher,
): Promise<AttackJudgement> {
  const { board, attacker, history, move, line } = input;
  const defender = opponentOf(attacker);

  // 1. 盤だけで決まるもの。五は禁手に優先する
  if (withStone(board, move, attacker, () => checkWin(board, move, attacker))) {
    return { kind: "five" };
  }
  if (attacker === "black" && isForbiddenForBlack(board, move.row, move.col)) {
    return { kind: "forbidden" };
  }
  const placed = withStone(board, move, attacker, () => ({
    // 着手の後に相手の五の点が残っていれば、次に五を作られる。五の点が 2 つある
    // とき（棒四・四四）は、1 つを止めても残る
    leavesFour: fivePoints(board, defender).length > 0,
    unstoppable: unstoppableFour(board, attacker, move),
  }));
  if (placed.leavesFour) {
    return { kind: "fourNotBlocked" };
  }
  // 止められない四ができたら、そこで詰み（手順を探すまでもない）
  if (placed.unstoppable) {
    return { kind: "mate", by: placed.unstoppable };
  }

  // 2. 手元の手順の初手なら、その手順を使う（探索しない）
  const [first] = line;
  if (first && isSamePosition(first, move)) {
    return fromLine(line);
  }

  // 3. 四・三・ミセ手のどれでもない手は、どの探索も勝ち手順の初手として返さない
  //    （手元の手順の手は、この形でなくても手順 2 で認めてある）
  if (!isAttackCandidate(board, attacker, move)) {
    return { kind: "notFound" };
  }
  const found = await searcher.findWinFrom(history, move);
  const [foundFirst] = found ?? [];
  if (!found || !foundFirst || !isSamePosition(foundFirst, move)) {
    return { kind: "notFound" };
  }
  return fromLine(found);
}
