/**
 * 指導対局の評価（詰み探索だけ）
 *
 * docs/coach-mode/08-forced-win-only.md §3。minimax は使わない。連珠の判定（詰みの
 * 探索、被詰みの検査）は振り返りと同じ部品を呼び、ここでは呼ぶ順番だけを持つ。
 *
 * 1. 自分の詰みを探す
 * 2. 見つけた詰みの初手を検査する（相手の詰みが残るなら、詰みは無かったものとする）
 * 3. 詰みが成立していれば、実手が詰みの手かを見る → ここで終わる
 * 4. 自分に詰みが無ければ、実手の後の盤で相手の詰みを探す
 * 5. 相手の詰みがあれば、受けの候補を作って 1 つずつ検査する
 *
 * 手順 1・2 は着手前の盤だけで決まるので、プレイヤーの考慮中に先に走らせられる
 * （`precomputeCoachEval`。§3.5）。
 *
 * 入口（`executeCoachEval` / `precomputeCoachEval` / `findOpponentLineFrom`）は、
 * ノード時計（`COACH_NODE_CLOCK`）の中で走る。上限の ms はノード数に換算され、
 * 予算の配分に使う経過時間も `engine.now()`（ノード数から作る）で測るので、結果は
 * 盤面だけで決まる。壁時計（`performance.now()`）をここで読まないこと。
 */

import type {
  CoachEvalResult,
  CoachOpponentWin,
  CoachOwnWin,
  CoachPrecomputeResult,
} from "@/types/coach";
import type { BoardState, Position } from "@/types/game";
import type { ForcedLossResult, ForcedWinNode } from "@/types/review";

import { checkWin } from "@/logic/renjuRules";

import type { VCTSearchOptions, VCTSequenceResult } from "../search/types";
import type { WasmSearchEngine } from "../wasm/searchEngine";

import { countStones, isSamePosition } from "../core/boardUtils";
import { findImmediateWin } from "../core/immediateWin";
import { buildDoubleMiseTree } from "../review/doubleMiseBranches";
import { findPlayedForcedWin } from "../review/evaluatePlayedMove";
import {
  checkCandidateForcedLoss,
  checkForcedLoss,
} from "../review/forcedLossCheck";
import { detectForcedWin } from "../review/forcedWinDetection";
import {
  wasmFindVCTSequence,
  wasmFindVCFSequenceFromFirstMove,
  wasmFindVCTSequenceFromFirstMove,
  wasmFindVCTSequenceStrict,
} from "../review/wasmAdapters";
import { validateVCTSequence } from "../search/vctValidation";
import { isForbiddenForBlack } from "../wasm/forbiddenAdapter";
import { linearTreeFromSequence } from "../wasm/forcedWinTreeWire";
import { detectOpponentThreats, findMiseTargets } from "../wasm/threatAdapter";
import {
  type Color,
  fourBlock,
  fivePoints,
  opponentOf,
  withStone,
  withoutStone,
} from "./coachBoard";
import { isBrokenByCounterFour } from "./coachCounterFour";
import {
  COACH_DEFENSE_BUDGET_MS,
  COACH_DEFENSE_MAX_CANDIDATES,
  COACH_FIRST_MOVE_CHECK_MS,
  COACH_MIN_LOSS_CHECK_MS,
  COACH_NODE_CLOCK,
  COACH_NEARBY_DEFENSE_MIN_MS,
  COACH_NEARBY_DEFENSE_SHARE_MS,
  COACH_OPPONENT_TREE_OPTIONS,
  COACH_OPPONENT_VCT_MS,
  COACH_OPPONENT_WIN_MS,
  COACH_OWN_WIN_LIMITS,
  COACH_PLAYED_WIN_LIMITS,
  COACH_REPLY_LINE_LIMITS,
  type ReplyLineLimits,
  COACH_WIN_TREE_FIRST_MS,
  COACH_WIN_TREE_LIMITS,
  defenseCheckOptionsFor,
  defenseShareMs,
  defenseVctOptionsFor,
  defenseVctMs,
  forcedLossOptionsFor,
  isInconclusive,
} from "./coachEvalLimits";
import { orderByResistance } from "./coachFlowBranches";
import { findNoriLoss } from "./coachNori";

