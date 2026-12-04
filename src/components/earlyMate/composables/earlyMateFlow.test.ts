import { describe, expect, it, vi } from "vitest";

import type { GuideLine } from "@/logic/earlyMate/earlyMateDialogues";
import type { EarlyMateProblem } from "@/types/earlyMate";
import type { Position } from "@/types/game";

import {
  EMPTY_RECORD,
  type RecordDelta,
} from "@/logic/earlyMate/earlyMateRecord";
import { NO_FILTER } from "@/logic/earlyMate/problemFilter";
import { formatMove, parseMove } from "@/logic/gameRecordParser";

import {
  createEarlyMateFlow,
  type FlowCutin,
  type FlowDeps,
  hasMark,
} from "./earlyMateFlow";

const pos = (move: string): Position => parseMove(move);

// 黒: H8 I8（横の二）と H10 I10 J10（横の三）。9 手なので白が受け、黒が攻める。
// 「誤着」O1 の後の勝ち手順は、黒 J8（三）→ 白 K8 → 黒 K10（棒四。五の点は G10 と L10）。
// 詰みは、止められない四（棒四・四四）ができたところで終わる
const problem: EarlyMateProblem = {
  id: 1,
  moves: "H8 A1 I8 C1 H10 E1 I10 O15 J10",
  jushu: "花月",
  shape: "三",
  right: ["G10"],
  rightNatsu: [],
  rightMate: { G10: null },
  mistakes: [
    { move: "O1", kind: "VCF", mate: 5, seq: "K8", line: "J8 K8 K10" },
  ],
  losing: [],
};
const other: EarlyMateProblem = { ...problem, id: 2, jushu: "浦月" };
// 8 手なので黒が受ける
const blackDefends: EarlyMateProblem = {
  ...problem,
  id: 3,
  moves: "H8 A1 I8 C1 H10 E1 I10 O15",
};
const MATE_START = "H8 A1 I8 C1 H10 E1 I10 O15 J10 O1";
const WIN_LINE = ["J8", "K8", "K10"];

interface Harness {
  flow: ReturnType<typeof createEarlyMateFlow>;
  said: GuideLine[];
  records: RecordDelta[];
  cutins: FlowCutin[];
  findWinFrom: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
  lastSaid: () => string | null;
}

function harness(over: Partial<FlowDeps> = {}): Harness {
  const said: GuideLine[] = [];
  const records: RecordDelta[] = [];
  const cutins: FlowCutin[] = [];
  const findWinFrom = vi.fn(() => Promise.resolve<Position[] | null>(null));
  const reset = vi.fn();
  const flow = createEarlyMateFlow({
    searcher: { findWinFrom, reset },
    say: (line) => said.push(line),
    record: (_problem, delta) => records.push(delta),
    cutin: (type) => cutins.push(type),
    recordOf: () => EMPTY_RECORD,
    isForbidden: () => false,
    autoMate: () => false,
    wait: () => Promise.resolve(),
    ...over,
  });
  flow.setProblems([problem, other]);
  return {
    flow,
    said,
    records,
    cutins,
    findWinFrom,
    reset,
    lastSaid: () => said[said.length - 1]?.text ?? null,
  };
}
const labels = (h: Harness): string[] =>
  h.flow.stones.value.map((s) => `${formatMove(s.position)}:${s.label}`);

