/**
 * 1 問の進行の状態遷移
 *
 * 受け待ち → 答え合わせ →（任意）詰み → 終了。詰みの途中で CPU に勝たれると失敗
 * （lost）になり、詰みの最初の局面から出し直せる。純粋な reducer で、盤・探索・台詞・
 * 設定は知らない。遷移と同時に、記録に足す分（`record`）を返す。
 *
 * 記録するのは、問題を開いてから最初の回答・最初の詰みだけ。「やり直す」の後は
 * 記録しない（答えを見た後の回答を正解に数えないため）。詰ませた詰みを出し直した
 * 後（`retryMate`）も同じ。
 *
 * 呼び出し側の決まり:
 * - 次の問題へ進むときは、新しい問題で `createSession` を呼ぶ（イベントは無い）。
 */
import type { EarlyMateMistake, EarlyMateProblem } from "@/types/earlyMate";

import type { RecordDelta } from "./earlyMateRecord";
import type { AnswerVerdict, DefenseVerdict } from "./judgeDefense";

import {
  isShortestMate,
  mateStartOf as mateStartOfMistake,
} from "./earlyMateProblem";

export type SessionPhase =
  /** 受け待ち（第 1 段） */
  | "defense"
  /** 答え合わせ。詰みを始めるか、次の問題へ進める */
  | "answered"
  /** 詰み（第 2 段） */
  | "mate"
  /** 詰ませて終了 */
  | "done"
  /** 詰みの途中で CPU に勝たれた（盤は最後の局面のまま、打てない） */
  | "lost";

/**
 * 問題を終えたか: 詰ませた（ヒント・手順の再生を使っても）か、詰みの途中で CPU に
 * 勝たれた。画面を開き直したとき、次の問題から始めるかを決める。
 */
export function isFinishedPhase(phase: SessionPhase): boolean {
  return phase === "done" || phase === "lost";
}

export interface EarlyMateSession {
  problem: EarlyMateProblem;
  phase: SessionPhase;
  /** 第 1 段の答え（答える前は null） */
  answer: { move: string; verdict: AnswerVerdict } | null;
  /** 第 2 段で出す誤着の順 */
  queue: EarlyMateMistake[];
  /** いま（または次に）出す誤着の位置 */
  mateIndex: number;
  /** いまの詰みでヒント・手順の再生を使ったか */
  helped: boolean;
  /** 記録に数えるか（やり直した後は false） */
  recordable: boolean;
}

export type SessionEvent =
  | { type: "answer"; move: string; verdict: DefenseVerdict }
  | { type: "startMate" }
  /** ヒント・手順の再生を使った */
  | { type: "help" }
  /**
   * 詰ませた（五か、止められない四ができた）。plies = 詰みの最初の局面から、その手
   * までの手数（両者の手。`pliesFrom`）
   */
  | { type: "mateDone"; plies: number }
  /** CPU（受け側）に勝たれた */
  | { type: "lost" }
  /** 勝たれた詰みを、最初の局面から出し直す（記録は続ける） */
  | { type: "restartMate" }
  /** この問題を受け待ちから出し直す（答える前は何も起きない） */
  | { type: "retry" }
  /** いま詰ませた誤着の詰みを、最初から出し直す（詰ませる前は何も起きない） */
  | { type: "retryMate" };

export interface StepResult {
  session: EarlyMateSession;
  /** 記録に足す分（無ければ null） */
  record: RecordDelta | null;
}

export function createSession(problem: EarlyMateProblem): EarlyMateSession {
  return {
    problem,
    phase: "defense",
    answer: null,
    queue: [...problem.mistakes],
    mateIndex: 0,
    helped: false,
    recordable: true,
  };
}

/**
 * 受けに答えた直後か（まだ 1 つも詰みを始めていない答え合わせ）。
 *
 * 設定「受けの後、続けて詰みを打つ」で自動的に詰みへ進めるのは、このときだけ。
 * 誤着が複数ある問題で 1 つ詰ませた後の答え合わせでは進めない。
 */
export function isJustAnswered(session: EarlyMateSession): boolean {
  return session.phase === "answered" && session.mateIndex === 0;
}

/**
 * 詰ませた直後か（答え合わせ・終了で、1 つ以上詰ませている）。
 * このとき盤は、いま詰ませた詰みの局面のまま。`retryMate` を受け付けるのはこのときだけ。
 */
export function hasJustMated(session: EarlyMateSession): boolean {
  return (
    (session.phase === "answered" || session.phase === "done") &&
    session.mateIndex > 0
  );
}

/** いま（または次に）詰ませる誤着。出し切っていれば null。 */
export function currentMistake(
  session: EarlyMateSession,
): EarlyMateMistake | null {
  return session.queue[session.mateIndex] ?? null;
}

const unchanged = (session: EarlyMateSession): StepResult => ({
  session,
  record: null,
});