/** 両ミセの手を打った後に四三ができる点。 */
function doubleMiseTargetsOf(
  board: BoardState,
  move: Position,
  color: Color,
): Position[] {
  return withStone(board, move, color, () =>
    findMiseTargets(board, move.row, move.col, color),
  );
}

/**
 * 決め手 1 手の詰み（四追いの手順が 1 手だけ）が、活三を伸ばす達四か。
 *
 * 1 手で決まる四は達四か四四。活三の受けの点に打つ手なら達四と見る。初学者の
 * 一番多い失着（相手の活三の放置）と、一番多い勝ち逃し（自分の活三を伸ばさない）を
 * 「止められない四」ではなく「活三」「達四」の言葉で言うために区別する。
 *
 * @param board 攻める側の手番の盤
 */
function isOpenFourFromOpenThree(
  board: BoardState,
  move: Position,
  attacker: Color,
): boolean {
  return detectOpponentThreats(board, attacker).openThrees.some((point) =>
    isSamePosition(point, move),
  );
}

/**
 * 追い詰めの詰み木（受けの分岐つき）を、詰みと確定した初手に対して取り直す。
 *
 * 探索は 2 通りある。判定が食い違う局面があるので、検出したのと同じ経路を先に試し、
 * 取れなければ残り時間でもう一方を試す（合わせて `COACH_WIN_TREE_LIMITS` の時間。
 * 先に試す方は `COACH_WIN_TREE_FIRST_MS` まで）。
 *
 * - 全体の探索: 手順の途中として受けの後を読む。分岐つきで引き直し、初手が同じなら使う
 * - 初手を指定した探索: 受けの後を新しい根として読み直すので判定が厳しい（相手の
 *   四追いを深く読む・反撃の四への耐性を見る）。全体の探索が見つけた詰みを
 *   「詰みなし」と返すことがある
 *
 * どちらでも取れなければ木は付かず、流れは一本道になる（詰みの判定は変わらない）。
 */
function vctTreeFrom(
  board: BoardState,
  firstMove: Position,
  color: Color,
  engine: WasmSearchEngine,
  source: "direct" | "first-move",
): ForcedWinNode | undefined {
  const deadline = engine.now() + (COACH_WIN_TREE_LIMITS.timeLimit ?? 0);
  const limits = (capMs = Infinity): VCTSearchOptions => ({
    ...COACH_WIN_TREE_LIMITS,
    timeLimit: Math.max(
      1,
      Math.floor(Math.min(capMs, deadline - engine.now())),
    ),
  });
  const usable = (
    result: VCTSequenceResult | null,
  ): ForcedWinNode | undefined =>
    result?.tree &&
    isSamePosition(result.tree.attackerMove, firstMove) &&
    validateVCTSequence(board, color, result.sequence)
      ? result.tree
      : undefined;
  const direct = (capMs?: number): ForcedWinNode | undefined =>
    usable(wasmFindVCTSequence(engine, board, color, limits(capMs)));
  const fromFirstMove = (capMs?: number): ForcedWinNode | undefined =>
    usable(
      wasmFindVCTSequenceFromFirstMove(
        engine,
        board,
        firstMove,
        color,
        limits(capMs),
      ),
    );

  const [first, second] =
    source === "direct" ? [direct, fromFirstMove] : [fromFirstMove, direct];
  const tree = first(COACH_WIN_TREE_FIRST_MS);
  return tree || engine.now() >= deadline ? tree : second();
}

