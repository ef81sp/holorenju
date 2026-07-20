/**
 * 指導対局モードの評価前スキップ判定（同期・メインスレッド）
 *
 * docs/coach-mode/01-phase1-evaluator.md §2.5。
 *
 * 珠型内・ブック内の手は評価リクエスト自体を出さない。ブック判定は評価結果に
 * 依存させず、`openingBook.isBookMove`（同期API）を評価前に呼ぶ。前提として
 * 対局開始時の warmup で `preloadOpeningBook` を await 済みにしておくこと
 * （未ロード時は isBookMove が false を返すため、スキップされず評価に回る）。
 */

import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";
import { isOpeningMove } from "@/logic/reviewLogic";

import { isWithinBookRange } from "../bookGate";
import { isBookMove } from "../openingBook";

/**
 * この手を指導評価の対象から外すべきか。
 *
 * @param moveHistory スペース区切りの棋譜（moveIndex の手を含む）
 * @param moveIndex 評価対象の手のインデックス（0始まり）
 */
export function shouldSkipCoaching(
  moveHistory: string,
  moveIndex: number,
): boolean {
  // 珠型（開局）はスキップ。reviewQueue の isOpeningMove 規則と共用（§2.5）。
  if (isOpeningMove(moveIndex)) {
    return true;
  }

  const moves = moveHistory.trim().split(/\s+/);
  const played = moves[moveIndex];
  if (!played) {
    return false;
  }

  // ブックスキップは coach 独自の追加規則（reviewQueue はブックを見ていない）。
  const color = moveIndex % 2 === 0 ? "black" : "white";
  if (!isWithinBookRange(color, moveIndex)) {
    return false;
  }
  const { board } = createBoardFromRecord(moves.slice(0, moveIndex).join(" "));
  return isBookMove(board, color, parseMove(played));
}
