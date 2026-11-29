import { describe, expect, it } from "vitest";

import { advancePage, pageCountOf } from "./dialogPaging";

describe("pageCountOf", () => {
  it("1 ページに収まるなら 1", () => {
    expect(pageCountOf(60, 66)).toBe(1);
    expect(pageCountOf(66, 66)).toBe(1);
  });

  it("あふれた分だけページが増える", () => {
    expect(pageCountOf(88, 66)).toBe(2);
    expect(pageCountOf(132, 66)).toBe(2);
    expect(pageCountOf(154, 66)).toBe(3);
  });

  it("計測の端数（1px 未満）ではページを増やさない", () => {
    expect(pageCountOf(66.4, 66)).toBe(1);
  });

  it("高さが測れないときは 1", () => {
    expect(pageCountOf(0, 0)).toBe(1);
    expect(pageCountOf(100, 0)).toBe(1);
  });
});

describe("advancePage", () => {
  it("続きのページがあれば次のページへ進む", () => {
    expect(advancePage(0, 3, false)).toEqual({ page: 1, continued: false });
    expect(advancePage(1, 3, true)).toEqual({ page: 2, continued: false });
  });

  it("最後のページで、次のセリフがあればそちらへ送る", () => {
    expect(advancePage(2, 3, true)).toEqual({ page: 2, continued: true });
    expect(advancePage(0, 1, true)).toEqual({ page: 0, continued: true });
  });

  it("最後のページで、次のセリフが無ければ先頭へ戻る", () => {
    expect(advancePage(2, 3, false)).toEqual({ page: 0, continued: false });
    expect(advancePage(0, 1, false)).toEqual({ page: 0, continued: false });
  });
});
