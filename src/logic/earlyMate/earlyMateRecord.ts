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
}

/** 記録に足す分（進行の遷移が返す）。書かれていない項目は 0。 */
export type RecordDelta = Partial<EarlyMateRecord>;

export const EMPTY_RECORD: EarlyMateRecord = Object.freeze({
  defenseTried: 0,
  defenseRight: 0,
  mateTried: 0,
  mateSolved: 0,
});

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
  };
}

/** 未挑戦か（受けも詰みも記録が無い）。 */
export function isUntried(record: EarlyMateRecord): boolean {
  return record.defenseTried === 0 && record.mateTried === 0;
}