describe("earlyMateFlow: カットイン（あっぱれ・ざんねん）", () => {
  it("受けを当てたら「あっぱれ」", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    expect(h.cutins).toEqual(["win"]);
  });

  it("受けを誤ったら「ざんねん」（誤着でも、活三を止めない手でも）", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(parseMove("O1"));
    expect(h.cutins).toEqual(["lose"]);

    const h2 = harness();
    h2.flow.start(problem);
    await h2.flow.place(parseMove("A15"));
    expect(h2.cutins).toEqual(["lose"]);
  });

  it("禁手は答えにならないので、出さない", async () => {
    const h = harness({ isForbidden: () => true });
    h.flow.start(blackDefends);
    await h.flow.place(pos("G10"));
    expect(h.cutins).toEqual([]);
  });

  it("詰ませたら「あっぱれ」。途中の手や、認められない手では出さない", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    h.flow.startMate();
    await h.flow.place(parseMove("A15"));
    await h.flow.place(parseMove("J8"));
    expect(h.cutins).toEqual(["win"]);
    await h.flow.place(parseMove("K10"));
    expect(h.cutins).toEqual(["win", "win"]);
  });

  it("ヒントを使って詰ませても「あっぱれ」", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    h.flow.startMate();
    h.flow.hint();
    await h.flow.place(parseMove("K10"));
    expect(h.cutins).toEqual(["win", "win"]);
  });

  it("手順の再生で詰みまで進めたときは、出さない", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    h.flow.startMate();
    await h.flow.replay();
    expect(h.flow.phase.value).toBe("done");
    expect(h.cutins).toEqual(["win"]);
  });
});

describe("earlyMateFlow: 受け（第 1 段）", () => {
  it("問題を始めると受け待ちになり、盤に棋譜を出して、フブキが案内する", () => {
    const h = harness();
    h.flow.start(problem);
    expect(h.flow.phase.value).toBe("defense");
    expect(h.flow.statement.value).toBe("白番。正しく受けよ。");
    expect(h.flow.stones.value).toHaveLength(9);
    expect(h.flow.sideToMove.value).toBe("white");
    expect(h.flow.canPlace.value).toBe(true);
    expect(h.lastSaid()).toBe("相手の活三を止める手を選んでね");
  });

  it("正着を答えると答え合わせになり、石を置き、誤着の位置に印を出して、記録する", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    expect(h.flow.phase.value).toBe("answered");
    // 選んだ石には「正」と書く
    expect(labels(h)).toContain("G10:正");
    expect(hasMark(h.flow.marks.value, "mistake", pos("O1"))).toBe(true);
    expect(h.records).toEqual([{ defenseTried: 1, defenseRight: 1 }]);
    expect(h.lastSaid()).toBe(
      "正解！G10 なら即詰みは無いよ。O1 だと 5 手で詰まされちゃう",
    );
    expect(h.flow.canPlace.value).toBe(false);
    expect(h.flow.canStartMate.value).toBe(true);
  });

  it("誤着を答えると、正着の位置に印を出す", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("O1"));
    // 選んだ石には「誤」と書く
    expect(labels(h)).toContain("O1:誤");
    expect(hasMark(h.flow.marks.value, "right", pos("G10"))).toBe(true);
    expect(h.records).toEqual([{ defenseTried: 1, defenseRight: 0 }]);
  });

  it("詰みの最初の局面では探索せず、問題データの勝ち手順を使う", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    h.flow.startMate();
    expect(h.flow.stones.value).toHaveLength(MATE_START.split(" ").length);
    h.flow.hint();
    expect(hasMark(h.flow.marks.value, "hint", pos(WIN_LINE[0] ?? ""))).toBe(
      true,
    );
    expect(h.findWinFrom).not.toHaveBeenCalled();
  });

  it("禁手は答えにしない: 受け待ちのまま、印と台詞だけ出す", async () => {
    const h = harness({ isForbidden: () => true });
    h.flow.start(blackDefends);
    await h.flow.place(pos("G10"));
    expect(h.flow.phase.value).toBe("defense");
    expect(h.flow.stones.value).toHaveLength(8);
    expect(h.records).toEqual([]);
    expect(h.lastSaid()).toBe("そこは禁手で打てないよ");
  });

  it("石のある点には打てない", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("H8"));
    expect(h.flow.phase.value).toBe("defense");
  });
});

