/**
 * 敗着の特定（純関数）
 *
 * docs/coach-mode/05-phase5-losing-position.md §3。
 *
 * coach は毎手 `allCandidatesLose`（着手前の局面で全候補が負けか）を評価済みなので、
 * その履歴を残すだけで敗着が分かる。新しい探索は要らない。
 */

import type { Position } from "@/types/game";

import { QUALITY_THRESHOLD_GOOD } from "@/logic/reviewLogic";

/** 1手ぶんの評価記録（敗着の特定に必要な分だけ）。 */
export interface CoachMoveRecord {
  /** 手のインデックス（0始まり） */
  moveIndex: number;
  /** 着手前の局面で、どの候補を選んでも負けだったか */
  allCandidatesLose: boolean;
  /** その局面での（補正済み）最善手 */
  bestMove: Position;
  /** 実際に打たれた手 */
  playedMove: Position;
  /** 最善手との点差（補正済み）。good域なら着手時に指摘していない */
  scoreDiff: number;
  /** 直前の解説で「狙える」と名指しした点だったか（省略時 false） */
  wasSuggested?: boolean;
}

/** 敗着とその局面での代替手。 */
export interface LosingMoveInfo {
  moveIndex: number;
  bestMove: Position;
  playedMove: Position;
  /**
   * 実手が最善手とほぼ同等（good域 < 150）だったか。
   *
   * このときコーチは着手時に指摘していない（最善と同等扱い。ボス方針）ので、
   * 後から「そこが分かれ目、◯◯なら戦えた」と断定すると矛盾する（コーチ自身の
   * 提示 PV に含まれる手を敗着扱いした 2026-08-02 の実プレイ）。セリフ側は
   * 「あの頃はまだ戦えた。戻って◯◯を試してみる？」の枠に切り替える。
   */
  nearBest: boolean;
  /**
   * 敗着がコーチ自身の挙げた狙い点だったか。
   *
   * 「K8ならI6の活三を狙えるんだ」と挙げた I6 を打ち、後にそれが敗着になる
   * ことがある（狙い自体は悪くないが順番が違った。2026-08-02 の実プレイ）。
   * 黙って「分かれ目」と断罪せず、狙いは認めつつ順番を正す言い方に切り替える。
   */
  wasSuggested: boolean;
}

function isSamePosition(a: Position, b: Position): boolean {
  return a.row === b.row && a.col === b.col;
}

/**
 * 同じ手番の古い記録を置き換えて返す（moveIndex が鍵）。
 *
 * 打ち直しで同じ手番を打ち直したとき、古い記録が残ると「すでに打ち直した手」を
 * 敗着として指摘してしまう。評価をスキップする経路（提示手どおりの打ち直し）でも
 * 必ずこれで上書きすること。
 */
export function upsertMoveRecord(
  records: readonly CoachMoveRecord[],
  record: CoachMoveRecord,
): readonly CoachMoveRecord[] {
  return [...records.filter((r) => r.moveIndex !== record.moveIndex), record];
}

/**
 * 敗勢に至る分かれ目（敗着）を返す。
 *
 * `allCandidatesLose` が false だった最後の手番 = そこでは回避できたのに、打った
 * 結果として敗勢になった手。見つからなければ null（＝対局のごく序盤から敗勢など。
 * 言えることが無いので何も言わない）。
 *
 * 実手が最善手そのものだった手番は敗着にしない。そこは正しく打っているので
 * 「あそこで別の手を打っていれば」と言えず、言うと「A4 が分かれ目、あそこで A4 に
 * 打っていれば」という壊れた文になる（2026-07-25 の実プレイで発生）。その場合は
 * さらに前の手番へ遡る。
 *
 * @param records これまでの評価記録（順不同でよい）
 * @param currentMoveIndex 今まさに評価している手のインデックス。これ以降の記録は
 *   打ち直しで無効になった古い記録なので見ない。
 */
export function findLosingMove(
  records: readonly CoachMoveRecord[],
  currentMoveIndex: number,
): LosingMoveInfo | null {
  let found: CoachMoveRecord | null = null;
  for (const record of records) {
    if (record.moveIndex >= currentMoveIndex || record.allCandidatesLose) {
      continue;
    }
    if (isSamePosition(record.bestMove, record.playedMove)) {
      continue;
    }
    if (!found || record.moveIndex > found.moveIndex) {
      found = record;
    }
  }
  if (!found) {
    return null;
  }
  return {
    moveIndex: found.moveIndex,
    bestMove: found.bestMove,
    playedMove: found.playedMove,
    // 境界は reviewLogic の品質分類（<= が good）に合わせる。
    nearBest: found.scoreDiff <= QUALITY_THRESHOLD_GOOD,
    wasSuggested: found.wasSuggested ?? false,
  };
}