/**
 * 相手が打った手 `reply` が、相手の詰み（四追い・追い詰め）の初手か。
 *
 * 相手の詰みを検出していたのに、相手が別の手を打ったときに使う。その手から始まる
 * 詰みが見つかれば、相手の詰みの手順に入ったと知らせられる（`coachMateNotice`）。
 * ミセ四追い・両ミセ・三三・四四から始まる勝ちは、初手を指定した探索が無いので
 * 拾えない（知らせないだけ）。
 *
 * 追い詰めは、自分の反撃の四で崩れないことまで確かめる（初手を指定した探索は、
 * 反撃の四で崩れる手順も返す）。確かめ切れなければ null（知らせない側に倒す）。
 * 確かめるのは反撃の四 1 回ぶんで、手順 4 の検出（どの深さの反撃の四でも手順を
 * 捨てる厳しい側の探索）よりは弱い。初手を指定した厳しい側の探索が無いため。
 *
 * @param board `reply` を打つ前の盤面（探索中に一時的に石を置くが、戻して返す）
 */
export function findOpponentLineFrom(
  board: BoardState,
  reply: Position,
  opponentColor: Color,
  engine: WasmSearchEngine,
  limits: ReplyLineLimits = COACH_REPLY_LINE_LIMITS,
): CoachOpponentWin | null {
  return engine.withNodeClock(COACH_NODE_CLOCK, () =>
    opponentLineFrom(board, reply, opponentColor, engine, limits),
  );
}

function opponentLineFrom(
  board: BoardState,
  reply: Position,
  opponentColor: Color,
  engine: WasmSearchEngine,
  limits: ReplyLineLimits,
): CoachOpponentWin | null {
  const vcf = wasmFindVCFSequenceFromFirstMove(
    engine,
    board,
    reply,
    opponentColor,
    limits.vcf,
  );
  if (vcf) {
    return {
      type: vcf.isForbiddenTrap ? "forbidden-trap" : "vcf",
      sequence: vcf.sequence,
      immediateFive: false,
      openFour:
        vcf.sequence.length === 1 &&
        isOpenFourFromOpenThree(board, reply, opponentColor),
    };
  }
  const vct = wasmFindVCTSequenceFromFirstMove(
    engine,
    board,
    reply,
    opponentColor,
    limits.vct,
  );
  if (
    !vct ||
    isBrokenByCounterFour(
      board,
      reply,
      opponentColor,
      engine,
      limits.counterFourMs,
    )
  ) {
    return null;
  }
  // 詰み木は別に取る（分岐を集める探索は 3 倍ほど遅い）。取れたら、手順も木の
  // 探索のものに揃える（禁手を突く筋でも、打たれた手から始まる木なので見せられる）。
  const withTree = wasmFindVCTSequenceFromFirstMove(
    engine,
    board,
    reply,
    opponentColor,
    limits.tree,
  );
  const line = withTree?.tree ? withTree : vct;
  return {
    type: line.isForbiddenTrap ? "forbidden-trap" : "vct",
    sequence: line.sequence,
    tree: withTree?.tree ? orderByResistance(withTree.tree) : undefined,
    immediateFive: false,
    openFour: false,
  };
}

/**
 * 先読み（手順 1・2）: 着手前の盤で自分の詰みを探し、初手を検査する。
 *
 * `reply`（直前の相手の手）を渡すと、先に、その手が相手の詰みの初手かを調べる
 * （`findOpponentLineFrom`）。見つかったら自分の詰みは探さない: 相手の四追いの
 * 途中に自分の詰みは無く（五は探索前の即時判定が見る）、追い詰めの探索は、
 * 自分に四追いがある局面では成立させない。先に調べるのは、知らせを相手の着手の
 * すぐ後に出すため（自分の詰みの探索は数秒かかることがある）。
 *
 * @param board 着手前の盤面（探索中に一時的に石を置くが、戻して返す）
 * @param replyLimits 相手の手の確認の上限（テストで、予算を大きく取るために
 *   変えられる）
 */
