import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import {
  attackFeedback,
  defenseFeedback,
  lostLine,
  mateDoneLine,
  matePrompt,
  noHintLine,
  replyFailedLine,
  replyLine,
  statementOf,
} from "./earlyMateDialogues";
import { judgeDefense } from "./judgeDefense";

const problem: EarlyMateProblem = {
  id: 1,
  // 9 手 → 白が受け、黒が攻める
  moves: "H8 H9 I9 I8 G10 G7 G11 H7 G12",
  jushu: "花月",
  shape: "三",
  right: ["G9"],
  rightNatsu: [],
  rightMate: { G9: null },
  mistakes: [
    {
      move: "G13",
      kind: "VCT",
      mate: 9,
      seq: "F10 E9 H10",
      line: "F10 E9 H10",
    },
  ],
  losing: [{ move: "G14", mate: null }],
};
const withMate: EarlyMateProblem = { ...problem, rightMate: { G9: 19 } };
const feedback = (p: EarlyMateProblem, move: string): string =>
  defenseFeedback(p, move, judgeDefense(p, move, false)).text;

describe("defenseFeedback（第 1 段の答え合わせ）", () => {
  it("正着（詰みなし）: 正解と言い、即詰みが無いことと、誤着の詰み手数を言う", () => {
    expect(feedback(problem, "G9")).toBe(
      "正解！G9 なら即詰みは無いよ。G13 だと 9 手で詰まされちゃう",
    );
  });

  it("正着（詰みあり）: 詰むが即詰みではないことを言う", () => {
    expect(feedback(withMate, "G9")).toBe(
      "正解！G9 でも 19 手ほどで詰むけど、即詰みは避けられるよ。G13 だと 9 手で詰まされちゃう",
    );
  });

  it("正着が夏止めなら、手の後に添える", () => {
    const natsu = { ...problem, rightNatsu: ["G9"] };
    expect(feedback(natsu, "G9")).toContain("G9（夏止め）なら即詰みは無いよ");
  });

  it("誤着: 不正解と言い、詰み手数と、正しい受けを言う", () => {
    expect(feedback(problem, "G13")).toBe(
      "不正解だよ。G13 は 9 手で詰まされちゃう。G9 なら即詰みは無いよ",
    );
    expect(feedback(withMate, "G13")).toBe(
      "不正解だよ。G13 は 9 手で詰まされちゃう。G9 なら即詰みは避けられるよ",
    );
  });

  it("出題しない負ける止め手", () => {
    expect(feedback(problem, "G14")).toBe(
      "不正解だよ。G14 も詰まされちゃう。G9 なら即詰みは無いよ",
    );
  });

  it("活三を止めない手", () => {
    expect(feedback(problem, "A1")).toBe(
      "不正解だよ。それは活三を止める手じゃないよ。G9 なら即詰みは無いよ",
    );
  });

  it("禁手", () => {
    expect(defenseFeedback(problem, "A1", { kind: "forbidden" }).text).toBe(
      "そこは禁手で打てないよ",
    );
  });

  it("正解かどうかを最初に言う。それ以上の称賛は言わない", () => {
    expect(feedback(problem, "G9")).toMatch(/^正解！/);
    for (const move of ["G13", "G14", "A1"]) {
      expect(feedback(problem, move)).toMatch(/^不正解だよ。/);
    }
    for (const move of ["G9", "G13", "G14", "A1"]) {
      expect(feedback(problem, move)).not.toMatch(/すごい|えらい|さすが/);
    }
  });

  it("詰み手数は「◯ 手で」と具体的に言う（「以内」とは言わない）", () => {
    for (const move of ["G9", "G13"]) {
      expect(feedback(problem, move)).toContain("9 手で詰まされちゃう");
      expect(feedback(problem, move)).not.toContain("以内");
    }
  });
});

describe("matePrompt（第 2 段の出題）", () => {
  const [mistake] = problem.mistakes;
  it("利用者が選んだ誤着なら「受けた局面」", () => {
    expect(mistake && matePrompt(problem, mistake, true).text).toBe(
      "G13 と受けた局面だよ。黒で詰ませてみよう。最短は 9 手",
    );
  });

  it("利用者が選んでいない誤着なら「受けた場合の局面」", () => {
    expect(mistake && matePrompt(problem, mistake, false).text).toBe(
      "G13 と受けた場合の局面だよ。黒で詰ませてみよう。最短は 9 手",
    );
  });
});

