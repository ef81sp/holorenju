/**
 * 即五チェック（純関数）
 *
 * 利用元:
 * - 指導対局モードの「五の見逃し」早期パス（useCoachGameFlow）。fullEval は
 *   詰み検出サブパスのテールが長く実測 10〜18 秒かかる局面があり（2026-07-25
 *   の実プレイ）、デッドライン超過で**そこに打てば五だった**という一番
 *   わかりやすい見逃しが流れていたため、探索を待たずに判定する。
 * - 候補手検証の即五ガード（review/forcedLossCheck）。五は四に優先するため、
 *   相手の即五が残る候補手はカウンター四があっても負け（2026-08-02 の実プレイ）。
 *
 * 五の点は空点を1つずつ置いて `checkWin` を見るだけで分かる（探索不要・盤1枚の
 * 全走査で足りる）。判定は `renjuRules` の `checkWin` に委ねる（連珠ルールの
 * 実装をここに複製しない）。
 */

import type { BoardState, Position } from "@/types/game";

import { checkWin, type PlayerColor } from "@/logic/renjuRules";

/**
 * `color` が今すぐ五を作れる空点を1つ返す（無ければ null）。
 *
 * 黒の長連は五ではないため `checkWin`（ちょうど五）の判定に従う。禁手の考慮も
 * `checkWin` 側の契約に従い、ここでは行わない。
 */
export function findImmediateWin(
  board: BoardState,
  color: PlayerColor,
): Position | null {
  for (let row = 0; row < board.length; row++) {
    const line = board[row];
    if (!line) {
      continue;
    }
    for (let col = 0; col < line.length; col++) {
      if (line[col] !== null) {
        continue;
      }
      line[col] = color;
      const won = checkWin(board, { row, col }, color);
      line[col] = null;
      if (won) {
        return { row, col };
      }
    }
  }
  return null;
}

/**
 * 実手が「五の見逃し」かどうか。
 *
 * 着手前の盤で五の点があり、実手がその点でないときだけ真。実手自体が五なら
 * 見逃しではない（勝った手に説教しない）。
 *
 * @param boardBeforeMove 実手を打つ前の盤面（この関数は破壊的に変更しない）
 */
export function findMissedImmediateWin(
  boardBeforeMove: BoardState,
  color: PlayerColor,
  playedMove: Position,
): Position | null {
  const winPoint = findImmediateWin(boardBeforeMove, color);
  if (!winPoint) {
    return null;
  }
  if (winPoint.row === playedMove.row && winPoint.col === playedMove.col) {
    return null;
  }
  return winPoint;
}