export function precomputeCoachEval(
  board: BoardState,
  color: Color,
  engine: WasmSearchEngine,
  reply?: Position,
  replyLimits?: ReplyLineLimits,
): CoachPrecomputeResult {
  return engine.withNodeClock(COACH_NODE_CLOCK, () =>
    precompute(board, color, engine, reply, replyLimits),
  );
}

function precompute(
  board: BoardState,
  color: Color,
  engine: WasmSearchEngine,
  reply?: Position,
  replyLimits?: ReplyLineLimits,
): CoachPrecomputeResult {
  if (!reply) {
    return precomputeOwnWin(board, color, engine);
  }
  const opponentLine = withoutStone(board, reply, () =>
    findOpponentLineFrom(board, reply, opponentOf(color), engine, replyLimits),
  );
  if (opponentLine) {
    return { ownWin: null, opponentLine };
  }
  return { ...precomputeOwnWin(board, color, engine), opponentLine: null };
}

/**
 * 手順 1・2 の本体。
 */
function precomputeOwnWin(
  board: BoardState,
  color: Color,
  engine: WasmSearchEngine,
): CoachPrecomputeResult {
  const opponentColor = opponentOf(color);
  const opponentThreats = detectOpponentThreats(board, opponentColor);
  const opponentHasFour =
    opponentThreats.fours.length > 0 || opponentThreats.openFours.length > 0;

  // ── 1. 自分の詰み ──
  const { forcedWin, forcedWinType, doubleMiseMoves } = detectForcedWin(
    board,
    color,
    opponentHasFour,
    false,
    engine,
    COACH_OWN_WIN_LIMITS,
  );
  if (!forcedWin || !forcedWinType) {
    return { ownWin: null };
  }
  const { firstMove } = forcedWin;

  // ── 2. 初手の検査 ──
  // 両ミセ・ミセ四追い・追い詰めは、相手に四追いがあれば成立しない（両ミセの検出が
  // 見る相手の反撃は活三と四三だけ）。四追いの初手は自分の四なので、検査は即座に
  // 「相手の詰みなし」を返す（相手は四を止めるしかない）。
  const lossAfterFirstMove = checkCandidateForcedLoss(
    board,
    firstMove,
    color,
    opponentColor,
    countStones(board),
    engine,
    forcedLossOptionsFor(COACH_FIRST_MOVE_CHECK_MS),
  );
  if (lossAfterFirstMove) {
    return { ownWin: null };
  }
  // 相手が四で反撃してから受ける手順は詰み探索が読まない。崩れる（または確かめ
  // 切れない）詰みは、詰みと扱わない。
  if (isBrokenByCounterFour(board, firstMove, color, engine)) {
    return { ownWin: null };
  }

  let tree: ForcedWinNode | undefined = undefined;
  let doubleMiseTargets: Position[] | undefined = undefined;
  if (forcedWinType === "double-mise") {
    doubleMiseTargets = doubleMiseTargetsOf(board, firstMove, color);
    if (doubleMiseTargets.length >= 2) {
      tree =
        buildDoubleMiseTree(
          board,
          firstMove,
          color,
          opponentColor,
          doubleMiseTargets,
        ) ?? undefined;
    }
  } else {
    tree =
      forcedWin.tree ??
      (forcedWin.vctSource
        ? vctTreeFrom(board, firstMove, color, engine, forcedWin.vctSource)
        : undefined) ??
      linearTreeFromSequence(forcedWin.sequence) ??
      undefined;
  }

  const ownWin: CoachOwnWin = {
    type: forcedWinType,
    firstMove,
    tree,
    doubleMiseMoves,
    doubleMiseTargets,
    openFour:
      forcedWinType === "vcf" &&
      forcedWin.sequence.length === 1 &&
      isOpenFourFromOpenThree(board, firstMove, color),
  };
  return { ownWin };
}

