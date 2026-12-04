/**
 * 序盤即詰み問題の画面の進行（`earlyMateFlow`）と第 2 段（`mateStage`）が共に使う型
 */
import type { Position } from "@/types/game";

import { isSamePosition } from "@/logic/cpu/core/boardUtils";

/** 盤に出す印。 */
export interface FlowMark {
  /** 種類と位置から作る（毎回変わる id にすると、盤が印を作り直す） */
  id: string;
  position: Position;
  kind: "right" | "mistake" | "hint" | "forbidden";
}

/** 盤に出す石。 */
export interface FlowStone {
  position: Position;
  color: "black" | "white";
  /** 石に書く文字（手数。答えた石は「正」か「誤」、誤着の石は「誤」） */
  label: string;
}

export interface FlowDelays {
  /** 攻め手を置いてから、受けの応手を置くまで */
  reply: number;
  /** 手順の再生で、次の攻め手を置くまで */
  replay: number;
  /** 設定「受けの後、続けて詰みを打つ」で、答え合わせから詰みへ進むまで */
  autoMate: number;
  /** 探索がこれより長引いたら「考え中」を出す */
  thinking: number;
  /** 禁手の印を出しておく時間 */
  forbiddenMark: number;
}

export const DEFAULT_DELAYS: FlowDelays = {
  reply: 400,
  replay: 600,
  autoMate: 1500,
  thinking: 300,
  forbiddenMark: 1000,
};

/** カットイン。win = あっぱれ、lose = ざんねん */
export type FlowCutin = "win" | "lose";

export const markAt = (
  kind: FlowMark["kind"],
  position: Position,
): FlowMark => ({
  id: `${kind}-${position.row}-${position.col}`,
  position,
  kind,
});

/** 盤の印が、その点にあるか。 */
export function hasMark(
  marks: FlowMark[],
  kind: FlowMark["kind"],
  position: Position,
): boolean {
  return marks.some(
    (mark) => mark.kind === kind && isSamePosition(mark.position, position),
  );
}
