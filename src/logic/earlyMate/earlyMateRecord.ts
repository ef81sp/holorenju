/**
 * 問題ごとの記録
 *
 * 受け（第 1 段）と詰み（第 2 段）を別々に数える。絞り込み（`problemFilter`）、
 * 進行（`earlyMateSession`）、保存（store）が同じ型と足し込みの規則を使う。
 */

export interface EarlyMateRecord {
  /** 受けを答えた回数 */
  defenseTried: number;
  /** 受けを当てた回数 */
  defenseRight: number;
  /** 詰みを始めた回数 */
  mateTried: number;
  /** 詰みを自力で（ヒント・手順の再生を使わずに）達成した回数 */
  mateSolved: number;
  /** 詰みを自力で、最短（誤着の詰み手数以内）で達成した回数 */
  mateShortest: number;
}

/** 記録に足す分（進行の遷移が返す）。書かれていない項目は 0。 */
export type RecordDelta = Partial<EarlyMateRecord>;

export const EMPTY_RECORD: EarlyMateRecord = Object.freeze({
  defenseTried: 0,
  defenseRight: 0,
  mateTried: 0,
  mateSolved: 0,
  mateShortest: 0,
});

const KEYS = Object.keys(EMPTY_RECORD) as (keyof EarlyMateRecord)[];

/** 記録に差分を足した新しい記録を返す。 */
export function addRecord(
  base: EarlyMateRecord,
  delta: RecordDelta,
): EarlyMateRecord {
  return {
    defenseTried: base.defenseTried + (delta.defenseTried ?? 0),
    defenseRight: base.defenseRight + (delta.defenseRight ?? 0),
    mateTried: base.mateTried + (delta.mateTried ?? 0),
    mateSolved: base.mateSolved + (delta.mateSolved ?? 0),
    mateShortest: base.mateShortest + (delta.mateShortest ?? 0),
  };
}

/**
 * 保存されていた記録を今の形にそろえる。欠けた項目（後から足した `mateShortest`
 * など）と、数でない値は 0 にする。
 */
export function normalizeRecord(stored: unknown): EarlyMateRecord {
  const source =
    typeof stored === "object" && stored !== null
      ? (stored as Record<string, unknown>)
      : {};
  const record = { ...EMPTY_RECORD };
  for (const key of KEYS) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      record[key] = value;
    }
  }
  return record;
}

/** 一覧の詰みの印: 最短で達成 / 達成 / 挑戦のみ / 未挑戦。 */
export type MateMark = "shortest" | "done" | "tried" | "none";

export function mateMarkOf(record: EarlyMateRecord): MateMark {
  if (record.mateShortest > 0) {
    return "shortest";
  }
  if (record.mateSolved > 0) {
    return "done";
  }
  return record.mateTried > 0 ? "tried" : "none";
}

/** 未挑戦か（受けも詰みも記録が無い）。 */
export function isUntried(record: EarlyMateRecord): boolean {
  return record.defenseTried === 0 && record.mateTried === 0;
}
