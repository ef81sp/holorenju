/**
 * 序盤即詰み問題の記録ストア
 *
 * 問題ごとに、受け（第 1 段）と詰み（第 2 段）の回数を別々に持つ。あわせて、最後に
 * 開いた問題と、それを終えたかを持つ（画面を開き直したときの出だしに使う）。どちらも
 * localStorage に保存する。
 *
 * 記録のキーは局面の正規化キー（8 通りの対称形のうち辞書順で最小のもの）。問番号は
 * 選別をやり直すと変わり、棋譜の文字列も盤の向きが変わると別物になるため。
 */
import { defineStore } from "pinia";
import { ref } from "vue";

import type { EarlyMateProblem } from "@/types/earlyMate";

import {
  addRecord,
  EMPTY_RECORD,
  type EarlyMateRecord,
  isUntried,
  normalizeRecord,
  type RecordDelta,
} from "@/logic/earlyMate/earlyMateRecord";
import { positionKeyOf } from "@/logic/earlyMate/problemCode";
import { type LastOpened, pickResume } from "@/logic/earlyMate/problemFilter";

export const EARLY_MATE_PROGRESS_KEY = "holorenju_early_mate_progress";
export const EARLY_MATE_LAST_KEY = "holorenju_early_mate_last";

type Records = Record<string, EarlyMateRecord>;

function load(): Records {
  try {
    const stored = localStorage.getItem(EARLY_MATE_PROGRESS_KEY);
    const parsed: unknown = stored ? JSON.parse(stored) : null;
    if (typeof parsed === "object" && parsed !== null) {
      // 古い形の記録（後から足した項目が無い）も、ここで今の形にそろえる
      return Object.fromEntries(
        Object.entries(parsed).map(([key, record]) => [
          key,
          normalizeRecord(record),
        ]),
      );
    }
  } catch {
    console.warn("序盤即詰み問題の記録を読み込めませんでした");
  }
  return {};
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    console.warn(`序盤即詰み問題の記録（${key}）を保存できませんでした`);
  }
}

/** 保存されていた「最後に開いた問題」を読む。無い・壊れていたら null。 */
function loadLastOpened(): LastOpened | null {
  try {
    const stored = localStorage.getItem(EARLY_MATE_LAST_KEY);
    const parsed: unknown = stored ? JSON.parse(stored) : null;
    if (typeof parsed === "object" && parsed !== null) {
      const { key, finished } = parsed as Record<string, unknown>;
      if (typeof key === "string") {
        return { key, finished: finished === true };
      }
    }
  } catch {
    console.warn("最後に開いた序盤即詰み問題を読み込めませんでした");
  }
  return null;
}

export interface EarlyMateSummary {
  total: number;
  /** 受けか詰みに 1 回でも挑戦した問題の数 */
  tried: number;
  /** 受けを 1 回でも当てた問題の数 */
  defenseRight: number;
  /** 詰みを 1 回でも自力で達成した問題の数 */
  mateSolved: number;
  /** 詰みを 1 回でも自力で、最短で達成した問題の数 */
  mateShortest: number;
}

export const useEarlyMateProgressStore = defineStore(
  "earlyMateProgress",
  () => {
    const records = ref<Records>(load());

    /** 棋譜 → 正規化キー（盤を作って 8 対称形を比べるので、1 回だけ求めて覚える） */
    const keys = new Map<string, string>();
    function keyOf(problem: EarlyMateProblem): string {
      const known = keys.get(problem.moves);
      if (known !== undefined) {
        return known;
      }
      const key = positionKeyOf(problem.moves);
      keys.set(problem.moves, key);
      return key;
    }

    function recordOf(problem: EarlyMateProblem): EarlyMateRecord {
      return records.value[keyOf(problem)] ?? EMPTY_RECORD;
    }

    function add(problem: EarlyMateProblem, delta: RecordDelta): void {
      const key = keyOf(problem);
      records.value = {
        ...records.value,
        [key]: addRecord(records.value[key] ?? EMPTY_RECORD, delta),
      };
      save(EARLY_MATE_PROGRESS_KEY, records.value);
    }

    let lastOpened = loadLastOpened();

    function setLastOpened(problem: EarlyMateProblem, finished: boolean): void {
      lastOpened = { key: keyOf(problem), finished };
      save(EARLY_MATE_LAST_KEY, lastOpened);
    }

    /** 問題を開いた（終えていない扱いにする。終えた問題を開き直したときも）。 */
    function markOpened(problem: EarlyMateProblem): void {
      setLastOpened(problem, false);
    }

    /** 問題を終えた（次に画面を開いたら、その次の問題から）。 */
    function markFinished(problem: EarlyMateProblem): void {
      setLastOpened(problem, true);
    }

    /** 画面を開いたときに出す問題（`pickResume`）。linked は URL の問題。 */
    function resumeFrom(
      problems: EarlyMateProblem[],
      linked?: EarlyMateProblem,
    ): EarlyMateProblem | null {
      return pickResume(problems, lastOpened, keyOf, linked);
    }

    function summary(problems: EarlyMateProblem[]): EarlyMateSummary {
      const all = problems.map(recordOf);
      return {
        total: problems.length,
        tried: all.filter((r) => !isUntried(r)).length,
        defenseRight: all.filter((r) => r.defenseRight > 0).length,
        mateSolved: all.filter((r) => r.mateSolved > 0).length,
        mateShortest: all.filter((r) => r.mateShortest > 0).length,
      };
    }

    return { recordOf, add, summary, markOpened, markFinished, resumeFrom };
  },
);