/**
 * 受けの候補（§3.2）。相手の詰み手順の点から作る。
 *
 * - 相手の攻めの点（偶数番目）を手順の順に、続けて自分の受けの点（奇数番目）
 * - 黒番では禁手になる点を除く
 * - 実手の点を除く（相手の脅威の受け点として挙がることがある）
 * - 打つと自分の四ができる点も候補にする（四で止める受けは自然な受け）。検査は
 *   `defenseHolds` で、相手が四を止めた後の盤まで見る
 *
 * @param board 着手前の盤面（実手を置いていない盤。打ち直す盤）
 */
export function defenseCandidates(
  board: BoardState,
  color: Color,
  sequence: Position[],
  played?: Position,
): Position[] {
  // 相手の脅威（四・活三・ミセ・三三）の受け点。詰み手順は相手の勝ち方の 1 本に
  // すぎず、手順に出てこない受け（三の反対側の端など）がある。
  const threats = detectOpponentThreats(board, opponentOf(color));
  const ordered = [
    ...sequence.filter((_, i) => i % 2 === 0),
    ...threats.openFours,
    ...threats.fours,
    ...threats.openThrees,
    ...threats.mises,
    ...threats.doubleThrees,
    ...sequence.filter((_, i) => i % 2 === 1),
  ];
  const candidates: Position[] = [];
  for (const position of ordered) {
    if (candidates.length >= COACH_DEFENSE_MAX_CANDIDATES) {
      break;
    }
    if (
      !candidates.some((c) => isSamePosition(c, position)) &&
      isUsableDefense(board, color, position, played)
    ) {
      candidates.push(position);
    }
  }
  return candidates;
}

/** 受けの候補として検査に回せる点か（空点・実手でない・禁手でない）。 */
function isUsableDefense(
  board: BoardState,
  color: Color,
  position: Position,
  played?: Position,
): boolean {
  if (board[position.row]?.[position.col] !== null) {
    return false;
  }
  // 実手そのものは受けではない（打った結果、相手に詰みが生じている）。
  if (played && isSamePosition(position, played)) {
    return false;
  }
  if (
    color === "black" &&
    isForbiddenForBlack(board, position.row, position.col)
  ) {
    return false;
  }
  return true;
}

/** 四で止める受けの検査で、四を止めさせた後にもう一度受けを探す深さと候補の数。 */
const FOUR_DEFENSE_MAX_DEPTH = 1;
const FOUR_DEFENSE_FOLLOW_UPS = 3;

/** 検査 1 回の結果。読み切れずに終わった疑いがあれば unknown（08 §6.2）。 */
type LossCheck = ForcedLossResult | "none" | "unknown";

/** `opponentColor` の手番の盤で、相手の詰みを `ms` の持ち時間で調べる。 */
function timedLossCheck(
  board: BoardState,
  opponentColor: Color,
  stoneCount: number,
  engine: WasmSearchEngine,
  ms: number,
): LossCheck {
  // 探索 1 回の持ち時間が 1ms を切ると、WASM 側で 0（無制限）に丸められる。
  if (ms < COACH_MIN_LOSS_CHECK_MS) {
    return "unknown";
  }
  const loss = checkForcedLoss(
    board,
    opponentColor,
    stoneCount,
    engine,
    defenseCheckOptionsFor(ms),
  );
  if (loss) {
    return loss;
  }
  // 追い詰めは、検出（手順 4）と同じ深さで、反撃の四で崩れるかもしれない手順も
  // 捨てずに探す（`defenseVctOptionsFor`）。見つかれば受けにならないとみなす。
  const startedAt = engine.now();
  const vct = wasmFindVCTSequence(
    engine,
    board,
    opponentColor,
    defenseVctOptionsFor(ms),
  );
  if (vct) {
    return {
      type: vct.isForbiddenTrap ? "forbidden-trap" : "vct",
      sequence: vct.sequence,
    };
  }
  return isInconclusive(engine.now() - startedAt, defenseVctMs(ms))
    ? "unknown"
    : "none";
}

