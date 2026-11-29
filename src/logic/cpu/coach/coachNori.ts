/**
 * ノリ手で生じる相手の詰みの検出（docs/coach-mode/08 §3.3）
 *
 * 実手が四のとき、相手は五の点に止めるしかない。その止めた石が相手の四になる
 * （ノリ手）と、今度は自分が止めさせられ、相手に手番が渡る。そこに相手の詰みが
 * あれば、実手の四が負けを呼んだことになる。
 *
 * 実手の直後の盤では「自分の四が残っているので相手は止めるしかない」として相手の
 * 詰みを調べない（`checkCandidateForcedLoss` の L1 ガード）ので、ここで続きを読む。
 *
 * 詰みと言い切れる形だけを読む:
 *
 * - 止めた石が四になる: 受ける点も 1 つに決まる。受けた後の相手の詰みを探す
 * - 止めた石が止められない四（達四・四四）になる: そのまま負け
 * - 止めた石が活三になる（次に達四）: 自分に四を作る手が無ければ、達四を消す手を
 *   打つしかない。その手をすべて調べ、どれを打っても相手の詰みが見つかるときだけ
 *   負けとする。四を作る手があるときは、四で先手を取る受けがありうるので扱わない
 *
 * 止めた石が三にも四にもならない形（ミセ手・追い詰めの種になるだけ）は、自分に
 * 自由な 1 手が残り、すべての手を調べないと詰みと言えないので扱わない。
 */

import type { CoachOpponentWin } from "@/types/coach";
import type { BoardState, Position } from "@/types/game";

import { checkWin } from "@/logic/renjuRules";

import type { WasmSearchEngine } from "../wasm/searchEngine";

import { isSamePosition } from "../core/boardUtils";
import { findImmediateWin } from "../core/immediateWin";
import { checkForcedLoss } from "../review/forcedLossCheck";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import {
  type Color,
  emptyPoints,
  fivePoints,
  fourBlock,
  opponentOf,
  withStone,
} from "./coachBoard";
import {
  COACH_NORI_BUDGET_MS,
  COACH_NORI_MAX_REPLIES,
  noriCheckOptionsFor,
} from "./coachEvalLimits";

/** `color` が打てる空点（黒は禁手を除く）。 */
function playablePoints(board: BoardState, color: Color): Position[] {
  return emptyPoints(board).filter(
    (point) =>
      color !== "black" || !isForbiddenForBlack(board, point.row, point.col),
  );
}

/** `point` に打つと `color` の止められない四（達四・四四）になるか。 */
function makesUnstoppableFour(
  board: BoardState,
  point: Position,
  color: Color,
): boolean {
  return withStone(
    board,
    point,
    color,
    () =>
      !checkWin(board, point, color) &&
      fourBlock(board, color).kind === "unstoppable",
  );
}

/** 2 点が同じ線（縦・横・斜め）の上で `distance` 路以内にあるか。 */
function onSameLineWithin(a: Position, b: Position, distance: number): boolean {
  const dRow = Math.abs(a.row - b.row);
  const dCol = Math.abs(a.col - b.col);
  return (
    (dRow === 0 || dCol === 0 || dRow === dCol) &&
    Math.max(dRow, dCol) <= distance
  );
}

/**
 * 止めた石が相手の活三になった盤（自分の手番）で、自分がどう打っても負けるか。
 *
 * @param board 実手と止めた石を置いた盤面
 * @param stoneCount その盤の石数
 */
