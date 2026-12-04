/**
 * 序盤即詰み問題のフブキの台詞と問題文
 *
 * 台詞はコンポーネントに埋めず、ここに集める。
 *
 * - 用語は確立した連珠用語だけを使う（内部名は出さない）
 * - 第 1 段の答え合わせは、正解かどうかを最初に言う（ボス指示 2026-12-03）。
 *   それ以上の称賛や、成績の集計（誤り n 回など）は言わない
 * - 誤着の詰み手数は「◯ 手で詰まされちゃう」と具体的に言う（ボス指示 2026-12-03）。
 *   数字は、止められない四（棒四・四四）ができるまでの手数。正着の詰みは「◯ 手ほど」、正着の詰みなしは
 *   「即詰みは無い」と言う（確かめた範囲を超えて言い切らない）
 */
import type { EarlyMateMistake, EarlyMateProblem } from "@/types/earlyMate";

import type { SessionPhase } from "./earlyMateSession";
import type { DefenseVerdict } from "./judgeDefense";
import type { AttackJudgement, UnstoppableFour } from "./mateJudge";

import {
  attackSideOf,
  defenseSideOf,
  isShortestMate,
} from "./earlyMateProblem";

/** フブキの表情（指導対局の台詞と同じ ID を使う）。 */
const EMOTION = {
  /** 指摘（思案） */
  think: 1,
  /** 提示（明るい） */
  present: 19,
  /** 承認（喜び） */
  approve: 26,
} as const;

/** 答え合わせの最初に言う、正解かどうか。 */
const RIGHT = "正解！";
const WRONG = "不正解だよ。";

export interface GuideLine {
  text: string;
  emotion: (typeof EMOTION)[keyof typeof EMOTION];
}

const SIDE_NAME = { black: "黒", white: "白" } as const;

/** 正着と、それを打った場合の言い方（「G9 なら即詰みは無いよ」）。 */
function rightAdvice(problem: EarlyMateProblem): string {
  const [right] = problem.right;
  if (!right) {
    return "";
  }
  const natsu = problem.rightNatsu.includes(right) ? "（夏止め）" : "";
  return problem.rightMate[right] === null
    ? `${right}${natsu}なら即詰みは無いよ`
    : `${right}${natsu}なら即詰みは避けられるよ`;
}

/** 手の表記の後に助詞が続くとき、読みやすいよう空白を挟む（夏止めの括弧の後は挟まない）。 */
function spaced(text: string): string {
  return text.replace(/([A-O]\d{1,2})(なら|でも|だと|は|も|と)/g, "$1 $2");
}

/** いちばん短い誤着と、その言い方（「G13 だと 9 手で詰まされちゃう」）。 */
function mistakeWarning(problem: EarlyMateProblem): string {
  const [mistake] = problem.mistakes;
  return mistake
    ? `${mistake.move}だと ${mistake.mate} 手で詰まされちゃう`
    : "";
}

/** 問題を読み込んでいる間。 */
export function loadingLine(): GuideLine {
  return {
    text: "問題を用意しているよ。ちょっと待ってね",
    emotion: EMOTION.present,
  };
}

/** 問題を読み込めなかった。 */
export function loadFailedLine(): GuideLine {
  return {
    text: "問題を読み込めなかったよ。画面を開き直してみてね",
    emotion: EMOTION.think,
  };
}

/** 第 1 段の出題。 */
export function defensePrompt(): GuideLine {
  return { text: "相手の活三を止める手を選んでね", emotion: EMOTION.present };
}

/** 第 1 段の答え合わせ。 */
export function defenseFeedback(
  problem: EarlyMateProblem,
  move: string,
  verdict: DefenseVerdict,
): GuideLine {
  switch (verdict.kind) {
    case "forbidden":
      return { text: "そこは禁手で打てないよ", emotion: EMOTION.think };
    case "right": {
      const natsu = verdict.natsu ? "（夏止め）" : "";
      const head =
        verdict.mate === null
          ? `${move}${natsu}なら即詰みは無いよ`
          : `${move}${natsu}でも ${verdict.mate} 手ほどで詰むけど、即詰みは避けられるよ`;
      return {
        text: spaced(`${RIGHT}${head}。${mistakeWarning(problem)}`),
        emotion: EMOTION.approve,
      };
    }
    case "mistake":
      return {
        text: spaced(
          `${WRONG}${move}は ${verdict.mistake.mate} 手で詰まされちゃう。${rightAdvice(problem)}`,
        ),
        emotion: EMOTION.think,
      };
    case "losing":
      return {
        text: spaced(
          `${WRONG}${move}も詰まされちゃう。${rightAdvice(problem)}`,
        ),
        emotion: EMOTION.think,
      };
    case "notStopped":
      return {
        text: spaced(
          `${WRONG}それは活三を止める手じゃないよ。${rightAdvice(problem)}`,
        ),
        emotion: EMOTION.think,
      };
    default: {
      const exhaustive: never = verdict;
      return exhaustive;
    }
  }
}

/**
 * 第 2 段の出題。
 *
 * @param picked 利用者が第 1 段でこの誤着を選んだか
 */