/**
 * 受けの候補が安全か（打った後、相手に詰みが無いと読み切れたか）。
 *
 * 見る順は `checkCandidateForcedLoss` と同じ: 候補が五なら勝ち、相手に五が残って
 * いれば負け（五は四に優先する）、自分の四が残っていれば相手は止めるしかない。
 * 四の受けは、相手が四を止めた後の盤まで見る:
 *
 * - 相手が止めた後、自分が何も打たなくても相手に詰みが無ければ安全
 * - 詰みが残るなら、その詰みへの受けを `FOUR_DEFENSE_FOLLOW_UPS` 個まで同じ検査に
 *   かけ、通るものがあれば安全（四で要点を取り、もう 1 手で受け切る形）
 * - 相手の止めた石が四になる場合（ノリ手）は、読まずに通さない
 *
 * 使う時間は合わせて `shareMs` まで。四の受けでは、止めた後の検査に半分まで、
 * 続きの候補にはその時点の残りを等分する（続きを読まない深さでは、止めた後の
 * 検査にすべて使う）。
 * 読み切れたかは検査 1 回ごとに判定する。
 */
function defenseHolds(
  board: BoardState,
  candidate: Position,
  color: Color,
  stoneCount: number,
  engine: WasmSearchEngine,
  shareMs: number,
  depth = 0,
): boolean {
  const opponentColor = opponentOf(color);
  return withStone(board, candidate, color, () => {
    if (checkWin(board, candidate, color)) {
      return true;
    }
    if (findImmediateWin(board, opponentColor)) {
      return false;
    }
    const four = fourBlock(board, color);
    if (four.kind === "unstoppable") {
      return true;
    }
    if (four.kind === "none") {
      return (
        timedLossCheck(
          board,
          opponentColor,
          stoneCount + 1,
          engine,
          shareMs,
        ) === "none"
      );
    }
    const canFollowUp = depth < FOUR_DEFENSE_MAX_DEPTH;
    const startedAt = engine.now();
    const remainingMs = (): number => shareMs - (engine.now() - startedAt);
    return withStone(board, four.block, opponentColor, () => {
      if (fivePoints(board, opponentColor).length > 0) {
        return false;
      }
      const loss = timedLossCheck(
        board,
        opponentColor,
        stoneCount + 2,
        engine,
        canFollowUp ? shareMs / 2 : shareMs,
      );
      if (loss === "none") {
        return true;
      }
      if (loss === "unknown" || !canFollowUp) {
        return false;
      }
      // 続きの候補には、その時点の残りを配る（止めた後の検査は詰みが見つかれば
      // 早く終わるので、使い残しを回す）。配り方は 1 段目と同じで、先頭に半分。
      // 等分だと先頭でも追い詰めの持ち時間が 0.12 秒しかなく、0.07 秒かかる
      // 探索が、負荷のかかった環境で「読み切れない」に倒れた（2026-12-01）。
      const followUps = defenseCandidates(board, color, loss.sequence).slice(
        0,
        FOUR_DEFENSE_FOLLOW_UPS,
      );
      return followUps.some((next, index) =>
        defenseHolds(
          board,
          next,
          color,
          stoneCount + 2,
          engine,
          defenseShareMs(index, followUps.length, remainingMs(), remainingMs()),
          depth + 1,
        ),
      );
    });
  });
}

/** 石の近く（縦横斜め 2 路以内）とみなす距離。 */
const NEARBY_DISTANCE = 2;

/**
 * 受けの候補の 2 段目: 石の近くの空点を、相手の攻めの初手に近い順に並べる。
 *
 * 1 段目（相手の手順と脅威の受け点）に受けが無いときに使う。追い詰めの受けは、
 * 相手の手順上の点とは限らない（自分の形を作って相手の三を先手で止める点など。
 * 2026-11-29 の実対局で、手順上の 6 点は全滅、手順に無い 2 点が受けだった）。
 */
