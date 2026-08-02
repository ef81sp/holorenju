/**
 * 好手の称賛判定（純関数）
 *
 * 指導は指摘だけでなく、良い手を打てたときに褒める。ただし毎手褒めると
 * 「褒められた」ことの意味が薄れるので、**選ぶ価値のあった局面で最善手を
 * 打てたとき**に絞る。
 *
 * 判定は介入と同じく `reviewLogic` を通した補正済み `EvaluatedMove` から行い、
 * 追加の探索はしない。
 */

import type { BoardState, Position } from "@/types/game";
import type { EvaluatedMove, ForcedWinType } from "@/types/review";

import { shapeOf } from "./coachAttackFlow";

/**
 * 2位候補との差がこの値未満なら褒めない。
 *
 * どの手を選んでも大差ない局面で「いい手だね」と言うと、何が良かったのか
 * 伝わらないうえ褒め言葉が安くなる。介入しきい値（inaccuracy 帯 150）と
 * 同じ値にして、「指摘するに値する差」＝「褒めるに値する差」で揃える。
 */
const PRAISE_MARGIN = 150;

/** 称賛の理由。文言の出し分けに使う。 */
export type CoachPraise =
  | { kind: "bestMove"; shape?: string }
  | { kind: "forcedWin"; winType: ForcedWinType; shape?: string };

function isSamePosition(
  a: { row: number; col: number },
  b: { row: number; col: number },
): boolean {
  return a.row === b.row && a.col === b.col;
}

/**
 * 褒めるべき手かどうかを判定する。褒めないときは null。
 */
export function decidePraise(move: EvaluatedMove): CoachPraise | null {
  // 受けを強いられた手・定石ブックなぞりは「選べた」とは言えない。
  if (move.quality === "forcedReply" || move.isBookMove) {
    return null;
  }
  if (!isSamePosition(move.position, move.bestMove)) {
    return null;
  }

  // 詰み筋に入る手は、他の候補と僅差でも価値が明確なので必ず褒める。
  if (move.forcedWinType) {
    return { kind: "forcedWin", winType: move.forcedWinType };
  }

  // 2位との差で「選ぶ価値のあった局面か」を見る。候補が1つなら選択の余地なし。
  const runnerUp = move.candidates.find(
    (c) => !isSamePosition(c.position, move.bestMove),
  );
  if (!runnerUp) {
    return null;
  }
  if (move.bestScore - runnerUp.searchScore < PRAISE_MARGIN) {
    return null;
  }
  return { kind: "bestMove" };
}

/**
 * 好手が作った形を連珠用語で返す（称賛セリフで名指しするため。呼び出し側は
 * 着手前の盤面を渡す）。
 *
 * 単独の止め四は連珠では受けられて終わる悪癖の代表なので、理由として褒めない
 * （`coachDialogues` の攻め語彙で単独の四を攻めとして語らないのと同じ判断。
 * `OFFENSIVE_CATEGORY_TERM` 参照）。
 */
export function praiseShape(
  boardBeforeMove: BoardState,
  position: Position,
  color: "black" | "white",
): string | undefined {
  const shape = shapeOf(boardBeforeMove, position, color);
  return shape && shape !== "四" ? shape : undefined;
}
