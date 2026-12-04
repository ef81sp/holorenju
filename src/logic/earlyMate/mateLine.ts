/**
 * 第 2 段の、いまの局面の勝ち手順（攻め手から始まる、攻めと受けの交互）
 *
 * 出所は 2 つ:
 * - baked: 問題データに焼き込んだ手順（Rapfi の読み）。攻めがこの初手なら、CPU の
 *   受けも手順の 2 手目（Rapfi の最善）にする
 * - searched: ヒントのために自前の探索で探した手順。受けは CPU が決め、手順の 2 手目と
 *   同じなら残りを使い続ける
 *
 * 手順が無い状態も 2 つ持つ。unknown はまだ探していない、none は探したが無かった
 * （次の着手まで探し直さない）。
 */
import type { Position } from "@/types/game";

import { isSamePosition } from "@/logic/cpu/core/boardUtils";
import { parseMove } from "@/logic/gameRecordParser";

export type MateLine =
  | { source: "baked" | "searched"; moves: Position[] }
  | { source: "none" }
  | { source: "unknown" };

const UNKNOWN: MateLine = Object.freeze({ source: "unknown" });

/** 焼き込んだ手順（空白区切り）から作る。 */
export function bakedLine(line: string): MateLine {
  return { source: "baked", moves: line.split(" ").map(parseMove) };
}

/** 攻めが焼き込んだ手順の初手なら、その受け（手順の 2 手目）。それ以外は null。 */
export function replyOf(line: MateLine, attack: Position): Position | null {
  if (line.source !== "baked") {
    return null;
  }
  const [first, reply] = line.moves;
  return first && reply && isSamePosition(first, attack) ? reply : null;
}

/** 攻めと受けを打った後の手順。手順どおりなら残りを、外れたら unknown を返す。 */
export function advance(
  line: MateLine,
  attack: Position,
  reply: Position,
): MateLine {
  if (line.source !== "baked" && line.source !== "searched") {
    return UNKNOWN;
  }
  const [first, second, ...rest] = line.moves;
  const onLine =
    first !== undefined &&
    second !== undefined &&
    isSamePosition(first, attack) &&
    isSamePosition(second, reply);
  return onLine && rest.length > 0
    ? { source: line.source, moves: rest }
    : UNKNOWN;
}

/** ヒントに示す手（手順の初手）。手順が無ければ null。 */
export function hintOf(line: MateLine): Position | null {
  return "moves" in line ? (line.moves[0] ?? null) : null;
}
