import { describe, expect, it } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import {
  createSession,
  isFinishedPhase,
  currentMistake,
  isJustAnswered,
  pliesFrom,
  retryTargetOf,
  type EarlyMateSession,
  type SessionEvent,
  step,
} from "./earlyMateSession";
import { judgeDefense } from "./judgeDefense";

const m1 = {
  move: "G13",
  kind: "VCT",
  mate: 9,
  seq: "F10 E9 H10",
  line: "F10 E9 H10",
} as const;
const m2 = {
  move: "G14",
  kind: "VCT",
  mate: 11,
  seq: "F11 E9 H10",
  line: "F11 E9 H10",
} as const;
const problem: EarlyMateProblem = {
  id: 1,
  moves: "H8 H9 I9 I8 G10 G7 G11 H7 G12",
  jushu: "花月",
  shape: "三",
  right: ["G9"],
  rightNatsu: [],
  rightMate: { G9: null },
  mistakes: [m1],
  losing: [{ move: "G15", mate: null }],
};
const two: EarlyMateProblem = { ...problem, mistakes: [m1, m2] };

const answer = (p: EarlyMateProblem, move: string): SessionEvent => ({
  type: "answer",
  move,
  verdict: judgeDefense(p, move, false),
});
/** イベントを順に流し、最後の状態と、途中で出た記録を返す。 */
function run(
  p: EarlyMateProblem,
  events: SessionEvent[],
): { session: EarlyMateSession; records: unknown[] } {
  let session = createSession(p);
  const records: unknown[] = [];
  for (const event of events) {
    const result = step(session, event);
    ({ session } = result);
    if (result.record) {
      records.push(result.record);
    }
  }
  return { session, records };
}