describe("earlyMateFlow: 詰み（第 2 段）", () => {
  async function toMate(h: Harness): Promise<void> {
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    h.flow.startMate();
  }

  it("詰みを始めると、誤着の局面に切り替え、誤着の石に「誤」と書く", async () => {
    const h = harness();
    await toMate(h);
    expect(h.flow.phase.value).toBe("mate");
    expect(h.flow.statement.value).toBe("黒番。詰ませよ。");
    expect(labels(h)).toContain("O1:誤");
    expect(labels(h)).not.toContain("G10:正");
    expect(h.flow.marks.value).toEqual([]);
    expect(h.records[1]).toEqual({ mateTried: 1 });
    expect(h.lastSaid()).toBe("O1 と受けた場合の局面だよ。黒で詰ませてみよう");
  });

  it("利用者が選んだ誤着なら「受けた局面」と言う", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("O1"));
    h.flow.startMate();
    expect(h.lastSaid()).toBe("O1 と受けた局面だよ。黒で詰ませてみよう");
  });

  it("認められた手を打つと、受けの応手が置かれ、続きを打てる。棒四で終了し、達成を記録する", async () => {
    const h = harness();
    await toMate(h);
    const before = h.said.length;
    await h.flow.place(pos("J8"));
    // 台詞の欄は消さない。受けの応手を置くまで前の台詞を残し、置いたら次の台詞を出す
    expect(h.said).toHaveLength(before + 1);
    // 攻め手と受けの 2 石が増える
    expect(h.flow.stones.value).toHaveLength(12);
    expect(labels(h)).toContain("J8:11");
    expect(labels(h)).toContain("K8:12");
    expect(h.flow.phase.value).toBe("mate");
    // 受けの後、フブキが受けた点を言う
    expect(h.lastSaid()).toBe("相手は K8 と受けたよ。続けて攻めよう");

    // 棒四ができたところで終わる（相手の受けも、五も打たせない）
    await h.flow.place(pos("K10"));
    expect(h.flow.phase.value).toBe("done");
    expect(h.flow.stones.value).toHaveLength(13);
    expect(h.lastSaid()).toBe("棒四ができたね。これで詰みだよ");
    expect(h.flow.statement.value).toBe("詰み。");
    expect(h.flow.finished.value).toBe(true);
    expect(h.records[2]).toEqual({ mateSolved: 1, mateShortest: 1 });
  });

  it("手順を飛ばして、いきなり棒四を打っても終了する", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.place(pos("K10"));
    expect(h.flow.phase.value).toBe("done");
    expect(h.records[2]).toEqual({ mateSolved: 1, mateShortest: 1 });
    expect(h.findWinFrom).not.toHaveBeenCalled();
  });

  it("四でも三でもない手は認めず、盤は変えない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.place(pos("A15"));
    expect(h.flow.stones.value).toHaveLength(10);
    expect(h.lastSaid()).toBe("その手だと詰み筋が見えないよ");
    expect(h.findWinFrom).not.toHaveBeenCalled();
  });

  it("ヒントは勝ち手順の初手に印を出す。使うと達成は記録しない", async () => {
    const h = harness();
    await toMate(h);
    h.flow.hint();
    expect(hasMark(h.flow.marks.value, "hint", pos("J8"))).toBe(true);
    expect(h.lastSaid()).toBe("J8 はどうかな");

    await h.flow.place(pos("J8"));
    await h.flow.place(pos("K10"));
    expect(h.flow.phase.value).toBe("done");
    expect(h.records).toHaveLength(2);
  });

  it("探索の結果を待つ間は、盤もヒントも止める", async () => {
    const h = harness();
    await toMate(h);
    let release: (line: Position[] | null) => void = () => undefined;
    h.findWinFrom.mockImplementation(
      () =>
        new Promise<Position[] | null>((resolve) => {
          release = resolve;
        }),
    );
    // 手順と違う三（G8。H8 I8 と並ぶ）は、探索の結果を待つ
    const placing = h.flow.place(parseMove("G8"));
    await Promise.resolve();
    expect(h.flow.canPlace.value).toBe(false);
    expect(h.flow.canHint.value).toBe(false);
    release(null);
    await placing;
    expect(h.flow.canPlace.value).toBe(true);
    expect(h.lastSaid()).toBe("その手だと詰み筋が見えないよ");
  });

  it("再生の間に、2 本目の再生や着手が入っても、棋譜は壊れない", async () => {
    const h = harness();
    await toMate(h);
    const first = h.flow.replay();
    // 再生が始まった時点で、盤もボタンも止まっている
    expect(h.flow.canPlace.value).toBe(false);
    expect(h.flow.canHint.value).toBe(false);
    const second = h.flow.replay();
    const placing = h.flow.place(pos("L8"));
    await Promise.all([first, second, placing]);
    expect(h.flow.phase.value).toBe("done");
    // 誤着までの 10 石 + 攻め・受け・棒四の 3 石。同じ手が 2 回入っていない
    expect(h.flow.stones.value).toHaveLength(13);
    const moves = h.flow.stones.value.map((s) => formatMove(s.position));
    expect(new Set(moves).size).toBe(moves.length);
  });

  it("詰みの途中でやり直すと、詰みの最初の局面に戻る。始めた回数は数え直さない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.place(pos("J8"));
    expect(h.flow.stones.value).toHaveLength(12);
    h.reset.mockClear();
    h.flow.retry();
    expect(h.reset).toHaveBeenCalledOnce();
    expect(h.flow.phase.value).toBe("mate");
    expect(h.flow.stones.value).toHaveLength(MATE_START.split(" ").length);
    expect(labels(h)).toContain("O1:誤");
    expect(h.flow.marks.value).toEqual([]);
    expect(h.flow.canPlace.value).toBe(true);
    expect(h.records).toEqual([
      { defenseTried: 1, defenseRight: 1 },
      { mateTried: 1 },
    ]);
    // 手順も最初から
    h.flow.hint();
    expect(hasMark(h.flow.marks.value, "hint", pos(WIN_LINE[0] ?? ""))).toBe(
      true,
    );
  });

  it("ヒントを見てからやり直して詰ませても、達成には数えない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.place(pos("J8"));
    h.flow.hint();
    h.flow.retry();
    expect(h.flow.phase.value).toBe("mate");
    await h.flow.place(pos("J8"));
    await h.flow.place(pos("K10"));
    expect(h.flow.phase.value).toBe("done");
    expect(h.records).not.toContainEqual({ mateSolved: 1 });
  });

  it("詰ませた後のやり直しは、その詰みの最初の局面に戻る。もう一度詰ませても記録しない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.place(pos("K10"));
    expect(h.flow.phase.value).toBe("done");
    h.flow.retry();
    expect(h.flow.phase.value).toBe("mate");
    expect(h.flow.stones.value).toHaveLength(MATE_START.split(" ").length);
    expect(labels(h)).toContain("O1:誤");
    await h.flow.place(pos("K10"));
    expect(h.flow.phase.value).toBe("done");
    expect(h.records).toEqual([
      { defenseTried: 1, defenseRight: 1 },
      { mateTried: 1 },
      { mateSolved: 1, mateShortest: 1 },
    ]);
  });

  it("詰みの最初の局面でやり直すと、受け待ちに戻る。その後は記録しない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.place(pos("J8"));
    h.flow.retry();
    expect(h.flow.phase.value).toBe("mate");
    h.flow.retry();
    expect(h.flow.phase.value).toBe("defense");
    expect(h.flow.stones.value).toHaveLength(9);
    await h.flow.place(pos("G10"));
    expect(h.records).toHaveLength(2);
  });

  it("詰ませた後に 2 回やり直すと、受け待ちに戻る。その後は記録しない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.replay();
    h.flow.retry();
    h.flow.retry();
    expect(h.flow.phase.value).toBe("defense");
    await h.flow.place(pos("G10"));
    h.flow.startMate();
    await h.flow.place(pos("K10"));
    expect(h.records).toHaveLength(2);
  });

  it("詰みの最初の局面でヒントを見ただけなら、盤は最初の局面なので受け待ちに戻る", async () => {
    const h = harness();
    await toMate(h);
    h.flow.hint();
    h.flow.retry();
    expect(h.flow.phase.value).toBe("defense");
  });

  it("詰みの最初の局面でも、判定を待つ間のやり直しは詰みの最初の局面に戻る", async () => {
    const h = harness();
    await toMate(h);
    let release: (line: Position[] | null) => void = () => undefined;
    h.findWinFrom.mockImplementation(
      () =>
        new Promise<Position[] | null>((resolve) => {
          release = resolve;
        }),
    );
    const placing = h.flow.place(parseMove("G8"));
    await Promise.resolve();
    h.flow.retry();
    release(null);
    await placing;
    expect(h.flow.phase.value).toBe("mate");
    expect(h.flow.stones.value).toHaveLength(MATE_START.split(" ").length);
    expect(h.flow.canPlace.value).toBe(true);
  });

  it("受けの応手が四なら、止めるよう言う", async () => {
    // 白 A1 C1 E1 に B1 を足すと四（五の点は D1）。黒は次に D1 で止めるしかない
    const counterFour: EarlyMateProblem = {
      ...problem,
      mistakes: [
        { move: "O1", kind: "VCF", mate: 5, seq: "K8", line: "J8 B1 D1" },
      ],
    };
    const h = harness();
    h.flow.start(counterFour);
    await h.flow.place(pos("G10"));
    h.flow.startMate();
    await h.flow.place(pos("J8"));
    expect(h.lastSaid()).toBe("相手は B1 で四を打ったよ。まず止めよう");
  });

  describe("誤着が複数ある問題", () => {
    // N1 も O1 と同じく盤の隅で、勝ち手順は変わらない
    const two: EarlyMateProblem = {
      ...problem,
      mistakes: [
        ...problem.mistakes,
        { move: "N1", kind: "VCF", mate: 5, seq: "K8", line: "J8 K8 K10" },
      ],
    };

    it("1 つ詰ませた後のやり直しは、その誤着の詰みの最初に戻る", async () => {
      const h = harness();
      h.flow.start(two);
      await h.flow.place(pos("G10"));
      h.flow.startMate();
      await h.flow.place(pos("K10"));
      expect(h.flow.phase.value).toBe("answered");
      h.flow.retry();
      expect(h.flow.phase.value).toBe("mate");
      expect(labels(h)).toContain("O1:誤");
    });

    it("2 つ目の詰みの最初の局面でやり直すと、受け待ちに戻る", async () => {
      const h = harness();
      h.flow.start(two);
      await h.flow.place(pos("G10"));
      h.flow.startMate();
      await h.flow.place(pos("K10"));
      h.flow.startMate();
      expect(labels(h)).toContain("N1:誤");
      h.flow.retry();
      expect(h.flow.phase.value).toBe("defense");
    });
  });

  it("再生の途中でやり直すと、再生は止まり、詰みの最初の局面に戻る", async () => {
    const h = harness();
    await toMate(h);
    const replaying = h.flow.replay();
    // 再生を始めた直後（盤はまだ最初の局面）でも、受け待ちには戻さない
    h.flow.retry();
    await replaying;
    expect(h.flow.phase.value).toBe("mate");
    expect(h.flow.stones.value).toHaveLength(MATE_START.split(" ").length);
    expect(h.flow.canPlace.value).toBe(true);
  });

  it("手順の再生は詰み（棒四）まで進める。達成は記録しない", async () => {
    const h = harness();
    await toMate(h);
    await h.flow.replay();
    expect(h.flow.phase.value).toBe("done");
    expect(h.flow.stones.value).toHaveLength(13);
    expect(h.records).toHaveLength(2);
  });
});

