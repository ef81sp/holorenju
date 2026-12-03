/**
 * 序盤即詰み問題の選別の入力（scripts/data/early-mate-candidates.json）
 *
 * 採掘（自前の探索）と Rapfi の測定の結果。選別（scripts/early-mate/selectProblems.ts）
 * だけが使う。出題する問題の型は src/types/earlyMate.ts。
 */
import type {
  EarlyMateMistake,
  EarlyMateProblem,
  MateKind,
  ThreeShape,
} from "@/types/earlyMate";

/** 勝ち手順（line）を付ける前の誤着。 */
export type UnbakedMistake = Omit<EarlyMateMistake, "line">;

/** 勝ち手順（line）を付ける前の問題（選別の出力）。 */
export type UnbakedProblem = Omit<EarlyMateProblem, "mistakes"> & {
  mistakes: UnbakedMistake[];
};

export interface EarlyMateCandidate {
  moves: string;
  jushu: string;
  shape: ThreeShape;
  /** 自前の探索では詰みが見つからなかった止め手 */
  right: {
    move: string;
    natsu: boolean;
    /** Rapfi が測った詰み手数（測定ごと。詰みなしは null） */
    rapfiMates: (number | null)[];
  }[];
  /** 自前の探索で詰みが見つかった止め手 */
  mistakes: {
    move: string;
    kind: MateKind;
    /** 自前の探索の詰み手順（攻め手から始まり、攻め側の決め手まで。1 本の筋） */
    seq: string;
    rapfiMates: (number | null)[];
  }[];
  /** 採掘で負けと分かっているが出題しない止め手（トビ三の外止め・夏止め） */
  otherLosing: string[];
  /**
   * 出題局面までの棋譜の各手（4 手目以降）の、Rapfi の測定。詰み手数は五ができるまでで、
   * 打つ側から見て正は勝ち、負は負け、詰みなしは null。各手 5 秒で測った値（各手 5 秒の
   * 全手測定と全項目が一致することを 2026-12-03 に照合済み）。測っていない候補は undefined。
   */
  rapfiLine?: {
    /** 何手目か（1 始まり） */
    ply: number;
    /** 打つ前の局面の最善手 */
    best: string;
    /** 打つ前の、打つ側の詰み手数 */
    before: number | null;
    /** 打った後の、打つ側の詰み手数 */
    after: number | null;
    /** 打つ前の、打つ側の評価（詰みは ±(30000 − 手数)。rapfiMeasure.ts の rapfiValue） */
    beforeEval?: number;
    /** 打った後の、打つ側の評価 */
    afterEval?: number;
  }[];
}
