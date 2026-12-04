/**
 * 序盤即詰み問題（docs/plans/early-mate-problems-2026-12-02.md）
 *
 * 用語:
 * - 誤着: 相手の活三を止めたが、打った後に相手の即詰みが生じる手
 * - 正着: 相手の活三を止め、即詰みを避ける手
 * - 詰み: 相手が止められない四（棒四・四四）を作ること。五ができるところまでは数えない
 * - 詰み手数: その手を打った後、相手が止められない四を作るまでの手数（相手と自分の手を
 *   両方数える奇数。11 = 相手の 6 手目）。Rapfi が見つけた詰み（五まで）の手数から 2 を
 *   引いたもので、受けが最善を尽くしてもこの手数以内に詰む、という上限
 * - 即詰み: 詰み手数が 11 以下
 */

import type { Position } from "./game";

/** 止める対象の形。 */
export type ThreeShape = "三" | "トビ三";

/** 自前の探索が見つけた詰みの種類（VCF = 四追い、VCT = 追い詰め）。 */
export type MateKind = "VCF" | "VCT";

/** 出題する誤着。 */
export interface EarlyMateMistake {
  /** 誤着（"H8" 形式） */
  move: string;
  kind: MateKind;
  /** 詰み手数 */
  mate: number;
  /**
   * 採掘時の詰み手順（空白区切り）。攻め手から始まり、攻め側の決め手（止められない四
   * など）で終わる。1 本の筋なので、長さは詰み手数と一致しない。検査は通していない
   */
  seq: string;
  /**
   * 誤着の後の局面（第 2 段の最初の局面）の勝ち手順（空白区切り）。問題データを作る
   * ときに Rapfi に攻めと受けを打たせて取ったもの（scripts/early-mate/bakeLines.ts）。
   * 長さは詰み手数（mate）と同じ。反撃の四で崩れないことを、検査（verifyLine）か、
   * それに落ちた手順は Rapfi で確かめてある。攻め手から始まり、止められない四で終わる。
   * 攻め手には、四・三・ミセ手のどれでもない手（相手の四の止めなど）も入る。
   * 画面は最初の局面ではこれを使い、探索しない
   */
  line: string;
}

/** 出題はしないが、打つと負ける止め手。 */
export interface EarlyMateLosingMove {
  move: string;
  /** 詰み手数（測っていなければ null） */
  mate: number | null;
}

export interface EarlyMateProblem {
  /** 問番号（1 始まり。選別をやり直すと変わる） */
  id: number;
  /** 出題局面までの棋譜（黒白交互、空白区切り）。受ける側は次の手番 */
  moves: string;
  /** 珠形名（直接・間接は珠形の表から導く） */
  jushu: string;
  shape: ThreeShape;
  /** 正着 */
  right: string[];
  /** 正着のうち夏止めのもの */
  rightNatsu: string[];
  /** 正着を打った後の詰み手数（見つかっていなければ null） */
  rightMate: Record<string, number | null>;
  /** 出題する誤着（詰み手数の短い順） */
  mistakes: EarlyMateMistake[];
  /** 出題しないが負ける止め手 */
  losing: EarlyMateLosingMove[];
}

/**
 * 第 2 段の探索の口。返す手順は、検査（相手の反撃の四で崩れないか）を通ったものだけ。
 * 判定（src/logic/earlyMate/attackJudge）が使い、画面では worker 越しの窓口
 * （src/logic/cpu/earlyMate/earlyMateClient）が実装する。
 */
export interface EarlyMateSearcher {
  /** `move` から始まる勝ち手順。無ければ null */
  findWinFrom(history: string, move: Position): Promise<Position[] | null>;
}

/**
 * 探索の worker（earlyMate.worker）への要求。局面は棋譜の文字列で渡す
 * （worker は状態を持たない）。
 *
 * - warmup: WASM を読み込むだけ
 * - reply: 手番側（CPU）の手
 * - findWin: 局面（攻め番）の勝ち手順（ヒントの探索）
 * - findWinFrom: move から始まる勝ち手順
 */
export type EarlyMateWorkerRequest =
  | { earlyMate: "warmup" }
  | { earlyMate: "reply"; requestId: number; history: string }
  | { earlyMate: "findWin"; requestId: number; history: string }
  | {
      earlyMate: "findWinFrom";
      requestId: number;
      history: string;
      move: Position;
    };

/** worker の応答。line は検査済みの勝ち手順（無ければ、または失敗したら null）。 */
export type EarlyMateWorkerResponse =
  | { mode: "earlyMateWarmup" }
  | { mode: "earlyMateLine"; requestId: number; line: Position[] | null }
  | { mode: "earlyMateReply"; requestId: number; move: Position | null };

/**
 * 第 2 段の探索の口。画面の進行はこれにだけ依存する。worker 越しの窓口
 * （src/logic/cpu/earlyMate/earlyMateClient）が実装する。
 *
 * どちらも、失敗や打ち切り（窓口の reset）のときは null で終わる。呼ぶ側は、自分が
 * 古くなっていないかを確かめてから結果を使う。
 */
export interface EarlyMateEngine {
  /** 棋譜の局面で、手番側（CPU＝受け側）の手 */
  reply(history: string): Promise<Position | null>;
  /** 棋譜の局面（攻め番）の勝ち手順（ヒントの探索）。無ければ null */
  findWin(history: string): Promise<Position[] | null>;
}
