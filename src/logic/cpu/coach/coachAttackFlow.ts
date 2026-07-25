/**
 * 最善手からの攻めの流れを言語化する（docs/coach-mode/06）。
 *
 * prospect の内訳は「1手先の点」しか見ないため、「この後こう攻めて四三に
 * 持ち込める」という数手先の筋を語れない。予想手順（PV）は探索結果として
 * すでに手元にあるので、それを盤面になぞって**自分の手が何を作るか**を
 * 既存の同期判定（threatAdapter）で見る。追加の探索はしない。
 *
 * 単独の四で終わる筋は攻めとして語らない（連珠では相手が受けて終わり。
 * 04 §3.2 の語彙分離と同じ理由）。活三・四三・達四が並んで初めて「攻めが
 * 続く」と言える。
 */

import type { BoardState, Position } from "@/types/game";

import {
  classifyThreat,
  createsFourThree,
} from "@/logic/cpu/wasm/threatAdapter";

/** 攻め手1つぶんの形。 */
export interface AttackStep {
  position: Position;
  /**
   * その手が作る形（連珠用語）。何も作らない手は null。
   *
   * 盤には手順として全手を番号付きで出し、セリフでは形のある手だけを語る
   * （提示手が形を作らなくても、起点として盤に出さないと「ここに打て」と
   * 言った手が手順から消えて混乱する）。
   */
  shape: string | null;
}

/** 流れとして語るために必要な「攻めが続く形」。四だけの筋は語らない。 */
const CONTINUING_SHAPES = new Set(["四三", "活三", "達四"]);

/** 盤に出す攻め手の上限（吹き出しは 2〜3 行しか入らない）。 */
const MAX_STEPS = 3;

/**
 * その手が作る形を連珠用語で返す（語れないなら null）。
 *
 * `board` は破壊的に変更したあと必ず元に戻す。
 */
function shapeOf(
  board: BoardState,
  position: Position,
  color: "black" | "white",
): string | null {
  const line = board[position.row];
  if (!line || line[position.col] !== null) {
    return null;
  }
  // 四三は空き点前提の判定なので置く前に見る。
  const fourThree = createsFourThree(board, position.row, position.col, color);
  line[position.col] = color;
  const { createsFour, createsOpenThree } = classifyThreat(
    board,
    position.row,
    position.col,
    color,
  );
  line[position.col] = null;
  if (fourThree) {
    return "四三";
  }
  if (createsOpenThree) {
    return "活三";
  }
  if (createsFour) {
    return "四";
  }
  return null;
}

/**
 * 予想手順をなぞって、自分の攻め手が作る形を並べる。
 *
 * @param boardBeforeMove 着手前の盤面（この関数は破壊的に変更しない）
 * @param principalVariation `[自分, 相手, 自分, …]` の交互列（先頭 = 最善手）
 * @param myColor 自分の石色
 * @returns 攻めが続く形（活三/四三/達四）を含むときだけ手の並びを返す。
 *   四だけで終わる筋・語れる形が無い筋は空配列。
 */
export function describeAttackFlow(
  boardBeforeMove: BoardState,
  principalVariation: readonly Position[],
  myColor: "black" | "white",
): AttackStep[] {
  const board = boardBeforeMove.map((line) => [...line]);
  const opponent = myColor === "black" ? "white" : "black";
  const steps: AttackStep[] = [];

  for (const [index, position] of principalVariation.entries()) {
    const color = index % 2 === 0 ? myColor : opponent;
    const line = board[position.row];
    if (!line || line[position.col] !== null) {
      // PV が現局面と食い違っている（相手の受けが別の点など）。そこで打ち切る。
      break;
    }
    if (index % 2 === 0) {
      steps.push({ position, shape: shapeOf(board, position, color) });
    }
    line[position.col] = color;
  }

  // 攻めが続く形が1つも無い筋・手が1つしかない筋は「流れ」として語らない。
  const trimmed = steps.slice(0, MAX_STEPS);
  if (trimmed.length < 2) {
    return [];
  }
  if (
    !trimmed.some((s) => s.shape !== null && CONTINUING_SHAPES.has(s.shape))
  ) {
    return [];
  }
  return trimmed;
}
