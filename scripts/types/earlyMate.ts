/**
 * 序盤即詰み問題の選別の入力（scripts/data/early-mate-candidates.json）
 *
 * 採掘（自前の探索）と Rapfi の測定の結果。選別（scripts/early-mate/selectProblems.ts）
 * だけが使う。出題する問題の型は src/types/earlyMate.ts。
 */
import type { MateKind, ThreeShape } from "@/types/earlyMate";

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
}
