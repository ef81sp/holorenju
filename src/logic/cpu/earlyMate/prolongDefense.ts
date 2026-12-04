/**
 * 受けの手を、いちばん長く粘れる手に差し替える（序盤即詰み問題の第 2 段）
 *
 * 探索が返す手順の受けは「詰みを示すのに足りる受け」で、いちばん粘る受けとは限らない。
 * たとえば攻め手がミセ手と活三を同時に作ったとき、探索は四三の点を止める受けを
 * 返すことがあるが、それだと次の棒四で終わる。活三を止めるほうが長く粘れる。
 *
 * 攻め手（四を除く）ごとに受けの候補を挙げ、受けた後の局面の勝ち手順がいちばん長い
 * ものを選ぶ。長さは、その先の受けも同じように差し替えた手順で比べる（探索が返す
 * 手順は悪い受けで早く終わることがある）。候補は、止められない四を防ぐ点（活三を
 * 止める点）と、四三の点。
 * 勝ち手順が見つからない受けは選ばない（認めた手には必ず勝ち手順が付く、を保つ）。
 * 相手が自分の四で手数を延ばす受けは候補にしない。
 */
import type { BoardState, Position } from "@/types/game";

import {
  type Color,
  fivePoints,
  opponentOf,
  withStone,
} from "../coach/coachBoard";
import { isSamePosition } from "../core/boardUtils";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import { findMiseTargets } from "../wasm/threatAdapter";

/** 連珠盤の 4 つの線の向き。 */
const AXES = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
] as const;

/** `center` を通る 4 本の線の上で、`reach` 路以内にある空点。 */
function emptyNear(
  board: BoardState,
  center: Position,
  reach: number,
): Position[] {
  const points: Position[] = [];
  for (const [dr, dc] of AXES) {
    for (let k = -reach; k <= reach; k++) {
      const row = center.row + k * dr;
      const col = center.col + k * dc;
      if (k !== 0 && board[row]?.[col] === null) {
        points.push({ row, col });
      }
    }
  }
  return points;
}

/** `color` が `point` に打つと、止められない四（五の点が 2 つ以上）になるか。 */
function makesUnstoppableFour(
  board: BoardState,
  color: Color,
  point: Position,
): boolean {
  return withStone(
    board,
    point,
    color,
    () => fivePoints(board, color).length >= 2,
  );
}

/**
 * 受けの候補: 攻め手 `move` の後、次の止められない四をすべて防ぐ点（活三を止める点）
 * と、四三の点。
 *
 * @param board `move` を置いた後の盤（一時的に石を置くが、戻して返す）
 */
export function replyCandidates(
  board: BoardState,
  attacker: Color,
  move: Position,
): Position[] {
  const defender = opponentOf(attacker);
  const near = emptyNear(board, move, 5);
  const fours = near.filter((point) =>
    makesUnstoppableFour(board, attacker, point),
  );
  const stoppers =
    fours.length === 0
      ? []
      : near.filter((point) =>
          withStone(board, point, defender, () =>
            fours.every(
              (four) =>
                isSamePosition(four, point) ||
                !makesUnstoppableFour(board, attacker, four),
            ),
          ),
        );
  const candidates = [
    ...stoppers,
    ...findMiseTargets(board, move.row, move.col, attacker),
  ];
  return candidates.filter(
    (point, index) =>
      board[point.row]?.[point.col] === null &&
      candidates.findIndex((other) => isSamePosition(other, point)) === index &&
      !(
        defender === "black" && isForbiddenForBlack(board, point.row, point.col)
      ),
  );
}

export interface ProlongContext {
  /** 攻め番の盤（一時的に石を置くが、戻して返す） */
  board: BoardState;
  attacker: Color;
  /** 局面（攻め番）の勝ち手順を探す。検査を通ったものだけを返すこと */
  findWin: (board: BoardState) => Position[] | null;
  /** これを過ぎたら、残りの受けは差し替えない（performance.now() の値） */
  deadline: number;
}

/**
 * 手順の受けを、いちばん長く粘れる手に差し替える。各候補の後の手順も再帰で
 * 差し替えてから長さを比べる（元の受けの後を先に掘るので、期限が来ると上の段の
 * 候補が試されずに残ることがある）。
 *
 * @param line 攻め手から始まる手順（攻めと受けの交互）
 */
export function prolongDefense(
  context: ProlongContext,
  line: Position[],
): Position[] {
  const { board, attacker, findWin, deadline } = context;
  const defender = opponentOf(attacker);
  const [move, reply, ...rest] = line;
  if (!move || !reply || rest.length === 0) {
    return line;
  }
  return withStone(board, move, attacker, () => {
    // 受けの後の手順は、その先の受けも差し替えてから長さを比べる（探索が返す手順は
    // 悪い受けで早く終わることがあり、そのままの長さでは粘り方を比べられない）
    const prolongAfter = (candidate: Position, win: Position[]): Position[] =>
      withStone(board, candidate, defender, () => prolongDefense(context, win));
    let best = { reply, tail: prolongAfter(reply, rest) };
    // 四は止める点が決まっているので、差し替えない
    if (fivePoints(board, attacker).length === 0) {
      for (const candidate of replyCandidates(board, attacker, move)) {
        if (performance.now() >= deadline) {
          break;
        }
        if (!isSamePosition(candidate, reply)) {
          const win = withStone(board, candidate, defender, () =>
            findWin(board),
          );
          const tail = win && prolongAfter(candidate, win);
          if (tail && tail.length > best.tail.length) {
            best = { reply: candidate, tail };
          }
        }
      }
    }
    return [move, best.reply, ...best.tail];
  });
}