/** 自力で詰ませたときの記録。誤着の詰み手数以内なら最短にも数える。 */
function solvedRecord(session: EarlyMateSession, plies: number): RecordDelta {
  const mistake = currentMistake(session);
  const shortest = mistake !== null && isShortestMate(plies, mistake.mate);
  return shortest ? { mateSolved: 1, mateShortest: 1 } : { mateSolved: 1 };
}

export function step(
  session: EarlyMateSession,
  event: SessionEvent,
): StepResult {
  /** 最初の詰み（1 つ目の誤着）だけを記録の対象にする。 */
  const recordsMate = session.recordable && session.mateIndex === 0;

  switch (event.type) {
    case "answer": {
      const { verdict } = event;
      if (session.phase !== "defense" || verdict.kind === "forbidden") {
        return unchanged(session);
      }
      // 選んだ誤着があれば、それを先に詰ませる
      const picked = verdict.kind === "mistake" ? verdict.mistake : null;
      const queue = picked
        ? [
            picked,
            // 手で比べる（store を通すと、同じ誤着でも別のオブジェクトになりうる）
            ...session.problem.mistakes.filter((m) => m.move !== picked.move),
          ]
        : [...session.problem.mistakes];
      return {
        session: {
          ...session,
          phase: "answered",
          answer: { move: event.move, verdict },
          queue,
        },
        record: session.recordable
          ? {
              defenseTried: 1,
              defenseRight: verdict.kind === "right" ? 1 : 0,
            }
          : null,
      };
    }
    case "startMate":
      if (session.phase !== "answered" || !currentMistake(session)) {
        return unchanged(session);
      }
      return {
        session: { ...session, phase: "mate", helped: false },
        record: recordsMate ? { mateTried: 1 } : null,
      };
    case "help":
      return session.phase === "mate"
        ? { session: { ...session, helped: true }, record: null }
        : unchanged(session);
    case "mateDone": {
      if (session.phase !== "mate") {
        return unchanged(session);
      }
      const mateIndex = session.mateIndex + 1;
      return {
        session: {
          ...session,
          // 誤着が残っていれば答え合わせに戻り、次の誤着の詰みを始められる
          phase: mateIndex < session.queue.length ? "answered" : "done",
          mateIndex,
        },
        record:
          recordsMate && !session.helped
            ? solvedRecord(session, event.plies)
            : null,
      };
    }
    case "lost":
      return session.phase === "mate"
        ? { session: { ...session, phase: "lost" }, record: null }
        : unchanged(session);
    case "restartMate":
      // 詰みの途中でやり直すのと同じ扱い（ヒントを使ったかは戻さない）
      return session.phase === "lost"
        ? { session: { ...session, phase: "mate" }, record: null }
        : unchanged(session);
    case "retry":
      // 答える前のやり直しは受け付けない（記録の対象から外れてしまうため）
      if (session.phase === "defense") {
        return unchanged(session);
      }
      return {
        session: { ...createSession(session.problem), recordable: false },
        record: null,
      };
    case "retryMate":
      if (!hasJustMated(session)) {
        return unchanged(session);
      }
      // 一度詰ませた詰みなので、もう一度詰ませても達成には数えない
      return {
        session: {
          ...session,
          phase: "mate",
          mateIndex: session.mateIndex - 1,
          helped: false,
          recordable: false,
        },
        record: null,
      };
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

/** 盤に出す局面: 詰みの最初の局面か、受け待ち。 */
export type RetryShow = "mateStart" | "defense";

/**
 * 「やり直す」の行き先。盤に出ている段の最初に戻る。
 * - 詰みの途中: 詰みの最初の局面へ（受けの答えと記録はそのまま。イベントなし）
 * - CPU に勝たれた後: 詰みの最初の局面へ（`restartMate`。記録は続ける）
 * - 詰ませた後: いま詰ませた詰みの最初の局面へ（`retryMate`。もう一度詰ませても記録しない）
 * - 受けの答え合わせ、または詰みの最初の局面: 受け待ちへ（`retry`。その後は記録しない）
 *
 * @param atMateStart 盤が詰みの最初の局面のままで、待ちが無いか
 */
export function retryTargetOf(
  session: EarlyMateSession,
  atMateStart: boolean,
): { event: SessionEvent | null; show: RetryShow } {
  if (session.phase === "mate" && !atMateStart) {
    return { event: null, show: "mateStart" };
  }
  if (session.phase === "lost") {
    return { event: { type: "restartMate" }, show: "mateStart" };
  }
  if (hasJustMated(session)) {
    return { event: { type: "retryMate" }, show: "mateStart" };
  }
  return { event: { type: "retry" }, show: "defense" };
}

/** いま（または次に）詰ませる誤着の、詰みの最初の局面の棋譜。無ければ null。 */
export function mateStartOf(session: EarlyMateSession): string | null {
  const mistake = currentMistake(session);
  return mistake ? mateStartOfMistake(session.problem, mistake) : null;
}

/** 詰みの最初の局面の棋譜から、いまの棋譜までの手数（両者の手）。 */
export function pliesFrom(mateStart: string, history: string): number {
  const count = (record: string): number =>
    record.split(" ").filter(Boolean).length;
  return count(history) - count(mateStart);
}
