/**
 * 序盤即詰み問題の記録ストア
 *
 * 問題ごとに、受け（第 1 段）と詰み（第 2 段）の回数を別々に持つ。localStorage に
 * 保存する。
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

export const EARLY_MATE_PROGRESS_KEY = "holorenju_early_mate_progress";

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

function save(records: Records): void {
  try {
    localStorage.setItem(EARLY_MATE_PROGRESS_KEY, JSON.stringify(records));
  } catch {
    console.warn("序盤即詰み問題の記録を保存できませんでした");
  }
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
      save(records.value);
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

    return { recordOf, add, summary };
  },
);
