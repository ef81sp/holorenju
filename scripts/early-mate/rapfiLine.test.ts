import { beforeAll, describe, expect, it } from "vitest";

import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";

import {
  counterFourReplies,
  endsInMate,
  holdsAgainstCounterFours,
  rapfiWinLine,
} from "./rapfiLine";

/** 決まった手を順に返す Rapfi の代わり。聞かれた棋譜も記録する。 */
function scripted(moves: (string | null)[]): {
  asked: string[];
  ask: (history: string) => Promise<string | null>;
} {
  const asked: string[] = [];
  let index = 0;
  return {
    asked,
    ask: (history: string) => {
      asked.push(history);
      return Promise.resolve(moves[index++] ?? null);
    },
  };
}

describe("rapfiWinLine", () => {
  it("攻め手が詰み（止められない四）になったところで止め、その手までを返す", async () => {
    const rapfi = scripted(["K8", "I10", "J7", "K6", "J8", "L8", "J10", "J6"]);
    const line = await rapfiWinLine("H8 H6", rapfi.ask, (history) =>
      history.endsWith("J10"),
    );
    expect(line).toEqual(["K8", "I10", "J7", "K6", "J8", "L8", "J10"]);
    expect(rapfi.asked[0]).toBe("H8 H6");
    expect(rapfi.asked[2]).toBe("H8 H6 K8 I10");
  });

  it("受けの手では詰みを判定しない（攻め手の後だけ）", async () => {
    const rapfi = scripted(["K8", "I10", "J7"]);
    const judged: string[] = [];
    const line = await rapfiWinLine("H8", rapfi.ask, (history) => {
      judged.push(history);
      return history.endsWith("J7");
    });
    expect(line).toEqual(["K8", "I10", "J7"]);
    expect(judged).toEqual(["H8 K8", "H8 K8 I10 J7"]);
  });

  it("Rapfi が手を返さなければ null", async () => {
    const rapfi = scripted(["K8", null]);
    expect(await rapfiWinLine("H8", rapfi.ask, () => false)).toBeNull();
  });

  it("上限の手数までに詰みにならなければ null", async () => {
    const rapfi = scripted(Array.from({ length: 10 }, (_, i) => `A${i + 1}`));
    expect(await rapfiWinLine("H8", rapfi.ask, () => false, 5)).toBeNull();
    expect(rapfi.asked).toHaveLength(5);
  });
});

describe("counterFourReplies / holdsAgainstCounterFours（反撃の四の確かめ）", () => {
  beforeAll(async () => {
    await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  });

  // 問 138（誤着 G11）の後、Rapfi の手順で白が I7（ミセ手）を打った局面。黒の反撃の四は
  // H7（止めは H6）と H6（止めは H7）の 2 つ
  const PROBLEM = "H8 I9 G6 J9 H9 H10 H5 J8 G11";
  const LINE = ["J10", "J11", "I7", "I11", "K7", "L6", "J7", "J6", "H7"];

  it("受け番の局面で、受け側の反撃の四と、その止めを挙げる", () => {
    const replies = counterFourReplies(`${PROBLEM} J10 J11 I7`);
    expect(replies?.toSorted()).toEqual(["H6 H7", "H7 H6"]);
  });

  it("受け側に四の打てる手が無ければ空", () => {
    expect(counterFourReplies("H8 I9 J10")).toEqual([]);
  });

  it("受け側が達四を打てる（攻め手が受け側の活三を放置した）なら null", () => {
    // 黒 H8 I8 J8 の活三が残ったまま、黒の手番
    expect(counterFourReplies("H8 A1 I8 A3 J8 C1 O15 E1")).toBeNull();
  });

  it("四でない攻め手ごとに、反撃の四と止めの後の局面を聞き、受け側がどれも詰まされていれば true", async () => {
    const asked: string[] = [];
    const holds = await holdsAgainstCounterFours(PROBLEM, LINE, (history) => {
      asked.push(history);
      return Promise.resolve(-6);
    });
    expect(holds).toBe(true);
    expect(asked).toContain(`${PROBLEM} J10 J11 I7 H7 H6`);
    expect(asked).toContain(`${PROBLEM} J10 J11 I7 H6 H7`);
    // 四の攻め手（K7・J7・H7）の後は聞かない
    expect(
      asked.every((h) => !h.startsWith(`${PROBLEM} J10 J11 I7 I11 K7 `)),
    ).toBe(true);
  });

  it("反撃の四の後に受け側が詰まされない（詰みでない・攻め側が負ける）局面があれば false", async () => {
    expect(
      await holdsAgainstCounterFours(PROBLEM, LINE, () =>
        Promise.resolve(null),
      ),
    ).toBe(false);
    expect(
      await holdsAgainstCounterFours(PROBLEM, LINE, () => Promise.resolve(5)),
    ).toBe(false);
  });
});

describe("endsInMate（最後の攻め手で詰みができたか）", () => {
  beforeAll(async () => {
    await Promise.all([preloadThreatWasm(), preloadForbiddenWasm()]);
  });

  // 問 41 の誤着 H6 の後、Rapfi の手順 K8 I10 J7 K6 J8 L8 J10（J10 で縦の棒四）
  const START = "H8 I9 J9 G8 H7 F7 I8 G6 H9 H6";

  it("棒四ができたら true、その手前の四三では false", () => {
    expect(endsInMate(`${START} K8 I10 J7 K6 J8 L8 J10`)).toBe(true);
    expect(endsInMate(`${START} K8 I10 J7 K6 J8`)).toBe(false);
  });

  it("五ができたら true", () => {
    expect(endsInMate(`${START} K8 I10 J7 K6 J8 L8 J10 J11 J6`)).toBe(true);
  });

  it("白の四の止める点が黒の禁手なら true（相手は止められない）", () => {
    // 白 H9 I9 J9 K9（左は黒 G9）。五の点 L9 は黒の長連
    expect(endsInMate("G9 H9 L6 I9 L7 J9 L8 A1 L10 A15 L11 K9")).toBe(true);
  });
});
