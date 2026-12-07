/**
 * 勝ち手順の検査: 相手の反撃の四で崩れないか
 *
 * 探索が返した手順（攻めと受けの交互）を、認める前に必ず通す。規則はここ 1 か所。
 *
 * Zig の追い詰めも反撃の四への耐性を見ているが、通常の側には「反撃の四の石が手順の
 * 点を埋める場合を飛ばす」穴がある（zig/src/vct.zig の checkSequenceBreaksByCF）。
 * 指導対局が `isBrokenByCounterFour` を足したのと同じ理由で、ここでは手順の中の
 * 三（四でない攻め手）すべてに同じ検査を掛ける。四は相手が止めるしかないので、
 * 検査は要らない。
 *
 * あわせて、手順を並べながら次の 2 つを確かめる。初手を指定した四追いの探索
 * （zig/src/vcf.zig の findVCFSequenceFromFirstMove）は、初手の四を止めた石が
 * 相手の四や五になる場合を見ないため。
 * - 攻め手（五を除く）の後に、相手の五の点が残っていない
 * - 受けの手が五にならない
 */
import type { BoardState, Position } from "@/types/game";

import { checkWin } from "@/logic/renjuRules";

import type { CounterFourSearchLimits } from "../coach/coachEvalLimits";
import type { WasmSearchEngine } from "../wasm/searchEngine";

import {
  type Color,
  fivePoints,
  opponentOf,
  withStone,
} from "../coach/coachBoard";
import { isBrokenByCounterFour } from "../coach/coachCounterFour";

/**
 * 手順を盤に並べながら、盤だけで決まる形を確かめ、四でない攻め手ごとに `isSafe` を呼ぶ。
 *
 * @param isSafe 四でない攻め手（置く前の盤）が、反撃の四で崩れないか
 */
function walkLine(
  board: BoardState,
  attacker: Color,
  line: Position[],
  isSafe: (move: Position) => boolean,
): boolean {
  const defender = opponentOf(attacker);

  const check = (index: number): boolean => {
    const move = line[index];
    if (!move) {
      return true;
    }
    if (index % 2 === 1) {
      // 受けの手。五になるなら、この手順は負けている
      return withStone(
        board,
        move,
        defender,
        () => !checkWin(board, move, defender) && check(index + 1),
      );
    }
    // 攻め手。五ならそこで勝ち
    const state = withStone(board, move, attacker, () => {
      if (checkWin(board, move, attacker)) {
        return "five";
      }
      // 相手の五の点を残す手は、次に五を作られる（相手の四を止めていない）
      if (fivePoints(board, defender).length > 0) {
        return "leavesFour";
      }
      return fivePoints(board, attacker).length > 0 ? "four" : "three";
    });
    if (state === "five") {
      return true;
    }
    if (state === "leavesFour") {
      return false;
    }
    // 四なら相手は止めるしかない。三（四でない手）には、相手が反撃の四を打つ暇がある
    if (state === "three" && !isSafe(move)) {
      return false;
    }
    return withStone(board, move, attacker, () => check(index + 1));
  };
  return check(0);
}

/**
 * @param board 手順の最初の局面（攻め番。検査中に一時的に石を置くが、戻して返す）
 * @param line 攻め手から始まる手順
 * @param budgetMs 検査全体の予算。使い切ったら「確かめ切れない」として false
 * @param searchLimits 反撃の四 1 つごとの内側の探索の上限（無ければ指導対局と同じ値）
 * @returns 手順のどの三も反撃の四で崩れないと確かめられたら true
 */
export function verifyLine(
  board: BoardState,
  attacker: Color,
  line: Position[],
  engine: WasmSearchEngine,
  budgetMs: number,
  searchLimits?: CounterFourSearchLimits,
): boolean {
  const deadline = performance.now() + budgetMs;
  return walkLine(board, attacker, line, (move) => {
    const remaining = deadline - performance.now();
    return (
      remaining > 0 &&
      !isBrokenByCounterFour(
        board,
        move,
        attacker,
        engine,
        remaining,
        searchLimits,
      )
    );
  });
}

/**
 * 形の検査だけ（反撃の四は見ない）: 攻め手の後に相手の五の点が残らず、受けの手が
 * 五にならない。反撃の四を別の方法で確かめる手順（問題データの焼き込みで Rapfi に
 * 確かめさせるもの）に使う。
 *
 * @param board 手順の最初の局面（攻め番。検査中に一時的に石を置くが、戻して返す）
 */
export function isWellFormedLine(
  board: BoardState,
  attacker: Color,
  line: Position[],
): boolean {
  return walkLine(board, attacker, line, () => true);
}
