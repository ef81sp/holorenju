/**
 * 勝ち手順の探索（序盤即詰み問題の第 2 段）
 *
 * 返すのは、検査（`verifyLine`）を通った手順だけ。
 *
 * 勝ち方は 4 つ。初手は、四・三・ミセ手のどれかになる（判定側の
 * `isAttackCandidate` と揃う）。
 * - 四追い: 四を続けて打つ
 * - 追い詰め: 四と活三を続けて打つ
 * - 両ミセ: 四三の点が 2 つできる手。相手が片方を止めても、もう片方で四三ができる
 * - ミセ手からの四追い: 四三を狙う手に相手が受けた後、四追いで勝つ
 *
 * 探索は上限（ノード数・時間）で打ち切るので、上限の内側で手順に当たるかは候補を
 * 調べる順序で決まり、その順序は盤の向きで変わる。同じ局面なら向きに依らず同じ
 * 結果になるよう、公開する `findWin` / `findWinFrom` は盤を対称形の標準の向き
 * （`canonicalKeyWithTransform`）に写して探し、手順を元の向きに戻して返す。
 */
import type { BoardState, Position } from "@/types/game";

import {
  canonicalKeyWithTransform,
  D4_TRANSFORMS,
  inverseTransformPosition,
  transformBoard,
  transformPosition,
} from "@/logic/boardSymmetry";

import type { WasmSearchEngine } from "../wasm/searchEngine";

import {
  type Color,
  emptyPoints,
  opponentOf,
  withStone,
} from "../coach/coachBoard";
import { isSamePosition } from "../core/boardUtils";
import { filterByCounterThreats } from "../review/forcedLossCheck";
import {
  wasmFindMiseVCFSequence,
  wasmFindVCFSequence,
  wasmFindVCFSequenceFromFirstMove,
  wasmFindVCTSequence,
  wasmFindVCTSequenceFromFirstMove,
  wasmFindVCTSequenceStrict,
} from "../review/wasmAdapters";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import { findDoubleMiseMoves, findMiseTargets } from "../wasm/threatAdapter";
import {
  DOUBLE_MISE_REPLIES,
  EARLY_MATE_HINT_LIMITS,
  EARLY_MATE_LIMITS,
  type EarlyMateLimits,
} from "./earlyMateLimits";
import { prolongDefense } from "./prolongDefense";
import { verifyLine } from "./verifyLine";

/** 手順の候補を 1 本返す（無ければ null）。呼ぶまで探索しない。 */
type Candidate = () => Position[] | null;

interface Context {
  /** 攻め番の盤（探索中に一時的に石を置くが、戻して返す） */
  board: BoardState;
  attacker: Color;
  engine: WasmSearchEngine;
  limits: EarlyMateLimits;
}

/**
 * 候補を順に試し、検査を通った最初の手順を返す。全体の期限（`limits.deadlineMs`）が
 * あれば、候補を始める前に見て、過ぎていれば打ち切る（始めた候補は止められない）。
 */
function firstVerified(
  { board, attacker, engine, limits }: Context,
  candidates: Candidate[],
): Position[] | null {
  const deadline =
    limits.deadlineMs === undefined
      ? Infinity
      : performance.now() + limits.deadlineMs;
  for (const candidate of candidates) {
    if (performance.now() >= deadline) {
      return null;
    }
    const line = candidate();
    if (
      line &&
      line.length > 0 &&
      verifyLine(board, attacker, line, engine, limits.verifyMs)
    ) {
      return line;
    }
  }
  return null;
}

/** 両ミセの手（相手の活三・ミセ手・四追いで崩れるものは除く）。 */
function doubleMiseMoves({ board, attacker }: Context): Position[] {
  return filterByCounterThreats(
    board,
    attacker,
    findDoubleMiseMoves(board, attacker),
  );
}

