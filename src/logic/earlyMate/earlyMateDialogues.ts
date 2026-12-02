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

import type { AttackJudgement, UnstoppableFour } from "./attackJudge";
import type { SessionPhase } from "./earlyMateSession";
import type { DefenseVerdict } from "./judgeDefense";

import { attackSideOf, defenseSideOf } from "./earlyMateProblem";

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
      `${mistake.move}と受けた${picked ? "" : "場合の"}局面だよ。${side}で詰ませてみよう`,
    ),
    emotion: EMOTION.present,
  };
}

/** 第 2 段で認めなかった手。 */
export function attackFeedback(
  kind: Extract<
    AttackJudgement["kind"],
    "notFound" | "fourNotBlocked" | "forbidden"
  >,
): GuideLine {
  switch (kind) {
    case "notFound":
      return {
        text: "その手だと詰みを確かめられないよ",
        emotion: EMOTION.think,
      };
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

/** 第 2 段で、認めた手に相手が受けた。 */
export function replyLine(reply: string): GuideLine {
  return {
    text: `相手は ${reply} と受けたよ。続けて攻めよう`,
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

/**
 * 第 2 段の終わり。詰みは、止められない四（棒四・四四）ができたところで終える。
 *
 * @param by 何ができたか
 */
export function mateDoneLine(by: UnstoppableFour | "five"): GuideLine {
  return {
    text: `${MATE_DONE[by]}。これで詰みだよ`,
    emotion: EMOTION.approve,
  };
}

/** ヒント。 */
export function hintLine(move: string): GuideLine {
  return { text: `${move} はどうかな`, emotion: EMOTION.present };
}

/** 第 2 段を始められない（検査済みの勝ち手順を出せなかった）。 */
export function noLineLine(): GuideLine {
  return {
    text: "手順を出せなかったよ。次の問題に進もう",
    emotion: EMOTION.think,
  };
}

/** 絞り込みに合う問題が無い。 */
export function noProblemLine(): GuideLine {
  return {
    text: "絞り込みに合う問題が無いよ。「問題を選ぶ」で条件を変えてみてね",
    emotion: EMOTION.think,
  };
}

/** 誤着が複数ある問題で、1 つ詰ませた後。 */
export function nextMistakeLine(mistake: EarlyMateMistake): GuideLine {
  return {
    text: spaced(`${mistake.move}と受けた場合も詰ませてみよう`),
    emotion: EMOTION.present,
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
    default: {
      const exhaustive: never = phase;
      return exhaustive;
    }
  }
}
