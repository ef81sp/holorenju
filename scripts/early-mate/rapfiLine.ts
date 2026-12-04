/**
 * Rapfi に攻めと受けの両方を打たせて、誤着の後の局面の勝ち手順を取る
 *
 * 誤着の詰み手数（台詞の「◯ 手で詰まされちゃう」）は Rapfi の測定で、攻めは最短、
 * 受けは最も粘る手を打ったときの手数。画面の手順（ヒント・手順を見る・CPU の受け）も
 * 同じ Rapfi の読みから取り、手数と手順を揃える。自前の探索の手順は最初に見つかった
 * 勝ち筋で最短とは限らず、手数より長くなる（問 41: 手数 7 に対して手順 11）。
 *
 * 盤の判定（止められない四か）は呼び出し側が渡す。
 *
 * 手順の検査（verifyLine）は、反撃の四を止めた後も詰みが残るかを自前の探索で確かめる。
 * 自前の探索はミセ手から入る追い詰めを読めないので、ミセ手を含む Rapfi の手順を
 * 「崩れる」と誤って落とす（問 138 など）。そうした手順は `holdsAgainstCounterFours`
 * で、反撃の四をすべて Rapfi に読ませて確かめ直す。
 */
import {
  fivePoints,
  fourMoves,
  opponentOf,
} from "@/logic/cpu/coach/coachBoard";
import { unstoppableFour } from "@/logic/earlyMate/attackJudge";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";
import { checkWin } from "@/logic/renjuRules";

/** 詰みが続く長さの上限（即詰みは 11 手以内。測定の誤差を見込んで余裕を取る） */
const MAX_PLIES = 25;

/**
 * @param history 誤着の後の局面までの棋譜（攻め番）
 * @param ask 棋譜の局面で Rapfi が打つ手（無ければ null）
 * @param isMate 攻め手を打った後の棋譜で、詰み（止められない四か五）ができたか
 * @returns 攻め手から始まり、詰みを作る攻め手で終わる手順。上限までに詰まなければ null
 */
export async function rapfiWinLine(
  history: string,
  ask: (history: string) => Promise<string | null>,
  isMate: (history: string) => boolean,
  maxPlies = MAX_PLIES,
): Promise<string[] | null> {
  const line: string[] = [];
  let moves = history;
  for (let ply = 0; ply < maxPlies; ply++) {
    // 前の手を置いた局面を聞くので、逐次に聞く
    const move = await ask(moves);
    if (move === null) {
      return null;
    }
    line.push(move);
    moves = `${moves} ${move}`;
    if (ply % 2 === 0 && isMate(moves)) {
      return line;
    }
  }
  return null;
}

/**
 * 最後の手（攻め手）で、五か止められない四（止める点が相手の禁手の場合を含む）が
 * できたか。画面の詰みの終わり（attackJudge）と同じ判定。
 */
export function endsInMate(history: string): boolean {
  const { board, nextColor } = createBoardFromRecord(history);
  const attacker = opponentOf(nextColor as "black" | "white");
  const last = parseMove(history.split(" ").at(-1) ?? "");
  return (
    checkWin(board, last, attacker) ||
    unstoppableFour(board, attacker, last) !== null
  );
}

/**
 * 受け番の局面で、受け側が打てる反撃の四と、その止め（"四 止め" の形）。
 * 止められない四があれば null（攻め側の詰みは崩れている）。
 *
 * @param history 攻め手を打った後の棋譜（受け番）
 */
export function counterFourReplies(history: string): string[] | null {
  const { board, nextColor } = createBoardFromRecord(history);
  const moves = fourMoves(board, nextColor as "black" | "white");
  if (moves.some(({ four }) => four.kind === "unstoppable")) {
    return null;
  }
  return moves.flatMap(({ point, four }) =>
    four.kind === "block"
      ? [`${formatMove(point)} ${formatMove(four.block)}`]
      : [],
  );
}

/**
 * 手順の四でない攻め手ごとに、受け側の反撃の四をすべて打たせ、止めた後の局面で
 * 受け側がまだ詰まされているかを確かめる。
 *
 * 止めの手が攻め側の五になる場合は無い（そうなるなら攻め手の時点で攻め側に五の点が
 * あり、四として確かめの対象から外れている）。
 *
 * @param history 手順の最初の局面までの棋譜（攻め番）
 * @param line 攻め手から始まる手順
 * @param mateOf 棋譜の局面で、手番側から見た詰み手数（負なら手番側の負け。詰みでなければ null）
 */
export async function holdsAgainstCounterFours(
  history: string,
  line: string[],
  mateOf: (history: string) => Promise<number | null>,
): Promise<boolean> {
  for (let index = 0; index < line.length; index += 2) {
    const after = [history, ...line.slice(0, index + 1)].join(" ");
    const { board, nextColor } = createBoardFromRecord(after);
    const attacker = opponentOf(nextColor as "black" | "white");
    // 四（と五・止められない四）は相手が止めるしかなく、反撃の四を打つ暇が無い
    if (fivePoints(board, attacker).length > 0) {
      continue;
    }
    const replies = counterFourReplies(after);
    if (replies === null) {
      return false;
    }
    for (const reply of replies) {
      const mate = await mateOf(`${after} ${reply}`);
      if (mate === null || mate >= 0) {
        return false;
      }
    }
  }
  return true;
}