function threeNoriLoss(
  board: BoardState,
  color: Color,
  block: Position,
  stoneCount: number,
  engine: WasmSearchEngine,
  budgetMs: number,
): CoachOpponentWin | null {
  const opponent = opponentOf(color);
  // 相手が次に打てば止められない四になる点。活三なら 1〜2 点ある。
  const winning = playablePoints(board, opponent).filter((point) =>
    makesUnstoppableFour(board, point, opponent),
  );
  if (winning.length === 0) {
    return null;
  }
  const own = playablePoints(board, color);
  // 四を作る手があると、四で先手を取ってから受ける手順がありうる。
  if (
    own.some((point) =>
      withStone(board, point, color, () => fivePoints(board, color).length > 0),
    )
  ) {
    return null;
  }
  // 達四をすべて消す手。消せるのは、達四の点と同じ線の上の近い点だけ。
  const replies = own.filter(
    (reply) =>
      winning.some((point) => onSameLineWithin(reply, point, 5)) &&
      withStone(board, reply, color, () =>
        winning.every(
          (point) =>
            isSamePosition(point, reply) ||
            !makesUnstoppableFour(board, point, opponent),
        ),
      ),
  );
  if (replies.length > COACH_NORI_MAX_REPLIES) {
    return null;
  }
  // 消す手が無ければ（活三が 2 つなど）、片方を止めた後の手順を見せる。
  const tries = replies.length > 0 ? replies : winning.slice(0, 1);
  const options = noriCheckOptionsFor(budgetMs / Math.max(1, tries.length));
  let shown: CoachOpponentWin | null = null;
  for (const reply of tries) {
    const loss = withStone(board, reply, color, () =>
      checkForcedLoss(board, opponent, stoneCount + 1, engine, options),
    );
    if (!loss) {
      return null; // この受けで相手の詰みが見つからない（受かるか、読み切れない）
    }
    shown ??= {
      type: loss.type,
      sequence: [block, reply, ...loss.sequence],
      immediateFive: false,
      openFour: false,
      nori: { block, reply, shape: "three" },
    };
  }
  return shown;
}

/**
 * 実手の四を止めた石が相手の四になり、そこから相手の詰みが生じるか。
 *
 * @param board 着手前の盤面（探索中に一時的に石を置くが、戻して返す）
 * @param stoneCount 着手前の石数
 * @param budgetMs 相手の詰みの探索に使う時間（合計）
 * @returns 手順は [止める手, 自分の受け, 相手の攻め, …]。該当しなければ null
 */
export function findNoriLoss(
  board: BoardState,
  color: Color,
  played: Position,
  stoneCount: number,
  engine: WasmSearchEngine,
  budgetMs = COACH_NORI_BUDGET_MS,
): CoachOpponentWin | null {
  const opponent = opponentOf(color);
  return withStone(board, played, color, () => {
    if (checkWin(board, played, color) || findImmediateWin(board, opponent)) {
      return null;
    }
    const own = fourBlock(board, color);
    if (own.kind !== "block") {
      return null; // 四でない、または相手が止められない
    }
    const { block } = own;
    return withStone(board, block, opponent, () => {
      const [reply, second] = fivePoints(board, opponent);
      if (!reply) {
        return threeNoriLoss(
          board,
          color,
          block,
          stoneCount + 2,
          engine,
          budgetMs,
        );
      }
      const found = (
        tail: Position[],
        type: CoachOpponentWin["type"],
        shape: "four" | "open-four",
      ): CoachOpponentWin => ({
        type,
        sequence: [block, reply, ...tail],
        immediateFive: false,
        openFour: false,
        nori: { block, reply, shape },
      });
      if (second) {
        return found([second], "vcf", "open-four"); // 片方を止めても五
      }
      if (fourBlock(board, opponent).kind !== "block") {
        // 受ける点が自分（黒）の禁手。相手の勝ちだが、見せる受けの手が無いので扱わない。
        return null;
      }
      return withStone(board, reply, color, () => {
        // 受けた石が自分の五・四になるなら、まだ自分の攻めが続く。
        if (
          checkWin(board, reply, color) ||
          fivePoints(board, color).length > 0
        ) {
          return null;
        }
        const loss = checkForcedLoss(
          board,
          opponent,
          stoneCount + 3,
          engine,
          noriCheckOptionsFor(budgetMs),
        );
        return loss ? found(loss.sequence, loss.type, "four") : null;
      });
    });
  });
}