describe("earlyMateFlow: やり直す・次の問題", () => {
  it("やり直すと受け待ちに戻り、走っている探索を打ち切る。その後は記録しない", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("O1"));
    h.reset.mockClear();
    h.flow.retry();
    expect(h.reset).toHaveBeenCalledOnce();
    expect(h.flow.phase.value).toBe("defense");
    expect(h.flow.stones.value).toHaveLength(9);
    expect(h.flow.marks.value).toEqual([]);

    await h.flow.place(pos("G10"));
    expect(h.records).toHaveLength(1);
  });

  it("答える前はやり直せない", () => {
    const h = harness();
    h.flow.start(problem);
    expect(h.flow.canRetry.value).toBe(false);
  });

  it("最初は 1 問目。次の問題は、絞り込みに合う問題を問番号の順に出し、最後の次は最初に戻る", () => {
    const h = harness();
    expect(h.flow.next()).toBe(true);
    expect(h.flow.problem.value?.id).toBe(1);
    expect(h.flow.next()).toBe(true);
    expect(h.flow.problem.value?.id).toBe(2);
    expect(h.flow.phase.value).toBe("defense");
    expect(h.flow.next()).toBe(true);
    expect(h.flow.problem.value?.id).toBe(1);
  });

  it("絞り込みに合うのがいまの問題だけなら、同じ問題を出し直す", () => {
    const h = harness();
    h.flow.filter.value = { ...NO_FILTER, jushu: "花月" };
    h.flow.start(problem);
    expect(h.flow.filtered.value.map((p) => p.id)).toEqual([1]);
    expect(h.flow.next()).toBe(true);
    expect(h.flow.problem.value?.id).toBe(1);
  });

  it("絞り込みに合う問題が無ければ false で、フブキが条件の変更を促す", () => {
    const h = harness();
    h.flow.filter.value = { ...NO_FILTER, jushu: "寒星" };
    expect(h.flow.next()).toBe(false);
    expect(h.lastSaid()).toBe(
      "絞り込みに合う問題が無いよ。「問題を選ぶ」で条件を変えてみてね",
    );
  });

  it("答えた後に同じ問題を出し直しても、記録の対象には戻らない", async () => {
    const h = harness();
    h.flow.filter.value = { ...NO_FILTER, jushu: "花月" };
    h.flow.start(problem);
    await h.flow.place(pos("O1"));
    // 絞り込みに合うのはこの問題だけなので、同じ問題が出し直される
    h.flow.next();
    await h.flow.place(pos("G10"));
    expect(h.records).toEqual([{ defenseTried: 1, defenseRight: 0 }]);
  });

  it("答える前に同じ問題を出し直した場合は、記録の対象のまま", async () => {
    const h = harness();
    h.flow.start(problem);
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    expect(h.records).toEqual([{ defenseTried: 1, defenseRight: 1 }]);
  });
});

