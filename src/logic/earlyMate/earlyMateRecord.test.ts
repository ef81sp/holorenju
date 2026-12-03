import { describe, expect, it } from "vitest";

import { addRecord, EMPTY_RECORD, isUntried } from "./earlyMateRecord";

describe("addRecord", () => {
  it("差分に書かれた項目だけを足す", () => {
    const once = addRecord(EMPTY_RECORD, { defenseTried: 1, defenseRight: 1 });
    expect(once).toEqual({
      defenseTried: 1,
      defenseRight: 1,
      mateTried: 0,
      mateSolved: 0,
    });
    expect(addRecord(once, { defenseTried: 1, defenseRight: 0 })).toEqual({
      defenseTried: 2,
      defenseRight: 1,
      mateTried: 0,
      mateSolved: 0,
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