export function nearbyDefenseCandidates(
  board: BoardState,
  color: Color,
  anchor: Position,
  played: Position,
  tried: Position[],
): Position[] {
  const distance = (a: Position, b: Position): number =>
    Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col));
  const stones: Position[] = [];
  for (const [row, line] of board.entries()) {
    for (const [col, cell] of line.entries()) {
      if (cell !== null) {
        stones.push({ row, col });
      }
    }
  }
  const candidates: Position[] = [];
  for (const [row, line] of board.entries()) {
    for (const [col, cell] of line.entries()) {
      const position = { row, col };
      if (
        cell === null &&
        stones.some((stone) => distance(stone, position) <= NEARBY_DISTANCE) &&
        !tried.some((t) => isSamePosition(t, position)) &&
        isUsableDefense(board, color, position, played)
      ) {
        candidates.push(position);
      }
    }
  }
  return candidates.sort((a, b) => distance(a, anchor) - distance(b, anchor));
}

/**
 * 手順 5: 候補を順に検査し、最初に通った受けを返す。
 *
 * 1 段目は相手の手順と脅威の受け点（`defenseCandidates`）。全滅したら、残りの時間で
 * 石の近くの点（`nearbyDefenseCandidates`）を調べる。合計は `budgetMs`。
 */
function findSafeDefense(
  board: BoardState,
  color: Color,
  sequence: Position[],
  played: Position,
  engine: WasmSearchEngine,
  budgetMs: number,
): Position | null {
  const stoneCount = countStones(board);
  const startedAt = engine.now();
  const remainingMs = (): number => budgetMs - (engine.now() - startedAt);

  const isSafe = (candidate: Position, shareMs: number): boolean =>
    defenseHolds(board, candidate, color, stoneCount, engine, shareMs);

  const candidates = defenseCandidates(board, color, sequence, played);
  for (const [index, candidate] of candidates.entries()) {
    const shareMs = defenseShareMs(
      index,
      candidates.length,
      remainingMs(),
      budgetMs,
    );
    if (shareMs <= 0) {
      return null;
    }
    if (isSafe(candidate, shareMs)) {
      return candidate;
    }
  }

  const [anchor] = sequence;
  if (!anchor) {
    return null;
  }
  for (const candidate of nearbyDefenseCandidates(
    board,
    color,
    anchor,
    played,
    candidates,
  )) {
    const shareMs = Math.min(COACH_NEARBY_DEFENSE_SHARE_MS, remainingMs());
    if (shareMs < COACH_NEARBY_DEFENSE_MIN_MS) {
      break;
    }
    if (isSafe(candidate, shareMs)) {
      return candidate;
    }
  }
  return null;
}

/**
 * 実手の後の相手の追い詰めの詰み木（攻めが相手、受けが自分）。
 *
 * 解説の「相手の攻め」で自分の受けを選べるようにする。受けは長く粘る順に並べる。
 * 時間内に集められなければ undefined（手順 1 本だけを見せる）。
 */
function opponentVctTree(
  board: BoardState,
  played: Position,
  color: Color,
  engine: WasmSearchEngine,
): ForcedWinNode | undefined {
  const result = withStone(board, played, color, () =>
    wasmFindVCTSequenceStrict(
      engine,
      board,
      opponentOf(color),
      COACH_OPPONENT_TREE_OPTIONS,
    ),
  );
  // 木の探索は、同じ手順でも「禁手を突く筋」の印を付けて返すことがある（分岐の
  // どこかが相手の禁手で決まる）。印が違っても、木は相手が打てば勝つ手順の集まり
  // なので、そのまま見せる。呼び方は検出の種類（追い詰め）のまま
  // （2026-12-01: 印で木を捨てていて、実対局で受けの分岐が出なかった）。
  return result?.tree ? orderByResistance(result.tree) : undefined;
}

/**
 * 評価の本体。
 *
 * @param board 着手前の盤面（探索中に一時的に石を置くが、戻して返す）
 * @param played 実手（`board` 上では空点）
 * @param precomputed 先読みの結果。無ければ手順 1 から走る（結果は同じ）
 * @param defenseBudgetMs 受けの検査（手順 5）の予算。テストで、予算を大きく取る
 *   ために変えられる
 */