describe("earlyMateFlow: 画面を離れる", () => {
  it("離れた後は、台詞も記録も出さず、問題も始めない", async () => {
    const h = harness();
    h.flow.start(problem);
    const before = h.said.length;
    h.flow.dispose();
    await h.flow.place(pos("G10"));
    h.flow.start(other);
    expect(h.flow.next()).toBe(false);
    expect(h.said).toHaveLength(before);
    expect(h.records).toEqual([]);
    expect(h.flow.problem.value?.id).toBe(1);
  });
});

describe("earlyMateFlow: 設定「受けの後、続けて詰みを打つ」", () => {
  it("オンなら、答えた後に自動で詰みへ進む", async () => {
    const h = harness({ autoMate: () => true });
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    expect(h.flow.phase.value).toBe("mate");
  });

  it("自動で進むのを待つ間に次の問題へ移ったら、進まない", async () => {
    let release: () => void = () => undefined;
    const h = harness({
      autoMate: () => true,
      wait: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    h.flow.start(problem);
    const answering = h.flow.place(pos("G10"));
    await Promise.resolve();
    h.flow.next();
    release();
    await answering;
    expect(h.flow.problem.value?.id).toBe(2);
    expect(h.flow.phase.value).toBe("defense");
  });

  it("オフなら、答え合わせで止まる", async () => {
    const h = harness();
    h.flow.start(problem);
    await h.flow.place(pos("G10"));
    expect(h.flow.phase.value).toBe("answered");
  });
});
