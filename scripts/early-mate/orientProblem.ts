/**
 * 問題の盤の向きを揃える
 *
 * 同じ局面は、天元（H8）を中心とする回転・鏡映で 8 通りに打てる。出題の向きを、
 * 連珠の珠形図の標準（白 2 が直打ちなら H9、間打ちなら I9。黒 3 は珠形の位置）に
 * 揃える（ボス指示 2026-12-03）。黒 3 が対称軸の上にあって変換が 2 つ残るとき
 * （寒星など）は、写した棋譜が辞書順で小さいほうを選ぶ。
 *
 * 成績の記録は対称形をまとめたキー（canonicalKey）なので、向きを変えても引き継がれる。
 */
import { D4_TRANSFORMS, type CoordTransform } from "@/logic/boardSymmetry";
import { getJushuPositions } from "@/logic/cpu/opening";
import { formatMove, parseMove } from "@/logic/gameRecordParser";

import type { UnbakedProblem } from "../types/earlyMate.ts";

type Problem = Omit<UnbakedProblem, "id">;

/** 問題の座標をすべて、向きを揃えた座標に写す（勝ち手順 line を付ける前に使う）。 */
export function orientProblem<T extends Problem>(problem: T): T {
  const standard = getJushuPositions(problem.jushu, true);
  if (!standard) {
    throw new Error(`未知の珠形: ${problem.jushu}`);
  }
  const firstThree = problem.moves.split(" ").slice(0, 3);
  const target = standard.map(formatMove).join(" ");
  const candidates = D4_TRANSFORMS.map(({ transform }) =>
    mapProblem(problem, transform),
  ).filter((p) => p.moves.split(" ").slice(0, 3).join(" ") === target);
  // ロケールに依らない、文字コードでの比較
  const [best] = candidates.toSorted(
    (a, b) => Number(a.moves > b.moves) - Number(a.moves < b.moves),
  );
  if (!best) {
    throw new Error(
      `珠形 ${problem.jushu} と 3 手目まで（${firstThree.join(" ")}）が合わない`,
    );
  }
  return best;
}

function mapProblem<T extends Problem>(
  problem: T,
  transform: CoordTransform,
): T {
  const move = (text: string): string => {
    const { row, col } = parseMove(text);
    return formatMove(transform(row, col));
  };
  const line = (text: string): string =>
    text === "" ? text : text.split(" ").map(move).join(" ");
  return {
    ...problem,
    moves: line(problem.moves),
    right: problem.right.map(move),
    rightNatsu: problem.rightNatsu.map(move),
    rightMate: Object.fromEntries(
      Object.entries(problem.rightMate).map(([m, mate]) => [move(m), mate]),
    ),
    mistakes: problem.mistakes.map((m) => ({
      ...m,
      move: move(m.move),
      seq: line(m.seq),
    })),
    losing: problem.losing.map((l) => ({ ...l, move: move(l.move) })),
  };
}
