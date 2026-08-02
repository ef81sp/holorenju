/**
 * 実手の対比説明（betterMove の「自分の手の何が足りなかったか」）。
 *
 * docs/coach-mode/07-explanation-views.md。betterMove は最善手の良さしか語らず、
 * 自分の打った手の問題が学べないため、根拠を持って判定できる2パターンだけを
 * 1文で言語化する（無理な言語化をしない方針。判定できないときは沈黙）。
 *
 * 追加の探索はしない。既存の同期判定（`coachAttackFlow.shapeOf` / 相手脅威検出）
 * を実手に適用するだけ。
 */

import type { BoardState, Position } from "@/types/game";

import { detectOpponentThreats } from "@/logic/cpu/wasm/threatAdapter";

import { CONTINUING_SHAPES, shapeOf } from "./coachAttackFlow";

/**
 * 実手の評価。
 *
 * - `aimless`: 自分の形も作らず、相手の主要な脅威点も消していない（浮いた手）
 * - `shapeButWrongTiming`: 形（活三/四三/達四）は作ったが、最善手と大差がある
 * - `null`: 上記どちらでもない（四を作った・受けに働いた等）。言えることが無いので沈黙
 */
export type PlayedAssessment =
  | { kind: "aimless" }
  | { kind: "shapeButWrongTiming"; shape: string }
  | null;

/**
 * 実手の座標が、相手側の主要な脅威点（活四/止め四/活三）を消しているかを見る。
 *
 * prospect 差分（`analyzeProspectDiff`）は最善手が消せる点しか見ないため、実手側の
 * 判定には使えない。より単純に、相手色から見た脅威点（着手前の盤で検出）に実手の
 * 座標が含まれるかどうかで「受けに働いたか」を判定する。
 */
function blocksOpponentThreat(
  boardBeforeMove: BoardState,
  playedMove: Position,
  opponentColor: "black" | "white",
): boolean {
  const threats = detectOpponentThreats(boardBeforeMove, opponentColor);
  return [...threats.openFours, ...threats.fours, ...threats.openThrees].some(
    (p) => p.row === playedMove.row && p.col === playedMove.col,
  );
}

/**
 * 実手の問題を判定する（純関数・同期）。
 *
 * @param boardBeforeMove 着手前の盤面（この関数は破壊的に変更しない。内部で
 *   `shapeOf` に渡すが、`shapeOf` 自体が置いた石を必ず元に戻す）
 */
export function assessPlayedMove(
  boardBeforeMove: BoardState,
  playedMove: Position,
  playerColor: "black" | "white",
): PlayedAssessment {
  const shape = shapeOf(boardBeforeMove, playedMove, playerColor);
  if (shape !== null) {
    // 四は「形」として持ち上げない（攻めの流れと同じ方針）。四三/活三/達四のみ
    // 「形は作った」と言える。
    return CONTINUING_SHAPES.has(shape)
      ? { kind: "shapeButWrongTiming", shape }
      : null;
  }

  const opponentColor = playerColor === "black" ? "white" : "black";
  const blocked = blocksOpponentThreat(
    boardBeforeMove,
    playedMove,
    opponentColor,
  );
  return blocked ? null : { kind: "aimless" };
}