/**
 * 両ミセの手 `move` からの手順の候補。相手が四三の点の 1 つを止めた後、四追い
 * （残りの四三）で勝つ手順を、止める点ごとに 1 本ずつ作る。
 *
 * 受けに使うのは四三の点だけ。相手がほかの手（自分の四など）で粘る手順は作らない
 * が、認めた手順はどれも `verifyLine` を通る（反撃の四で崩れない）ことを確かめる。
 */
function doubleMiseCandidates(context: Context, move: Position): Candidate[] {
  const { board, attacker, engine, limits } = context;
  const defender = opponentOf(attacker);
  const replies = withStone(board, move, attacker, () =>
    findMiseTargets(board, move.row, move.col, attacker).filter(
      (point) =>
        !(
          defender === "black" &&
          isForbiddenForBlack(board, point.row, point.col)
        ),
    ),
  ).slice(0, DOUBLE_MISE_REPLIES);
  return replies.map((reply) => (): Position[] | null => {
    const rest = withStone(board, move, attacker, () =>
      withStone(board, reply, defender, () =>
        wasmFindVCFSequence(engine, board, attacker, limits.vcf),
      ),
    );
    return rest ? [move, reply, ...rest.sequence] : null;
  });
}

/** ミセ手からの四追いの手順（`first` を渡すと、その手から始まるものだけ）。 */
function miseVcfCandidate(context: Context, first?: Position): Candidate {
  const { board, attacker, engine, limits } = context;
  return (): Position[] | null => {
    const found = wasmFindMiseVCFSequence(
      engine,
      board,
      attacker,
      limits.miseVcf,
    );
    const [head] = found?.sequence ?? [];
    if (!found || !head || (first && !isSamePosition(head, first))) {
      return null;
    }
    return found.sequence;
  };
}

const sequenceOf =
  (search: () => { sequence: Position[] } | null): Candidate =>
  () =>
    search()?.sequence ?? null;

/**
 * 手順の受けを、いちばん長く粘れる手に差し替える（`prolongDefense`）。差し替えた
 * 手順が検査を通らなければ、元の手順を返す。
 */
function prolonged(
  context: Context,
  line: Position[] | null,
): Position[] | null {
  if (!line) {
    return null;
  }
  const { board, attacker, engine, limits } = context;
  const longer = prolongDefense(
    {
      board,
      attacker,
      findWin: (position) => findWinRaw(position, attacker, engine, limits),
      deadline: performance.now() + limits.prolongMs,
    },
    line,
  );
  return verifyLine(board, attacker, longer, engine, limits.verifyMs)
    ? longer
    : line;
}

/** 盤を対称形の標準の向きに写した盤と、座標の行き来。 */
interface CanonicalFrame {
  board: BoardState;
  toFrame: (position: Position) => Position;
  fromFrame: (position: Position) => Position;
}

function canonicalFrame(board: BoardState, attacker: Color): CanonicalFrame {
  const { transformName } = canonicalKeyWithTransform(board, attacker);
  const transform = D4_TRANSFORMS.find((t) => t.name === transformName);
  if (!transform) {
    throw new Error(`未知の変換名: ${transformName}`);
  }
  return {
    board: transformBoard(board, transform.transform),
    toFrame: (position) => transformPosition(position, transformName),
    fromFrame: (position) => inverseTransformPosition(position, transformName),
  };
}

/**
 * 局面（攻め番）の勝ち手順。検査を通るものが無ければ null。受けは、いちばん長く
 * 粘れる手にする。盤の向きに依らない（盤を回した局面では、回した手順を返す）。
 */
export function findWin(
  board: BoardState,
  attacker: Color,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): Position[] | null {
  const frame = canonicalFrame(board, attacker);
  const line = prolonged(
    { board: frame.board, attacker, engine, limits },
    findWinRaw(frame.board, attacker, engine, limits),
  );
  return line?.map(frame.fromFrame) ?? null;
}

