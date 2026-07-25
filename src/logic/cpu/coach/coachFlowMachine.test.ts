/**
 * coachFlowMachine の状態遷移テスト（docs/coach-mode/02 §4）
 */

import { describe, expect, test } from "vitest";

import type { CoachIntervention } from "@/types/coach";
import type { CpuResponse } from "@/types/cpu";

import {
  initialCoachFlowState,
  onAbort,
  onCpuResult,
  onDeadline,
  onEvalResult,
  onProceed,
  onRedo,
  onRewind,
  type CoachFlowEffect,
  type CoachFlowState,
} from "./coachFlowMachine";

const RESPONSE: CpuResponse = {
  position: { row: 7, col: 7 },
  score: 0,
  thinkingTime: 10,
  depth: 3,
};

const INTERVENTION: CoachIntervention = {
  category: "betterMove",
  bestMove: { row: 8, col: 8 },
  playedMove: { row: 3, col: 3 },
  scoreDiff: 500,
};

describe("coachFlowMachine", () => {
  test("初期状態は evaluating", () => {
    expect(initialCoachFlowState().phase).toBe("evaluating");
  });

  describe("介入なし → CPU 応手が解放される", () => {
    test("評価が先に終わり、その後 CPU 応手が届く", () => {
      let state = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onEvalResult(state, null);
      expect(state.phase).toBe("awaitingRelease");
      expect(effects).toEqual([]);

      [state, effects] = onCpuResult(state, RESPONSE);
      expect(state.phase).toBe("settled");
      expect(effects).toEqual([
        { type: "release", response: RESPONSE },
        { type: "settle" },
      ]);
    });

    test("CPU 応手が先に届き、その後評価が介入なしで終わる", () => {
      let state = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onCpuResult(state, RESPONSE);
      expect(state.phase).toBe("evaluating");
      expect(effects).toEqual([]);

      [state, effects] = onEvalResult(state, null);
      expect(state.phase).toBe("settled");
      expect(effects).toEqual([
        { type: "release", response: RESPONSE },
        { type: "settle" },
      ]);
    });
  });

  describe("介入あり → 応手保留 → 「進む」で解放", () => {
    test("CPU 応手が介入前に届いていれば進むで即解放", () => {
      let state: CoachFlowState = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onCpuResult(state, RESPONSE);
      [state, effects] = onEvalResult(state, INTERVENTION);
      expect(state.phase).toBe("intervening");
      expect(effects).toEqual([
        { type: "intervene", intervention: INTERVENTION },
      ]);

      [state, effects] = onProceed(state);
      expect(state.phase).toBe("settled");
      expect(effects).toEqual([
        { type: "release", response: RESPONSE },
        { type: "settle" },
      ]);
    });

    test("CPU 応手が未着で進むを選ぶと到着待ちになり、届いたら解放", () => {
      let state = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onEvalResult(state, INTERVENTION);
      expect(state.phase).toBe("intervening");

      [state, effects] = onProceed(state);
      expect(state.phase).toBe("awaitingRelease");
      expect(effects).toEqual([]);

      [state, effects] = onCpuResult(state, RESPONSE);
      expect(state.phase).toBe("settled");
      expect(effects).toEqual([
        { type: "release", response: RESPONSE },
        { type: "settle" },
      ]);
    });
  });

  describe("介入あり → 「打ち直す」で応手破棄 + undo", () => {
    test("保留 CPU 応手を破棄し undo を要求する", () => {
      let state = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onCpuResult(state, RESPONSE);
      [state, effects] = onEvalResult(state, INTERVENTION);
      [state, effects] = onRedo(state);

      expect(state.phase).toBe("settled");
      expect(state.heldResponse).toBeNull();
      expect(effects).toEqual([{ type: "undo", count: 1 }, { type: "settle" }]);
    });

    test("「その手まで戻る」は敗着までの手数をまとめて取り消す（05 §4）", () => {
      let state = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onCpuResult(state, RESPONSE);
      [state, effects] = onEvalResult(state, INTERVENTION);
      [state, effects] = onRewind(state, 5);

      expect(state.phase).toBe("settled");
      expect(state.heldResponse).toBeNull();
      expect(effects).toEqual([{ type: "undo", count: 5 }, { type: "settle" }]);
    });

    test("介入中でなければ巻き戻さない", () => {
      const state = initialCoachFlowState();
      const [next, effects] = onRewind(state, 5);
      expect(next).toBe(state);
      expect(effects).toEqual([]);
    });
  });

  describe("デッドライン超過 → 介入なしとして続行", () => {
    test("評価未確定でデッドラインが来ると介入なし扱い", () => {
      let state = initialCoachFlowState();
      let effects: readonly CoachFlowEffect[] = [];

      [state, effects] = onCpuResult(state, RESPONSE);
      [state, effects] = onDeadline(state);
      expect(state.phase).toBe("settled");
      expect(effects).toEqual([
        { type: "release", response: RESPONSE },
        { type: "settle" },
      ]);
    });

    test("評価が既に確定していればデッドラインは無効", () => {
      let state = initialCoachFlowState();
      [state] = onEvalResult(state, INTERVENTION);
      const [after, effects] = onDeadline(state);
      expect(after.phase).toBe("intervening");
      expect(effects).toEqual([]);
    });
  });

  describe("中断・勝敗確定 → 後始末のみ", () => {
    test("介入中の中断は保留を破棄し settle のみ", () => {
      let state = initialCoachFlowState();
      [state] = onCpuResult(state, RESPONSE);
      [state] = onEvalResult(state, INTERVENTION);
      const [after, effects] = onAbort(state);
      expect(after.phase).toBe("settled");
      expect(after.heldResponse).toBeNull();
      expect(effects).toEqual([{ type: "settle" }]);
    });

    test("settled 後のイベントは無視される", () => {
      let state = initialCoachFlowState();
      [state] = onEvalResult(state, null);
      [state] = onCpuResult(state, RESPONSE);
      expect(state.phase).toBe("settled");

      // 遅延して届いた評価・CPU 応手・選択はすべて no-op
      expect(onEvalResult(state, INTERVENTION)[1]).toEqual([]);
      expect(onCpuResult(state, RESPONSE)[1]).toEqual([]);
      expect(onProceed(state)[1]).toEqual([]);
      expect(onRedo(state)[1]).toEqual([]);
      expect(onAbort(state)[1]).toEqual([]);
    });
  });
});
