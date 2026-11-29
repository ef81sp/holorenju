/**
 * 「詰みの流れ」の分岐（相手の受けを選んで手順をたどる）
 *
 * docs/coach-mode/08-forced-win-only.md §4。
 *
 * 詰み木は、攻め手を 1 つに固定し、受けを全部持つ（`ForcedWinNode`）。四追いは受けが
 * 1 つなので一本道だが、追い詰めと両ミセは受けが複数ある。本線（各局面の先頭の受け）
 * だけを見せると「別の点に受けたらどうなるのか」に答えられないので、受けが複数ある
 * 局面ごとに受けを選べるようにし、選んだ受けに沿った手順を返す。
 *
 * 選択の鍵は、根からその局面までの受けの番号の列（`r`, `r/1`, `r/1/0`…）。手前の受けを
 * 変えると先の局面は別の鍵になるので、先の選択は自然に既定（先頭の受け）へ戻る。
 */

import type { Position } from "@/types/game";
import type { ForcedWinDefense, ForcedWinNode } from "@/types/review";

export interface CoachFlowBranchOption {
  /** 受けの番号（その局面の `defenses` の添字） */
  id: string;
  position: Position;
}

/** 相手の受けが複数ある局面。 */
export interface CoachFlowBranchPoint {
  /** 選択の鍵 */
  key: string;
  /** この受けが手順の何手目か（1 始まり。盤の番号と同じ） */
  moveNumber: number;
  options: CoachFlowBranchOption[];
  selectedId: string;
}

export interface CoachFlowLine {
  /** [攻め, 受け, 攻め, …] の交互列 */
  moves: Position[];
  /** 手順の上にある分岐（手順の順） */
  branchPoints: CoachFlowBranchPoint[];
}

/** 受けの選択（鍵 → 受けの番号）。無い鍵は先頭の受け。 */
export type CoachFlowSelection = Readonly<Record<string, string>>;

const ROOT_KEY = "r";

/** 木の手数（根の攻めから、いちばん長く粘ったときの終わりまで）。 */
function lineLength(node: ForcedWinNode): number {
  let longest = 0;
  for (const defense of node.defenses) {
    longest = Math.max(longest, 1 + lineLength(defense.next));
  }
  return 1 + longest;
}

/**
 * 受けを、手数が長くなる（長く粘る）順に並べ直した木を返す（元の木は書き換えない）。
 *
 * 探索が返す受けの順は読んだ順で、先頭がすぐ決まる受けのことがある。そのまま本線に
 * すると「別の点に受ければ止まるのでは」と見える（実対局 2026-11-29）。既定の手順を
 * いちばん粘る受けにして、それでも決まることを見せる。手数が同じ受けは元の順を保つ。
 */
export function orderByResistance(tree: ForcedWinNode): ForcedWinNode {
  const defenses = tree.defenses
    .map((defense) => ({
      defenderMove: defense.defenderMove,
      next: orderByResistance(defense.next),
    }))
    .map((defense, index) => ({
      defense,
      index,
      length: lineLength(defense.next),
    }))
    // 新しく作った配列なので、その場で並べ替えてよい。
    .sort((a, b) => b.length - a.length || a.index - b.index)
    .map(({ defense }) => defense);
  return { attackerMove: tree.attackerMove, defenses };
}

/**
 * 選んだ受けに沿って詰み木をたどり、手順と分岐を返す。
 */
export function resolveFlowLine(
  tree: ForcedWinNode,
  selection: CoachFlowSelection = {},
): CoachFlowLine {
  const moves: Position[] = [];
  const branchPoints: CoachFlowBranchPoint[] = [];
  let node: ForcedWinNode | undefined = tree;
  let key = ROOT_KEY;
  while (node) {
    const current: ForcedWinNode = node;
    moves.push(current.attackerMove);
    const { defenses } = current;
    if (defenses.length === 0) {
      break;
    }
    const chosen = Number(selection[key] ?? 0);
    const index =
      Number.isInteger(chosen) && chosen >= 0 && chosen < defenses.length
        ? chosen
        : 0;
    if (defenses.length > 1) {
      branchPoints.push({
        key,
        moveNumber: moves.length + 1,
        options: defenses.map((defense, i) => ({
          id: String(i),
          position: defense.defenderMove,
        })),
        selectedId: String(index),
      });
    }
    const defense: ForcedWinDefense | undefined = defenses[index];
    if (!defense) {
      break;
    }
    moves.push(defense.defenderMove);
    key = `${key}/${index}`;
    node = defense.next;
  }
  return { moves, branchPoints };
}
