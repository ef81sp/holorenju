/**
 * 焼き込んだ勝ち手順（scripts/data/early-mate-lines.json）の読み書き
 *
 * 誤着の後の局面（第 2 段の最初の局面）の勝ち手順は、問題データを作るときに Rapfi の
 * 読みから取って保存する（bakeLines.ts、決定事項 19・20）。保存は盤の向きに依らない形にする:
 * キーは局面の正規化キー（canonicalKey）、手順はその標準の向きの座標。問題に付けるとき
 * に、問題の向きへ戻す。
 */
import type { EarlyMateProblem } from "@/types/earlyMate";
import type { Position } from "@/types/game";

import {
  canonicalKeyWithTransform,
  inverseTransformPosition,
  transformPosition,
} from "@/logic/boardSymmetry";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import type { UnbakedProblem } from "../types/earlyMate.ts";

/** 正規化キー → 標準の向きの手順（空白区切り）。 */
export type BakedLines = Record<string, string>;

function canonicalOf(history: string): { key: string; transformName: string } {
  const { board, nextColor } = createBoardFromRecord(history);
  return canonicalKeyWithTransform(board, nextColor as "black" | "white");
}

function mapLine(line: string, map: (position: Position) => Position): string {
  return line
    .split(" ")
    .map((move) => formatMove(map(parseMove(move))))
    .join(" ");
}

/** 局面（棋譜）の保存キー。 */
export function lineKey(history: string): string {
  return canonicalOf(history).key;
}

/** 局面（棋譜）の向きの手順を、保存する形（標準の向き）に写す。 */
export function toStoredLine(history: string, line: string): string {
  const { transformName } = canonicalOf(history);
  return mapLine(line, (p) => transformPosition(p, transformName));
}

/** 問題の各誤着に、保存した手順を問題の向きに戻して付ける。 */
export function attachLines(
  problems: UnbakedProblem[],
  lines: BakedLines,
): EarlyMateProblem[] {
  return problems.map((problem) => ({
    ...problem,
    mistakes: problem.mistakes.map((mistake) => {
      const history = `${problem.moves} ${mistake.move}`;
      const { key, transformName } = canonicalOf(history);
      const stored = lines[key];
      if (stored === undefined) {
        throw new Error(
          `勝ち手順が焼き込まれていない（pnpm gen:early-mate-lines）: 問 ${problem.id} ${history}`,
        );
      }
      return {
        ...mistake,
        line: mapLine(stored, (p) =>
          inverseTransformPosition(p, transformName),
        ),
      };
    }),
  }));
}
