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

import type { CoachExplanation, CoachOpponentWin } from "@/types/coach";
import type { Position } from "@/types/game";
import type { ForcedLossType, ForcedWinNode } from "@/types/review";

import { isSamePosition } from "../core/boardUtils";
import {
  buildMateNoticeLead,
  buildMateNoticeViewMessage,
  COACH_SPEAKER,
} from "./coachDialogues";
import { buildAlternatingStones, THREAT_LABEL } from "./coachExplanation";
import { resolveFlowLine } from "./coachFlowBranches";

/** 相手の詰みの手順に入ったという事実（相手が打った手から始まる）。 */
export interface CoachMateNotice {
  type: ForcedLossType;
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
  // 詰み木は検出とは別の探索で取るので、初手が検出の手順と違うことがある。
  // どちらも確かめた詰みなので、打たれた手と合う方を使う。
  if (tree && isSamePosition(tree.attackerMove, reply)) {
    return { type, sequence: resolveFlowLine(tree).moves, tree };
  }
  const [first] = sequence;
  if (first && isSamePosition(first, reply)) {
    return { type, sequence };
  }
  return null;
}

/** 既定のビュー（盤に何も重ねない）と、手順のビューの id・ボタン文言。 */
const BOARD_VIEW = { id: "board", label: "今の局面" };
/** 「相手の攻め」は介入の解説と同じ id（右パネルの「自分の受けを選ぶ」の見出しに使う）。 */
const THREAT_VIEW = { id: "threat", label: "相手の攻め" };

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
  const hasBranches =
    notice.tree !== undefined &&
    resolveFlowLine(notice.tree).branchPoints.length > 0;
  return {
    lead: buildMateNoticeLead(
      COACH_SPEAKER,
      THREAT_LABEL[notice.type],
      THREAT_VIEW.label,
      opts.continued,
    ),
    views: [
      { ...BOARD_VIEW, messages: [], marks: [] },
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
