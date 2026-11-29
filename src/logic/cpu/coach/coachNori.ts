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
 * - 止めた石が四になり、受ける点が自分（黒）の禁手: そのまま負け
 * - 止めた石で、相手に次の止められない四の狙い（活三の達四、四四）ができる:
 *   自分に四を作る手が無ければ、その狙いを消す手を打つしかない。その手をすべて
 *   調べ、どれを打っても相手の詰みが見つかるときだけ負けとする。四を作る手がある
 *   ときは、四で先手を取る受けがありうるので扱わない。止める前からあった狙いは
 *   扱わない（四を打ったせいではない）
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
import { checkForcedLoss, hasOwnFour } from "../review/forcedLossCheck";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import { detectOpponentThreats } from "../wasm/threatAdapter";
import {
  type Color,
  emptyPoints,
  fivePoints,
  fourBlock,
  opponentOf,
  withStone,
  withoutStone,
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
  // 相手が次に打てば止められない四になる点（活三の達四の点、四四の点）。
  const winningPoints = (): Position[] =>
    playablePoints(board, opponent).filter((point) =>
      makesUnstoppableFour(board, point, opponent),
    );
  const winning = winningPoints();
  if (winning.length === 0) {
    return null;
  }
  // 止めた石が作った狙いだけを扱う。止める前からあった活三は、四を打ったせいでは
  // ない（受けなかったことは、次の手で通常の allowedLoss として指摘する）。
  const before = withoutStone(board, block, winningPoints);
  if (winning.every((point) => before.some((b) => isSamePosition(b, point)))) {
    return null;
  }
  // 形は確かめられたものだけを言う。活三が増えていれば活三。そうでなければ、
  // 新しい狙いの点に五の点が 2 つできる（四四）ことを確かめる。どちらでもない形
  // （止める点が禁手になる四など）は、説明を言い切れないので扱わない。
  const openThreesAfter = detectOpponentThreats(board, opponent).openThrees;
  const openThreesBefore = withoutStone(
    board,
    block,
    () => detectOpponentThreats(board, opponent).openThrees,
  );
  const isNew = (point: Position): boolean =>
    !before.some((b) => isSamePosition(b, point));
  const makesTwoFives = (point: Position): boolean =>
    withStone(
      board,
      point,
      opponent,
      () => fivePoints(board, opponent).length > 1,
    );
  const madeOpenThree = openThreesAfter.length > openThreesBefore.length;
  const madeDoubleFour =
    opponent === "white" &&
    winning.some((point) => isNew(point) && makesTwoFives(point));
  if (!madeOpenThree && !madeDoubleFour) {
    return null;
  }
  const shape = madeOpenThree ? "three" : "double-four";
  const own = playablePoints(board, color);
  // 四を作る手があると、四で先手を取ってから受ける手順がありうる。
  if (
    own.some((point) =>
      withStone(board, point, color, () => fivePoints(board, color).length > 0),
    )
  ) {
    return null;
  }
  // 狙いをすべて消す手。達四の点と同じ線の上とは限らない（自分が黒のとき、相手の
  // 四を止める点が禁手で「止められない」形は、離れた石で禁手を解いて受けられる）ので、
  // 打てる点をすべて調べる。
  const replies = own.filter((reply) =>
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
      nori: { block, reply, shape },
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
 * @returns 手順は [止める手, 自分の受け, 相手の攻め, …]（受ける点が禁手の形は、
 *   止める手だけ）。該当しなければ null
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
    // 手順 4 の探索が走らない条件（`checkCandidateForcedLoss` の L1 ガード）と同じ
    // 判定で入る。両方が重い探索をすることは無い（最悪の見積りの前提）。
    if (!hasOwnFour(board, color)) {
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
        shape: "four" | "open-four" | "forbidden",
      ): CoachOpponentWin => ({
        type,
        sequence: shape === "forbidden" ? [block] : [block, reply, ...tail],
        immediateFive: false,
        openFour: false,
        nori: { block, reply, shape },
      });
      if (second) {
        return found([second], "vcf", "open-four"); // 片方を止めても五
      }
      if (fourBlock(board, opponent).kind !== "block") {
        return found([], "vcf", "forbidden"); // 受ける点が自分（黒）の禁手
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
