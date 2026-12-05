import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EarlyMateProblem } from "@/types/earlyMate";

import { EMPTY_RECORD } from "@/logic/earlyMate/earlyMateRecord";

import {
  EARLY_MATE_LAST_KEY,
  EARLY_MATE_PROGRESS_KEY,
  useEarlyMateProgressStore,
} from "./earlyMateProgressStore";

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();
vi.stubGlobal("localStorage", localStorageMock);

function problem(id: number, moves: string): EarlyMateProblem {
  return {
    id,
    moves,
    jushu: "花月",
    shape: "三",
    right: ["G9"],
    rightNatsu: [],
    rightMate: { G9: null },
    mistakes: [
      {
        move: "G13",
        kind: "VCT",
        mate: 11,
        seq: "F10 E9 H10",
        line: "F10 E9 H10",
      },
    ],
    losing: [],
  };
}
const p1 = problem(1, "H8 H9 I9 I8 G10 G7 G11 H7 G12");
const p2 = problem(2, "H8 I9 I7 G8");

describe("earlyMateProgressStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorageMock.clear();
    vi.clearAllMocks();
  });

  it("記録の無い問題は、すべて 0 の記録を返す", () => {
    const store = useEarlyMateProgressStore();
    expect(store.recordOf(p1)).toEqual(EMPTY_RECORD);
  });

  it("差分を足し込み、問題ごとに持つ", () => {
    const store = useEarlyMateProgressStore();
    store.add(p1, { defenseTried: 1, defenseRight: 1 });
    store.add(p1, { mateTried: 1 });
    store.add(p2, { defenseTried: 1, defenseRight: 0 });
    expect(store.recordOf(p1)).toEqual({
      defenseTried: 1,
      defenseRight: 1,
      mateTried: 1,
      mateSolved: 0,
      mateShortest: 0,
    });
    expect(store.recordOf(p2).defenseTried).toBe(1);
  });

  it("足し込むたびに保存し、作り直すと読み戻す", () => {
    const store = useEarlyMateProgressStore();
    store.add(p1, { defenseTried: 1, defenseRight: 1 });
    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      EARLY_MATE_PROGRESS_KEY,
      expect.any(String),
    );

    setActivePinia(createPinia());
    expect(useEarlyMateProgressStore().recordOf(p1).defenseRight).toBe(1);
  });

  it("問番号が変わっても、同じ局面なら同じ記録になる", () => {
    const store = useEarlyMateProgressStore();
    store.add(p1, { defenseTried: 1 });
    expect(store.recordOf({ ...p1, id: 99 }).defenseTried).toBe(1);
  });

  it("盤の向きが違っても（左右を反転した棋譜でも）、同じ局面の記録になる", () => {
    const store = useEarlyMateProgressStore();
    store.add(p2, { defenseTried: 1 });
    // H8 I9 I7 G8 の左右反転: 列 A↔O
    const mirrored = problem(3, "H8 G9 G7 I8");
    expect(store.recordOf(mirrored).defenseTried).toBe(1);
  });

  it("保存の内容が壊れていたら、空の記録から始める", () => {
    localStorageMock.setItem(EARLY_MATE_PROGRESS_KEY, "{壊れた");
    expect(useEarlyMateProgressStore().recordOf(p1)).toEqual(EMPTY_RECORD);

    // JSON としては読めるが、記録の形でない
    setActivePinia(createPinia());
    localStorageMock.setItem(EARLY_MATE_PROGRESS_KEY, "null");
    expect(useEarlyMateProgressStore().recordOf(p1)).toEqual(EMPTY_RECORD);
  });

  it("挑戦した問題の数と、受けを当てた問題の数を数える", () => {
    const store = useEarlyMateProgressStore();
    store.add(p1, { defenseTried: 1, defenseRight: 1 });
    store.add(p2, { defenseTried: 1, defenseRight: 0 });
    expect(store.summary([p1, p2, problem(3, "H8 H9 I8")])).toEqual({
      total: 3,
      tried: 2,
      defenseRight: 1,
      mateSolved: 0,
      mateShortest: 0,
    });
  });

  it("詰みを達成した問題の数と、最短で達成した問題の数を数える", () => {
    const store = useEarlyMateProgressStore();
    store.add(p1, { mateTried: 1, mateSolved: 1, mateShortest: 1 });
    store.add(p2, { mateTried: 1, mateSolved: 1 });
    expect(store.summary([p1, p2])).toMatchObject({
      mateSolved: 2,
      mateShortest: 1,
    });
  });

  it("古い形の記録（mateShortest が無い）に足しても、数が壊れない", () => {
    const store = useEarlyMateProgressStore();
    store.add(p1, { mateTried: 1, mateSolved: 1 });
    // 保存された記録から mateShortest を抜き、古い形にする
    const saved = JSON.parse(
      localStorageMock.getItem(EARLY_MATE_PROGRESS_KEY) ?? "{}",
    ) as Record<string, Record<string, number>>;
    for (const record of Object.values(saved)) {
      delete record.mateShortest;
    }
    localStorageMock.setItem(EARLY_MATE_PROGRESS_KEY, JSON.stringify(saved));

    setActivePinia(createPinia());
    const reloaded = useEarlyMateProgressStore();
    reloaded.add(p1, { mateTried: 1, mateSolved: 1, mateShortest: 1 });
    expect(reloaded.recordOf(p1)).toEqual({
      defenseTried: 0,
      defenseRight: 0,
      mateTried: 2,
      mateSolved: 2,
      mateShortest: 1,
    });
  });

  describe("最後に開いた問題", () => {
    const p3 = problem(3, "H8 H9 I8");
    const pool = [p1, p2, p3];

    it("初めて（記録が無い）なら 1 問目から", () => {
      expect(useEarlyMateProgressStore().resumeFrom(pool)?.id).toBe(1);
    });

    it("開いた問題を終えていなければ、作り直してもその問題から", () => {
      useEarlyMateProgressStore().markOpened(p2);
      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        EARLY_MATE_LAST_KEY,
        expect.any(String),
      );

      setActivePinia(createPinia());
      expect(useEarlyMateProgressStore().resumeFrom(pool)?.id).toBe(2);
    });

    it("開いた問題を終えていれば、作り直すと次の問題から", () => {
      const store = useEarlyMateProgressStore();
      store.markOpened(p2);
      store.markFinished(p2);

      setActivePinia(createPinia());
      expect(useEarlyMateProgressStore().resumeFrom(pool)?.id).toBe(3);
    });

    it("終えた問題を開き直したら、終えていない扱いに戻る", () => {
      const store = useEarlyMateProgressStore();
      store.markFinished(p2);
      store.markOpened(p2);
      expect(store.resumeFrom(pool)?.id).toBe(2);
    });

    it("盤の向きが違っても、同じ局面の問題から", () => {
      useEarlyMateProgressStore().markOpened(problem(9, "H8 G9 G7 I8"));
      expect(useEarlyMateProgressStore().resumeFrom(pool)?.id).toBe(2);
    });

    it("保存の内容が壊れていたら、1 問目から", () => {
      localStorageMock.setItem(EARLY_MATE_LAST_KEY, "{壊れた");
      expect(useEarlyMateProgressStore().resumeFrom(pool)?.id).toBe(1);

      setActivePinia(createPinia());
      localStorageMock.setItem(EARLY_MATE_LAST_KEY, '{"key":1}');
      expect(useEarlyMateProgressStore().resumeFrom(pool)?.id).toBe(1);
    });
  });
});
