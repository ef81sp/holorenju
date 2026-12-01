/**
 * 相手の詰みの手順に入ったときの知らせ（純関数。docs/coach-mode/08 §6.9）
 *
 * 自分の手の後に相手の詰みが見つかっていて、相手がその詰みの初手を実際に打ったら、
 * 探索で確かめた手順に入っている。このときは対局を止めず（選択肢を出さず）、
 * セリフで知らせ、手順を「相手の攻め」のビューで見られるようにする。
 *
 * 相手が別の手を打ったときは知らせない。相手に勝ちが残っているとしても、
 * 確かめた手順ではないので、見せられるものが無い。
 */

import type {
  CoachExplanation,
  CoachExplanationView,
  CoachOpponentWin,
} from "@/types/coach";
import type { Position } from "@/types/game";
import type { ForcedLossType, ForcedWinNode } from "@/types/review";

import { isSamePosition } from "../core/boardUtils";
import {
  buildMateNoticeLead,
  buildMateNoticeViewMessage,
  COACH_SPEAKER,
} from "./coachDialogues";
import {
  buildAlternatingStones,
  THREAT_VIEW_ID,
  THREAT_VIEW_LABEL,
  threatLabelFor,
} from "./coachExplanation";
import { resolveFlowLine } from "./coachFlowBranches";

/** 相手の詰みの手順に入ったという事実（相手が打った手から始まる）。 */
export interface CoachMateNotice {
  type: ForcedLossType;
  /** 詰みの呼び方（介入の解説と同じ決め方） */
  threatLabel: string;
  /** [相手が打った手, 自分の受け, 相手の攻め, …] の交互列 */
  sequence: Position[];
  /** 詰み木（根が相手の打った手。あれば自分の受けを選んでたどれる） */
  tree?: ForcedWinNode;
}

/**
 * 相手の応手が、検出済みの詰みの初手か。そうなら知らせる内容を返す。
 *
 * @param opponentWin 自分の手の後に見つかった相手の詰み（無ければ null）
 * @param reply 相手が実際に打った手
 */
export function decideMateNotice(
  opponentWin: CoachOpponentWin | null,
  reply: Position,
): CoachMateNotice | null {
  if (!opponentWin) {
    return null;
  }
  const { type, sequence, tree } = opponentWin;
  const labelOf = (moves: readonly Position[]): string =>
    threatLabelFor(type, moves, {
      openFour: opponentWin.openFour,
      nori: opponentWin.nori !== undefined,
    });
  // 詰み木は検出とは別の探索で取るので、初手が検出の手順と違うことがある。
  // どちらも確かめた詰みなので、打たれた手と合う方を使う。
  if (tree && isSamePosition(tree.attackerMove, reply)) {
    const { moves } = resolveFlowLine(tree);
    return { type, threatLabel: labelOf(moves), sequence: moves, tree };
  }
  const [first] = sequence;
  if (first && isSamePosition(first, reply)) {
    return { type, threatLabel: labelOf(sequence), sequence };
  }
  return null;
}

/**
 * 相手の応手を盤に置いた直後に決まること。
 *
 * - `notice`: すぐ出す知らせ（検出した詰みの初手を打たれた）
 * - `replyCheckKey`: 探し直す局面の棋譜（検出していたのに別の手で来た）。この局面の
 *   先読みで、打たれた手から始まる詰みを調べる
 *
 * @param historyAfter 応手を置いた後の棋譜
 * @param isGameOver 応手で終局したか
 */
export function afterOpponentReply(
  opponentWin: CoachOpponentWin | null,
  reply: Position,
  historyAfter: string,
  isGameOver: boolean,
): { notice: CoachMateNotice | null; replyCheckKey: string | null } {
  if (!opponentWin || isGameOver) {
    return { notice: null, replyCheckKey: null };
  }
  const notice = decideMateNotice(opponentWin, reply);
  return { notice, replyCheckKey: notice ? null : historyAfter };
}

/** 既定のビュー（盤に何も重ねない）と、手順のビューの id・ボタン文言。 */
const BOARD_VIEW = { id: "board", label: "今の局面" };
const THREAT_VIEW = { id: THREAT_VIEW_ID, label: THREAT_VIEW_LABEL };

/**
 * 知らせの解説（導入と 2 つのビュー）を組み立てる。
 *
 * @param opts.continued 前の手番でも知らせていたか（続きは短く言う）
 */
export function buildMateNoticeExplanation(
  notice: CoachMateNotice,
  opts: { playerColor: "black" | "white"; continued: boolean },
): CoachExplanation {
  const opponentColor = opts.playerColor === "black" ? "white" : "black";
  const [reply] = notice.sequence;
  // 手順が相手の 1 手だけ（達四・四四・三三・両ミセなど）なら、盤に重ねて見せる
  // ものが無い（いま打たれた石がそのまま手順のすべて）。ビューは既定の 1 つにする。
  const hasLine = notice.sequence.length >= 2;
  const lead = buildMateNoticeLead(
    COACH_SPEAKER,
    notice.threatLabel,
    hasLine ? THREAT_VIEW.label : null,
    opts.continued,
  );
  const boardView: CoachExplanationView = {
    ...BOARD_VIEW,
    messages: [],
    marks: [],
  };
  if (!hasLine) {
    return { lead, views: [boardView] };
  }
  const hasBranches =
    notice.tree !== undefined &&
    resolveFlowLine(notice.tree).branchPoints.length > 0;
  return {
    lead,
    views: [
      boardView,
      {
        ...THREAT_VIEW,
        messages: [buildMateNoticeViewMessage(COACH_SPEAKER, hasBranches)],
        marks: [],
        // 手順の 1 は相手がいま打った手。盤の石と重なるので外して見せる。
        hiddenStone: reply,
        stones: buildAlternatingStones(notice.sequence, opponentColor),
        flowTree: notice.tree
          ? { tree: notice.tree, firstColor: opponentColor }
          : undefined,
      },
    ],
  };
}