export function executeCoachEval(
  board: BoardState,
  color: Color,
  played: Position,
  engine: WasmSearchEngine,
  precomputed?: CoachPrecomputeResult,
  defenseBudgetMs = COACH_DEFENSE_BUDGET_MS,
): CoachEvalResult {
  return engine.withNodeClock(COACH_NODE_CLOCK, () =>
    evaluatePlayed(board, color, played, engine, precomputed, defenseBudgetMs),
  );
}

function evaluatePlayed(
  board: BoardState,
  color: Color,
  played: Position,
  engine: WasmSearchEngine,
  precomputed: CoachPrecomputeResult | undefined,
  defenseBudgetMs: number,
): CoachEvalResult {
  const { ownWin } = precomputed ?? precompute(board, color, engine);

  // ── 3. 実手が詰みの手か ──
  if (ownWin) {
    const playedWins =
      isSamePosition(played, ownWin.firstMove) ||
      withStone(board, played, color, () => checkWin(board, played, color)) ||
      findPlayedForcedWin(
        board,
        color,
        played,
        engine,
        COACH_PLAYED_WIN_LIMITS,
        ownWin.doubleMiseMoves,
      ).wins;
    return { ownWin, playedWins, opponentWin: null, safeDefense: null };
  }

  // ── 4. 実手の後の相手の詰み ──
  const opponentColor = opponentOf(color);
  // 候補の検査と同じ関数を使う: 実手が五なら勝ち、相手に五が残っていれば負け
  // （五は四に優先する）、自分の四が残っていれば相手は止めるしかない、を
  // この順で見てから相手の詰みを探す。
  const loss = checkCandidateForcedLoss(
    board,
    played,
    color,
    opponentColor,
    countStones(board),
    engine,
    forcedLossOptionsFor(COACH_OPPONENT_WIN_MS, COACH_OPPONENT_VCT_MS),
  );
  if (!loss) {
    // 実手が四のときは、上の検査は「相手は止めるしかない」として詰みを調べない。
    // 止めた石が相手の四になる（ノリ手）なら、その続きを読む（`coachNori`）。
    const nori = findNoriLoss(board, color, played, countStones(board), engine);
    return {
      ownWin: null,
      playedWins: false,
      opponentWin: nori,
      safeDefense:
        nori &&
        findSafeDefense(
          board,
          color,
          nori.sequence,
          played,
          engine,
          defenseBudgetMs,
        ),
    };
  }
  // 相手の詰みが「次の 1 手で五」か。種類は四追い（vcf）で返ってくるが、
  // 初学者に四追いと言うと通じない（五の点が空いているだけ）ので区別する。
  const [firstThreat] = loss.sequence;
  const opponentFive = withStone(board, played, color, () =>
    findImmediateWin(board, opponentColor),
  );
  const immediateFive =
    loss.sequence.length === 1 &&
    opponentFive !== null &&
    firstThreat !== undefined &&
    isSamePosition(opponentFive, firstThreat);
  const opponentWin: CoachOpponentWin = {
    type: loss.type,
    sequence: loss.sequence,
    tree:
      loss.type === "vct"
        ? opponentVctTree(board, played, color, engine)
        : undefined,
    immediateFive,
    openFour:
      !immediateFive &&
      loss.type === "vcf" &&
      loss.sequence.length === 1 &&
      firstThreat !== undefined &&
      withStone(board, played, color, () =>
        isOpenFourFromOpenThree(board, firstThreat, opponentColor),
      ),
  };

  // ── 5. 受けの検査 ──
  const safeDefense = findSafeDefense(
    board,
    color,
    loss.sequence,
    played,
    engine,
    defenseBudgetMs,
  );
  return { ownWin: null, playedWins: false, opponentWin, safeDefense };
}