/**
 * ヒントのための、局面（攻め番）の勝ち手順。検査を通るものが無ければ null。
 * 利用者が待つので、受けの差し替えはせず（受けは探索が返したまま）、全体の期限
 * （`EARLY_MATE_HINT_LIMITS`）で打ち切る。盤の向きに依らない。
 */
export function findHintLine(
  board: BoardState,
  attacker: Color,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits = EARLY_MATE_HINT_LIMITS,
): Position[] | null {
  const frame = canonicalFrame(board, attacker);
  const line = findWinRaw(frame.board, attacker, engine, limits);
  return line?.map(frame.fromFrame) ?? null;
}

/**
 * 局面（攻め番）の勝ち手順（受けは探索が返したまま）。
 *
 * 四追い → 両ミセ → ミセ手からの四追い → 追い詰め（厳しい側）→ 追い詰め（通常の側）
 * の順に探す（短く決まる手順を先に）。厳しい側の追い詰めは本来「相手の詰みの判定」用
 * （review/wasmAdapters.ts）だが、ここでは誤った詰みを出さないために先に試す。
 *
 * @param board 攻め番の盤（探索中に一時的に石を置くが、戻して返す）
 */
export function findWinRaw(
  board: BoardState,
  attacker: Color,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): Position[] | null {
  const context: Context = { board, attacker, engine, limits };
  return firstVerified(context, [
    sequenceOf(() => wasmFindVCFSequence(engine, board, attacker, limits.vcf)),
    // 両ミセは、最初に見つかった手だけを試す
    ...doubleMiseMoves(context)
      .slice(0, 1)
      .flatMap((move) => doubleMiseCandidates(context, move)),
    miseVcfCandidate(context),
    sequenceOf(() =>
      wasmFindVCTSequenceStrict(engine, board, attacker, limits.vct),
    ),
    sequenceOf(() => wasmFindVCTSequence(engine, board, attacker, limits.vct)),
  ]);
}

/**
 * `move` から始まる勝ち手順。検査を通るものが無ければ null。
 *
 * 初手を指定した四追い → 追い詰め → 両ミセ → ミセ手からの四追いの順に探す。
 * 受けの石が四になる場合（止めた石の反撃）は Zig が手順の中で処理するので、返った
 * 手順の 2 手目が受け、3 手目以降が続きになる。
 *
 * 初手を指定した追い詰めの探索には取りこぼしがある（受けが同時に自分の四追いを
 * 作る場合など）。取りこぼした手は「見つからない」になる。
 *
 * 受けは、いちばん長く粘れる手にする。盤の向きに依らない。
 */
export function findWinFrom(
  board: BoardState,
  attacker: Color,
  move: Position,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits = EARLY_MATE_LIMITS,
): Position[] | null {
  const frame = canonicalFrame(board, attacker);
  const line = findWinFromInFrame(
    frame.board,
    attacker,
    frame.toFrame(move),
    engine,
    limits,
  );
  return line?.map(frame.fromFrame) ?? null;
}

function findWinFromInFrame(
  board: BoardState,
  attacker: Color,
  move: Position,
  engine: WasmSearchEngine,
  limits: EarlyMateLimits,
): Position[] | null {
  const context: Context = { board, attacker, engine, limits };
  if (!emptyPoints(board).some((point) => isSamePosition(point, move))) {
    return null;
  }
  const isDoubleMise = doubleMiseMoves(context).some((point) =>
    isSamePosition(point, move),
  );
  const line = firstVerified(context, [
    sequenceOf(() =>
      wasmFindVCFSequenceFromFirstMove(
        engine,
        board,
        move,
        attacker,
        limits.vcfFrom,
      ),
    ),
    sequenceOf(() =>
      wasmFindVCTSequenceFromFirstMove(
        engine,
        board,
        move,
        attacker,
        limits.vctFrom,
      ),
    ),
    ...(isDoubleMise ? doubleMiseCandidates(context, move) : []),
    miseVcfCandidate(context, move),
  ]);
  return prolonged(context, line);
}
