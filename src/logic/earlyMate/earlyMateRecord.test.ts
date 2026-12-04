import { describe, expect, it } from "vitest";

import {
  addRecord,
  EMPTY_RECORD,
  isUntried,
  defenseMarkOf,
  mateMarkOf,
  normalizeRecord,
} from "./earlyMateRecord";

describe("addRecord", () => {
  it("差分に書かれた項目だけを足す", () => {
    const once = addRecord(EMPTY_RECORD, { defenseTried: 1, defenseRight: 1 });
    expect(once).toEqual({
      defenseTried: 1,
      defenseRight: 1,
      mateTried: 0,
      mateSolved: 0,
      mateShortest: 0,
    });
    expect(addRecord(once, { defenseTried: 1, defenseRight: 0 })).toEqual({
      defenseTried: 2,
      defenseRight: 1,
      mateTried: 0,
      mateSolved: 0,
      mateShortest: 0,
    });
    expect(addRecord(once, { mateTried: 1 }).mateTried).toBe(1);
    expect(addRecord(once, { mateSolved: 1 }).mateSolved).toBe(1);
  });

  it("元の記録は書き換えない", () => {
    addRecord(EMPTY_RECORD, { defenseTried: 1 });
    expect(EMPTY_RECORD.defenseTried).toBe(0);
  });
});

describe("isUntried", () => {
  it("受けも詰みも記録が無ければ未挑戦", () => {
    expect(isUntried(EMPTY_RECORD)).toBe(true);
    expect(isUntried(addRecord(EMPTY_RECORD, { defenseTried: 1 }))).toBe(false);
    expect(isUntried(addRecord(EMPTY_RECORD, { mateTried: 1 }))).toBe(false);
  });
});

describe("addRecord（最短）", () => {
  it("mateShortest も足す", () => {
    expect(addRecord(EMPTY_RECORD, { mateShortest: 1 }).mateShortest).toBe(1);
  });
});

describe("normalizeRecord", () => {
  it("古い形（mateShortest の無い記録）は欠けた項目を 0 で補う", () => {
    expect(
      normalizeRecord({
        defenseTried: 2,
        defenseRight: 1,
        mateTried: 1,
        mateSolved: 1,
      }),
    ).toEqual({
      defenseTried: 2,
      defenseRight: 1,
      mateTried: 1,
      mateSolved: 1,
      mateShortest: 0,
    });
  });

  it("数でない値は 0 にする", () => {
    expect(normalizeRecord({ mateTried: "x", mateSolved: null })).toEqual(
      EMPTY_RECORD,
    );
    expect(normalizeRecord(null)).toEqual(EMPTY_RECORD);
  });
});

describe("mateMarkOf（一覧の詰みの印）", () => {
  it("最短 / 済み / 挑戦のみ / 未挑戦", () => {
    const tried = addRecord(EMPTY_RECORD, { mateTried: 1 });
    const solved = addRecord(tried, { mateSolved: 1 });
    expect(mateMarkOf(EMPTY_RECORD)).toBe("none");
    expect(mateMarkOf(tried)).toBe("tried");
    expect(mateMarkOf(solved)).toBe("done");
    expect(mateMarkOf(addRecord(solved, { mateShortest: 1 }))).toBe("shortest");
  });
});

describe("defenseMarkOf（一覧の受けの印）", () => {
  it("当てた / 答えたのみ / 未挑戦", () => {
    expect(defenseMarkOf(EMPTY_RECORD)).toBe("none");
    expect(defenseMarkOf({ ...EMPTY_RECORD, defenseTried: 1 })).toBe("tried");
    expect(
      defenseMarkOf({ ...EMPTY_RECORD, defenseTried: 1, defenseRight: 1 }),
    ).toBe("done");
  });
});