export function matePrompt(
  problem: EarlyMateProblem,
  mistake: EarlyMateMistake,
  picked: boolean,
): GuideLine {
  const side = SIDE_NAME[attackSideOf(problem)];
  return {
    text: spaced(
      `${mistake.move}と受けた${picked ? "" : "場合の"}局面だよ。${side}で詰ませてみよう。最短は ${mistake.mate} 手`,
    ),
    emotion: EMOTION.present,
  };
}

/** 第 2 段で打たせない手。 */
export function attackFeedback(
  kind: Extract<AttackJudgement["kind"], "fourNotBlocked" | "forbidden">,
): GuideLine {
  switch (kind) {
    case "fourNotBlocked":
      return {
        text: "相手の四を止めないと負けちゃうよ",
        emotion: EMOTION.think,
      };
    case "forbidden":
      return { text: "そこは禁手で打てないよ", emotion: EMOTION.think };
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

/**
 * 第 2 段で、利用者の手に相手が受けた。受けが四なら（反撃の四）、利用者は次に止める
 * しかないので、そう言う。
 */
export function replyLine(reply: string, isFour: boolean): GuideLine {
  return {
    text: isFour
      ? `相手は ${reply} で四を打ったよ。まず止めよう`
      : `相手は ${reply} と受けたよ。続けて攻めよう`,
    emotion: EMOTION.present,
  };
}

/** 詰みの終わりの言い方（何ができて詰みなのか）。 */
const MATE_DONE: Record<UnstoppableFour | "five", string> = {
  straightFour: "棒四ができたね",
  doubleFour: "四四ができたね",
  forbiddenBlock: "相手は禁手で止められないね",
  five: "五ができたね",
};

/** 詰ませた手数と、最短の手数（誤着の詰み手数）。 */
export interface MateCount {
  plies: number;
  shortest: number;
}

/**
 * 第 2 段の終わり。詰みは、止められない四（棒四・四四）ができたところで終える。
 *
 * @param by 何ができたか
 * @param count 手数（手順の再生で終えたときは null。手数を言わない）
 * @param next 続けて詰ませる誤着（誤着が複数ある問題）
 */
export function mateDoneLine(
  by: UnstoppableFour | "five",
  count: MateCount | null,
  next?: EarlyMateMistake,
): GuideLine {
  let tail = "これで詰みだよ";
  if (count) {
    tail = isShortestMate(count.plies, count.shortest)
      ? `${count.plies} 手で詰み、最短だよ`
      : `${count.plies} 手で詰みだよ（最短は ${count.shortest} 手）`;
  }
  const following = next
    ? spaced(`。${next.move}と受けた場合も詰ませてみよう`)
    : "";
  return {
    text: `${MATE_DONE[by]}。${tail}${following}`,
    emotion: EMOTION.approve,
  };
}

/** CPU に勝たれたときの言い方（何を作られたか）。 */
const LOST: Record<UnstoppableFour | "five", string> = {
  straightFour: "相手に棒四を作られちゃった",
  doubleFour: "相手に四四を作られちゃった",
  forbiddenBlock: "相手の四は、禁手で止められないね",
  five: "相手に五を作られちゃった",
};

/** 第 2 段で CPU（受け側）に勝たれた。 */
export function lostLine(by: UnstoppableFour | "five"): GuideLine {
  return { text: `${LOST[by]}。やり直してみよう`, emotion: EMOTION.think };
}

/** ヒントの手順を示せない（手順から外れて、探索でも見つからない）。 */
export function noHintLine(): GuideLine {
  return {
    text: "ここからの詰み筋は示せないよ。やり直して手順を見よう",
    emotion: EMOTION.think,
  };
}

/**
 * CPU の手が取れなかった（探索の失敗）。利用者の手は取り消す。
 *
 * @param again 同じ局面で続けて取れなかった（同じ手を打っても同じ結果になりうる）
 */
export function replyFailedLine(again: boolean): GuideLine {
  return {
    text: again
      ? "うまく考えられなかったよ。別の手を打ってみよう"
      : "うまく考えられなかったよ。もう一度打ってね",
    emotion: EMOTION.think,
  };
}

/** ヒント。 */
export function hintLine(move: string): GuideLine {
  return { text: `${move} はどうかな`, emotion: EMOTION.present };
}

/** 絞り込みに合う問題が無い。 */
export function noProblemLine(): GuideLine {
  return {
    text: "絞り込みに合う問題が無いよ。「問題を選ぶ」で条件を変えてみてね",
    emotion: EMOTION.think,
  };
}

/** 問題文。 */
export function statementOf(
  problem: EarlyMateProblem,
  phase: SessionPhase,
): string {
  switch (phase) {
    case "defense":
    case "answered":
      return `${SIDE_NAME[defenseSideOf(problem)]}番。正しく受けよ。`;
    case "mate":
      return `${SIDE_NAME[attackSideOf(problem)]}番。詰ませよ。`;
    case "done":
      return "詰み。";
    case "lost":
      return "相手の勝ち。";
    default: {
      const exhaustive: never = phase;
      return exhaustive;
    }
  }
}
