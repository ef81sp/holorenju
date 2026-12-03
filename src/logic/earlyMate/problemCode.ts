/**
 * 問題を指す、局面から作る値
 *
 * - 正規化キー: 成績の記録のキー。盤の 8 対称形のうち最小の表記（boardSymmetry.ts）。
 * - 符号: パーマリンク（URL の p）に使う 7 文字。正規化キーを FNV-1a（32 ビット）で
 *   縮め、36 進で書く。問題を増やしても、削っても、並べ替えても、同じ局面なら同じ符号。
 *   同梱の問題どうしで重ならないことはテストで確かめる。重なったら、重なった問題の
 *   どちらかを省くか、符号を伸ばす（伸ばすと配ったパーマリンクが切れる）。
 * - 正規化キーの表記（boardSymmetry.ts）を変えると、成績の記録も符号も切れる。
 *   符号の値はテストで固定している。
 */
/* eslint-disable no-bitwise -- ハッシュの計算に必要 */
import { canonicalKey } from "@/logic/boardSymmetry";
import { createBoardFromRecord } from "@/logic/gameRecordParser";

/** 棋譜の局面の正規化キー（盤の向きに依らない）。 */
export function positionKeyOf(moves: string): string {
  const { board, nextColor } = createBoardFromRecord(moves);
  return canonicalKey(board, nextColor as "black" | "white");
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** 棋譜の局面の符号（英小文字と数字の 7 文字）。 */
export function problemCode(moves: string): string {
  let hash = FNV_OFFSET;
  for (const char of positionKeyOf(moves)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(36).padStart(7, "0");
}