describe("attackFeedback（第 2 段で打たせない手）", () => {
  it("理由ごとの台詞", () => {
    expect(attackFeedback("fourNotBlocked").text).toBe(
      "相手の四を止めないと負けちゃうよ",
    );
    expect(attackFeedback("forbidden").text).toBe("そこは禁手で打てないよ");
  });
});

describe("第 2 段の進行の台詞", () => {
  it("相手が受けたら、受けた点を言う", () => {
    expect(replyLine("H9", false).text).toBe(
      "相手は H9 と受けたよ。続けて攻めよう",
    );
    // 受けが四なら、利用者は次に止めるしかない
    expect(replyLine("H9", true).text).toBe(
      "相手は H9 で四を打ったよ。まず止めよう",
    );
  });

  describe("詰みの終わり", () => {
    it("何ができたかと、手数を言う。最短なら最短と言う", () => {
      expect(mateDoneLine("straightFour", { plies: 7, shortest: 7 }).text).toBe(
        "棒四ができたね。7 手で詰み、最短だよ",
      );
      expect(mateDoneLine("doubleFour", { plies: 5, shortest: 7 }).text).toBe(
        "四四ができたね。5 手で詰み、最短だよ",
      );
    });

    it("最短より長くかかったら、最短の手数を添える", () => {
      expect(
        mateDoneLine("forbiddenBlock", { plies: 11, shortest: 7 }).text,
      ).toBe("相手は禁手で止められないね。11 手で詰みだよ（最短は 7 手）");
      expect(mateDoneLine("five", { plies: 9, shortest: 7 }).text).toBe(
        "五ができたね。9 手で詰みだよ（最短は 7 手）",
      );
    });

    it("手順の再生で終えたときは、手数を言わない", () => {
      expect(mateDoneLine("straightFour", null).text).toBe(
        "棒四ができたね。これで詰みだよ",
      );
    });

    it("次の誤着があれば、続けて案内する", () => {
      const [next] = problem.mistakes;
      expect(
        next &&
          mateDoneLine("straightFour", { plies: 9, shortest: 9 }, next).text,
      ).toBe(
        "棒四ができたね。9 手で詰み、最短だよ。G13 と受けた場合も詰ませてみよう",
      );
    });
  });

  it("CPU に勝たれたら、何を作られたかを言い、やり直しを促す", () => {
    expect(lostLine("five").text).toBe(
      "相手に五を作られちゃった。やり直してみよう",
    );
    expect(lostLine("straightFour").text).toBe(
      "相手に棒四を作られちゃった。やり直してみよう",
    );
    expect(lostLine("doubleFour").text).toBe(
      "相手に四四を作られちゃった。やり直してみよう",
    );
    expect(lostLine("forbiddenBlock").text).toBe(
      "相手の四は、禁手で止められないね。やり直してみよう",
    );
  });

  it("ヒントを示せないとき", () => {
    expect(noHintLine().text).toBe(
      "ここからの詰み筋は示せないよ。やり直して手順を見よう",
    );
  });

  it("CPU の手が取れなかったとき。続けて取れなければ、やり直しを促す", () => {
    expect(replyFailedLine(false).text).toBe(
      "うまく考えられなかったよ。もう一度打ってね",
    );
    expect(replyFailedLine(true).text).toBe(
      "うまく考えられなかったよ。別の手を打ってみよう",
    );
  });
});

describe("statementOf（問題文）", () => {
  it("受けの段は受ける側、詰みの段は攻める側、終了は「詰み。」", () => {
    expect(statementOf(problem, "defense")).toBe("白番。正しく受けよ。");
    expect(statementOf(problem, "answered")).toBe("白番。正しく受けよ。");
    expect(statementOf(problem, "mate")).toBe("黒番。詰ませよ。");
    expect(statementOf(problem, "done")).toBe("詰み。");
    expect(statementOf(problem, "lost")).toBe("相手の勝ち。");
  });
});
