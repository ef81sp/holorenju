/**
 * 第 1 段（受け）の判定
 *
 * 問題データに照らすだけの純粋関数。禁手かどうかは盤の判定が要るので、
 * 呼び出し側が `forbiddenAdapter` で求めて渡す。
 */
import type { EarlyMateMistake, EarlyMateProblem } from "@/types/earlyMate";

export type DefenseVerdict =
  /** 正着。mate は打った後の詰み手数（見つかっていなければ null） */
  | { kind: "right"; mate: number | null; natsu: boolean }
  /** 出題する誤着 */
  | { kind: "mistake"; mistake: EarlyMateMistake }
  /** 出題しないが負ける止め手 */
  | { kind: "losing"; mate: number | null }
  /** 禁手（答えにしない。選び直し） */
  | { kind: "forbidden" }
  /** 活三を止める手ではない（自分の四を先に打つ手もここに入る） */
  | { kind: "notStopped" };

/** 答えとして確定する判定（禁手は選び直しなので含まない）。 */
export type AnswerVerdict = Exclude<DefenseVerdict, { kind: "forbidden" }>;

/**
 * @param move 選んだ手（"H8" 形式）
 * @param isForbidden その手が受ける側（黒）の禁手か
 */
export function judgeDefense(
  problem: EarlyMateProblem,
  move: string,
  isForbidden: boolean,
): DefenseVerdict {
  if (isForbidden) {
    return { kind: "forbidden" };
  }
  if (problem.right.includes(move)) {
    return {
      kind: "right",
      mate: problem.rightMate[move] ?? null,
      natsu: problem.rightNatsu.includes(move),
    };
  }
  const mistake = problem.mistakes.find((m) => m.move === move);
  if (mistake) {
    return { kind: "mistake", mistake };
  }
  const losing = problem.losing.find((m) => m.move === move);
  if (losing) {
    return { kind: "losing", mate: losing.mate };
  }
  return { kind: "notStopped" };
}
