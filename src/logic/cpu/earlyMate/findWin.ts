/**
 * 勝ち手順の探索（序盤即詰み問題の第 2 段）
 *
 * 返すのは、検査（`verifyLine`）を通った手順だけ。ミセ手・両ミセからの勝ちは
 * 使わない: 追い詰めの攻め手は四と活三だけで、判定（`attackJudge`）の分類と揃う。
 */
import type { BoardState, Position } from "@/types/game";

import type { Color } from "../coach/coachBoard";
import type { WasmSearchEngine } from "../wasm/searchEngine";

import {
  wasmFindVCFSequence,
  wasmFindVCFSequenceFromFirstMove,
  wasmFindVCTSequence,
  wasmFindVCTSequenceFromFirstMove,
  wasmFindVCTSequenceStrict,
} from "../review/wasmAdapters";
import { EARLY_MATE_LIMITS, type EarlyMateLimits } from "./earlyMateLimits";
import { verifyLine } from "./verifyLine";

type Candidate = () => { sequence: Position[] } | null;

/** 候補を順に試し、検査を通った最初の手順を返す。 */
function firstVerified(
  board: BoardState,
  attacker: Color,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits,
  candidates: Candidate[],
): Position[] | null {
  for (const candidate of candidates) {
    const found = candidate();
    if (
      found &&
      found.sequence.length > 0 &&
      verifyLine(board, attacker, found.sequence, engine, limits.verifyMs)
    ) {
      return found.sequence;
    }
  }
  return null;
}

/**
 * 局面（攻め番）の勝ち手順。検査を通るものが無ければ null。
 *
 * 四追い → 追い詰め（厳しい側）→ 追い詰め（通常の側）の順に探す。厳しい側は本来
 * 「相手の詰みの判定」用（review/wasmAdapters.ts）だが、ここでは誤った詰みを
 * 出さないために先に試す。
 *
 * @param board 攻め番の盤（探索中に一時的に石を置くが、戻して返す）
 */
export function findWin(
  board: BoardState,
  attacker: Color,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): Position[] | null {
  return firstVerified(board, attacker, engine, limits, [
    () => wasmFindVCFSequence(engine, board, attacker, limits.vcf),
    () => wasmFindVCTSequenceStrict(engine, board, attacker, limits.vct),
    () => wasmFindVCTSequence(engine, board, attacker, limits.vct),
  ]);
}

/**
 * `move` から始まる勝ち手順。検査を通るものが無ければ null。
 *
 * 初手を指定した四追い → 追い詰めの順に探す。受けの石が四になる場合（止めた石の
 * 反撃）は Zig が手順の中で処理するので、返った手順の 2 手目が受け、3 手目以降が
 * 続きになる。
 *
 * この探索には取りこぼしがある（受けが同時に自分の四追いを作る場合など）。
 * 取りこぼした手は「見つからない」になる。
 */
export function findWinFrom(
  board: BoardState,
  attacker: Color,
  move: Position,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): Position[] | null {
  return firstVerified(board, attacker, engine, limits, [
    () =>
      wasmFindVCFSequenceFromFirstMove(
        engine,
        board,
        move,
        attacker,
        limits.vcfFrom,
      ),
    () =>
      wasmFindVCTSequenceFromFirstMove(
        engine,
        board,
        move,
        attacker,
        limits.vctFrom,
      ),
  ]);
}
