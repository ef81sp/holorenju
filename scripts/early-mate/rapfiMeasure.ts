/**
 * Rapfi の測定を、候補データの `rapfiLine` の項目と評価の損に直す
 *
 * 測定は手番側の視点。打った後の局面は相手の手番なので、符号を返して打つ側の視点にする。
 * 局面を作るスクリプト（リポジトリ外）と、出題局面までの各手の測定（slack-probe）は、
 * ここを通して同じ形にする。
 */
import type { EarlyMateCandidate } from "../types/earlyMate.ts";

export type LineEntry = NonNullable<EarlyMateCandidate["rapfiLine"]>[number];

/** Rapfi の測定のうち、値に使う部分 */
export interface RapfiReading {
  /** 手番側視点の数値の評価（詰み表記で終わったときは古い値なので使わない） */
  evalStm: number;
  /** 手番側視点の詰み手数（五まで。正なら手番側の勝ち）。数値の評価で終わったら null */
  mate: number | null;
}

/** 詰みを写す値の基準。詰みは数値の評価より必ず大きく（小さく）なる */
export const MATE_VALUE = 30000;

/** 測定を 1 本の値にする（手番側視点）。n 手の詰みは ±(MATE_VALUE − n)。 */
export function rapfiValue({ evalStm, mate }: RapfiReading): number {
  return mate === null
    ? evalStm
    : Math.sign(mate) * (MATE_VALUE - Math.abs(mate));
}

/**
 * 打つ前の局面の測定と、打った後の局面の測定から、打つ側の視点の項目を作る。
 */
export function toLineEntry(
  { ply, best }: { ply: number; best: string },
  before: RapfiReading,
  after: RapfiReading,
): LineEntry {
  return {
    ply,
    best,
    before: before.mate,
    after: after.mate === null ? null : -after.mate,
    beforeEval: rapfiValue(before),
    afterEval: -rapfiValue(after),
  };
}

/**
 * 評価を勝率に直す係数。仮置き（Rapfi 側の換算係数は確かめていない）。試行で損の分布を
 * 見て、MARGIN と合わせて決める。係数が小さいと、評価が ±1000 を超えたあたりで勝率が
 * 0 か 1 に張り付き、勝ち側・負け側の悪手の損が小さく出る（判定が互角付近でしか効かない）。
 */
export const WIN_RATE_SCALE = 200;

const winRate = (value: number): number =>
  1 / (1 + Math.exp(-value / WIN_RATE_SCALE));

/**
 * 評価の損（勝率の差）。打つ前の局面の値（= 最善手を打ったときの値）から、
 * 打った後の値がどれだけ下がったか。評価を測っていない項目は誤りとして止める。
 */
export function winRateLoss({
  ply,
  beforeEval,
  afterEval,
}: Pick<LineEntry, "ply" | "beforeEval" | "afterEval">): number {
  if (beforeEval === undefined || afterEval === undefined) {
    throw new Error(`評価を測っていない手がある（${ply} 手目）`);
  }
  return winRate(beforeEval) - winRate(afterEval);
}

/** Rapfi に局面（棋譜）を聞いた結果 */
export interface RapfiAnswer extends RapfiReading {
  /** 最善手（無ければ null） */
  best: string | null;
  /** 思考中に評価を受け取ったか。false で詰みも無ければ、評価は使えない */
  evalSeen: boolean;
}

/** 受けが決まる局面をたどる上限（四追いの続く長さより十分大きく） */
const MAX_FORCED_PLIES = 20;

/**
 * 局面を測る。相手の四を止めるしかない局面では Rapfi が評価を返さず受けだけを打つので、
 * 受けた後の局面を測り、1 手戻して使う（評価は符号を返し、詰みは手数を 1 足して符号を返す）。
 */
export async function measurePosition(
  analyze: (moves: string) => Promise<RapfiAnswer>,
  moves: string,
  depth = 0,
): Promise<RapfiReading & { best: string | null }> {
  const answer = await analyze(moves);
  if (answer.mate !== null || answer.evalSeen) {
    return { best: answer.best, evalStm: answer.evalStm, mate: answer.mate };
  }
  if (answer.best === null || depth >= MAX_FORCED_PLIES) {
    throw new Error(`評価の返らない局面: ${moves}`);
  }
  const after = await measurePosition(
    analyze,
    `${moves} ${answer.best}`,
    depth + 1,
  );
  return {
    best: answer.best,
    evalStm: -after.evalStm,
    mate:
      after.mate === null
        ? null
        : -Math.sign(after.mate) * (Math.abs(after.mate) + 1),
  };
}