describe("earlyMateSession", () => {
  it("受け待ちから始まる", () => {
    const session = createSession(problem);
    expect(session.phase).toBe("defense");
    expect(session.answer).toBeNull();
  });

  it("正着を答えると答え合わせに進み、受けの記録（答えた・当てた）が出る", () => {
    const { session, records } = run(problem, [answer(problem, "G9")]);
    expect(session.phase).toBe("answered");
    expect(session.answer?.move).toBe("G9");
    expect(records).toEqual([{ defenseTried: 1, defenseRight: 1 }]);
  });

  it("誤着・負ける止め手・活三を止めない手は、答えた記録だけが出る", () => {
    for (const move of ["G13", "G15", "A1"]) {
      const { session, records } = run(problem, [answer(problem, move)]);
      expect(session.phase).toBe("answered");
      expect(records).toEqual([{ defenseTried: 1, defenseRight: 0 }]);
    }
  });

  it("禁手は答えにしない（受け待ちのまま、記録も出ない）", () => {
    const { session, records } = run(problem, [
      { type: "answer", move: "A1", verdict: { kind: "forbidden" } },
    ]);
    expect(session.phase).toBe("defense");
    expect(session.answer).toBeNull();
    expect(records).toEqual([]);
  });

  it("答え合わせの後に答えても変わらない", () => {
    const { session, records } = run(problem, [
      answer(problem, "G13"),
      answer(problem, "G9"),
    ]);
    expect(session.answer?.move).toBe("G13");
    expect(records).toHaveLength(1);
  });

  it("詰みを始めると、詰みを始めた記録が出る", () => {
    const { session, records } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
    ]);
    expect(session.phase).toBe("mate");
    expect(currentMistake(session)).toEqual(m1);
    expect(records[1]).toEqual({ mateTried: 1 });
  });

  it("受け待ちのままでは詰みを始められない", () => {
    const { session, records } = run(problem, [{ type: "startMate" }]);
    expect(session.phase).toBe("defense");
    expect(records).toEqual([]);
  });

  it("自力で詰ませると終了し、達成の記録が出る", () => {
    const { session, records } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: 9 },
    ]);
    expect(session.phase).toBe("done");
    expect(records[2]).toEqual({ mateSolved: 1, mateShortest: 1 });
  });

  it("詰み手数より長くかかって詰ませると、達成だけで最短は記録しない", () => {
    const { records } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: 11 },
    ]);
    expect(records[2]).toEqual({ mateSolved: 1 });
  });

  it("詰み手数ちょうどなら最短", () => {
    const { records } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: m1.mate },
    ]);
    expect(records[2]).toEqual({ mateSolved: 1, mateShortest: 1 });
  });

  describe("CPU に勝たれる（lost）", () => {
    const lost = (): EarlyMateSession =>
      run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
        { type: "lost" },
      ]).session;

    it("詰みの途中で CPU に勝たれると lost。記録は出さない", () => {
      const { session, records } = run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
        { type: "lost" },
      ]);
      expect(session.phase).toBe("lost");
      expect(records).toHaveLength(2);
    });

    it("lost から詰みを出し直すと、同じ誤着の詰みに戻る。記録は続ける（自力なら達成になる）", () => {
      const again = step(lost(), { type: "restartMate" });
      expect(again.record).toBeNull();
      expect(again.session.phase).toBe("mate");
      expect(currentMistake(again.session)).toEqual(m1);
      expect(
        step(again.session, { type: "mateDone", plies: 9 }).record,
      ).toEqual({ mateSolved: 1, mateShortest: 1 });
    });

    it("ヒントを使った後に負けて出し直しても、自力の記録には戻らない", () => {
      const helped = run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
        { type: "help" },
        { type: "lost" },
        { type: "restartMate" },
        { type: "mateDone", plies: 9 },
      ]);
      expect(helped.records).toHaveLength(2);
    });

    it("詰みの途中でなければ lost は何も変えない。lost でなければ restartMate も", () => {
      const answered = run(problem, [answer(problem, "G9")]).session;
      expect(step(answered, { type: "lost" }).session).toBe(answered);
      expect(step(answered, { type: "restartMate" }).session).toBe(answered);
    });
  });

  describe("retryTargetOf（やり直すの行き先）", () => {
    it("詰みの途中: イベントなしで詰みの最初の局面へ", () => {
      const mating = run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
      ]).session;
      expect(retryTargetOf(mating, false)).toEqual({
        event: null,
        show: "mateStart",
      });
    });

    it("詰みの最初の局面: 受け待ちへ", () => {
      const mating = run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
      ]).session;
      expect(retryTargetOf(mating, true)).toEqual({
        event: { type: "retry" },
        show: "defense",
      });
    });

    it("lost: 詰みの最初の局面へ（restartMate）", () => {
      const lost = run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
        { type: "lost" },
      ]).session;
      expect(retryTargetOf(lost, false)).toEqual({
        event: { type: "restartMate" },
        show: "mateStart",
      });
    });

    it("詰ませた後: いま詰ませた詰みの最初の局面へ（retryMate）", () => {
      const done = run(problem, [
        answer(problem, "G9"),
        { type: "startMate" },
        { type: "mateDone", plies: 9 },
      ]).session;
      expect(retryTargetOf(done, false)).toEqual({
        event: { type: "retryMate" },
        show: "mateStart",
      });
    });

    it("答え合わせ（まだ詰ませていない）: 受け待ちへ", () => {
      const answered = run(problem, [answer(problem, "G9")]).session;
      expect(retryTargetOf(answered, false)).toEqual({
        event: { type: "retry" },
        show: "defense",
      });
    });
  });

  it("ヒントや手順の再生を使うと、達成の記録は出ない", () => {
    const { session, records } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "help" },
      { type: "mateDone", plies: 9 },
    ]);
    expect(session.phase).toBe("done");
    expect(records).toHaveLength(2);
  });

  it("答える前のやり直しは何も起きない（その後の回答は記録される）", () => {
    const { session, records } = run(problem, [
      { type: "retry" },
      answer(problem, "G9"),
    ]);
    expect(session.recordable).toBe(true);
    expect(records).toEqual([{ defenseTried: 1, defenseRight: 1 }]);
  });

  it("詰みの途中でやり直すと受け待ちに戻る", () => {
    const { session } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "retry" },
    ]);
    expect(session.phase).toBe("defense");
    expect(session.answer).toBeNull();
    expect(session.recordable).toBe(false);
  });

  it("やり直すと受け待ちに戻り、その後は記録が出ない", () => {
    const { session, records } = run(problem, [
      answer(problem, "G13"),
      { type: "retry" },
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: 9 },
    ]);
    expect(session.phase).toBe("done");
    expect(session.answer?.move).toBe("G9");
    expect(records).toEqual([{ defenseTried: 1, defenseRight: 0 }]);
  });

  it("場面に合わないイベントは何も変えない", () => {
    const answered = run(problem, [answer(problem, "G9")]).session;
    expect(step(answered, { type: "help" })).toEqual({
      session: answered,
      record: null,
    });
    expect(step(answered, { type: "mateDone", plies: 9 })).toEqual({
      session: answered,
      record: null,
    });
    const done = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: 9 },
    ]).session;
    expect(step(done, { type: "startMate" })).toEqual({
      session: done,
      record: null,
    });
  });

  it("終了の後でやり直すと、受け待ちに戻る", () => {
    const { session } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: 9 },
      { type: "retry" },
    ]);
    expect(session.phase).toBe("defense");
    expect(session.mateIndex).toBe(0);
  });

  it("詰ませた後に詰みを出し直すと、同じ誤着の詰みに戻る。受けの答えは残し、記録は出さない", () => {
    const { session, records } = run(problem, [
      answer(problem, "G9"),
      { type: "startMate" },
      { type: "mateDone", plies: 9 },
      { type: "retryMate" },
      { type: "mateDone", plies: 9 },
    ]);
    expect(session.phase).toBe("done");
    expect(session.answer?.move).toBe("G9");
    expect(records).toEqual([
      { defenseTried: 1, defenseRight: 1 },
      { mateTried: 1 },
      { mateSolved: 1, mateShortest: 1 },
    ]);
  });

  it("まだ詰ませていなければ、詰みの出し直しは何も変えない", () => {
    const answered = run(problem, [answer(problem, "G9")]).session;
    expect(step(answered, { type: "retryMate" })).toEqual({
      session: answered,
      record: null,
    });
    const mating = step(answered, { type: "startMate" }).session;
    expect(step(mating, { type: "retryMate" })).toEqual({
      session: mating,
      record: null,
    });
  });

  describe("誤着が複数ある問題", () => {
    it("選んだ誤着を先に、残りを詰み手数の短い順に出す（重複させない）", () => {
      const { session } = run(two, [answer(two, "G14"), { type: "startMate" }]);
      expect(currentMistake(session)).toEqual(m2);
      expect(session.queue).toEqual([m2, m1]);
    });

    it("選んだ誤着が別のオブジェクトでも、手が同じなら重複させない", () => {
      const { session } = run(two, [
        {
          type: "answer",
          move: "G13",
          verdict: { kind: "mistake", mistake: { ...m1 } },
        },
      ]);
      expect(session.queue.map((m) => m.move)).toEqual(["G13", "G14"]);
    });

    it("自動で詰みへ進めるのは、受けに答えた直後だけ", () => {
      const answered = run(two, [answer(two, "G9")]);
      expect(isJustAnswered(answered.session)).toBe(true);
      const afterFirst = run(two, [
        answer(two, "G9"),
        { type: "startMate" },
        { type: "mateDone", plies: 9 },
      ]);
      expect(afterFirst.session.phase).toBe("answered");
      expect(isJustAnswered(afterFirst.session)).toBe(false);
    });

    it("誤着を選んでいなければ、詰み手数の短い順に出す", () => {
      const { session } = run(two, [answer(two, "G9"), { type: "startMate" }]);
      expect(currentMistake(session)).toEqual(m1);
    });

    it("1 つ詰ませると答え合わせに戻り、次の誤着の詰みを始められる。記録は最初の詰みだけ", () => {
      const first = run(two, [
        answer(two, "G9"),
        { type: "startMate" },
        { type: "mateDone", plies: 9 },
      ]);
      expect(first.session.phase).toBe("answered");
      expect(currentMistake(first.session)).toEqual(m2);

      const second = run(two, [
        answer(two, "G9"),
        { type: "startMate" },
        { type: "mateDone", plies: 9 },
        { type: "startMate" },
        { type: "mateDone", plies: 9 },
      ]);
      expect(second.session.phase).toBe("done");

      // 1 つ目を詰ませた後に出し直すのは、いま詰ませた 1 つ目
      const again = step(first.session, { type: "retryMate" }).session;
      expect(again.phase).toBe("mate");
      expect(currentMistake(again)).toEqual(m1);
      expect(second.records).toEqual([
        { defenseTried: 1, defenseRight: 1 },
        { mateTried: 1 },
        { mateSolved: 1, mateShortest: 1 },
      ]);
    });
  });
});

describe("isFinishedPhase", () => {
  it("詰ませた・勝たれたら終えた。受け・答え合わせ・詰みの途中は終えていない", () => {
    expect(isFinishedPhase("done")).toBe(true);
    expect(isFinishedPhase("lost")).toBe(true);
    expect(isFinishedPhase("defense")).toBe(false);
    expect(isFinishedPhase("answered")).toBe(false);
    expect(isFinishedPhase("mate")).toBe(false);
  });
});

describe("pliesFrom", () => {
  it("詰みの最初の局面からの手数（両者の手）", () => {
    expect(pliesFrom("H8 H9 I9", "H8 H9 I9 A1 B2 C3")).toBe(3);
    expect(pliesFrom("H8 H9 I9", "H8 H9 I9")).toBe(0);
  });
});
