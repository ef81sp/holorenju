/**
 * 序盤即詰み問題の第 2 段（詰み）の進行
 *
 * 利用者は自由に打てる（禁手と、相手の四を止めない手だけ打たせない）。止められない四
 * （棒四・四四）か五を作れば詰み、CPU に五か止められない四を作られたら失敗（lost）。
 * docs/plans/early-mate-free-play-2026-12-04.md
 *
 * - CPU の受け: 焼き込んだ手順（Rapfi の読み）の初手なら手順の受け、それ以外は
 *   探索の口（`EarlyMateEngine.reply`）の手
 * - ヒント・手順を見る: いまの手順（`mateLine`）を使う。無ければ探索（`findWin`）で
 *   探し、見つからなければ「示せない」と言う
 *
 * 盤・台詞・記録・待ちの表示は持たず、進行（`earlyMateFlow`）から `MateStageContext`
 * で受ける。待ちから戻ったら、世代が変わっていないことを確かめてから結果を使う。
 */
import { computed, shallowRef, type ComputedRef } from "vue";

import type { EarlyMateEngine } from "@/types/earlyMate";
import type { Position } from "@/types/game";

import { fivePoints, opponentOf } from "@/logic/cpu/coach/coachBoard";
import { isForbiddenForBlack } from "@/logic/cpu/wasm/forbiddenAdapter";
import {
  attackFeedback,
  type GuideLine,
  hintLine,
  lostLine,
  mateDoneLine,
  matePrompt,
  noHintLine,
  replyFailedLine,
  replyLine,
} from "@/logic/earlyMate/earlyMateDialogues";
import { attackSideOf } from "@/logic/earlyMate/earlyMateProblem";
import {
  currentMistake,
  type EarlyMateSession,
  pliesFrom,
  type SessionEvent,
} from "@/logic/earlyMate/earlyMateSession";
import {
  judgeAttack,
  judgeReply,
  type UnstoppableFour,
} from "@/logic/earlyMate/mateJudge";
import {
  advance,
  bakedLine,
  hintOf,
  type MateLine,
  replyOf,
} from "@/logic/earlyMate/mateLine";
import { createBoardFromRecord, formatMove } from "@/logic/gameRecordParser";

import type { FlowCutin, FlowDelays, FlowMark } from "./earlyMateFlow";

/** 進行から受け取るもの。盤や待ちの状態は、読み書きの関数で受ける。 */
export interface MateStageContext {
  session: () => EarlyMateSession | null;
  dispatch: (event: SessionEvent) => void;
  /** 盤に出している棋譜 */
  history: () => string;
  setHistory: (history: string) => void;
  /** 詰みの最初の局面（誤着の石に「誤」と書く）を盤に出す */
  showMateStartBoard: (history: string) => void;
  setMarks: (marks: FlowMark[]) => void;
  markAt: (kind: FlowMark["kind"], position: Position) => FlowMark;
  say: (line: GuideLine) => void;
  cutin: (type: FlowCutin) => void;
  engine: EarlyMateEngine;
  /** いまの世代（問題を変える・やり直すときに進む） */
  generation: () => number;
  setBusy: (busy: boolean) => void;
  setReplaying: (replaying: boolean) => void;
  replaying: () => boolean;
  /** 探索の結果を待つ。長引いたら「考え中」を出す */
  whileThinking: <T>(run: () => Promise<T>) => Promise<T>;
  flashForbidden: (position: Position) => Promise<void>;
  wait: (ms: number) => Promise<void>;
  delays: FlowDelays;
}

export interface MateStage {
  /** ヒント・手順を見るを使えるか（探して無かった局面では使えない） */
  hintable: ComputedRef<boolean>;
  /** 詰みの最初の局面を出す（始める・やり直す） */
  showStart: () => void;
  /** 利用者の手。呼ぶ側が、待ちの無いことを確かめる */
  play: (target: Position) => Promise<void>;
  hint: () => Promise<void>;
  replay: () => Promise<void>;
  /** 手順と、CPU の手が取れなかった回数を捨てる（問題を変える・やり直すとき） */
  reset: () => void;
}

/** 手順の再生の上限（攻めと受けの組の数）。探した手順も含め、これより長い詰みは無い */
const MAX_REPLAY_TURNS = 40;

/** 詰みの最初の局面（誤着を打った局面）の棋譜。 */
function mateStartOf(session: EarlyMateSession): string | null {
  const mistake = currentMistake(session);
  return mistake ? `${session.problem.moves} ${mistake.move}` : null;
}

export function createMateStage(ctx: MateStageContext): MateStage {
  const line = shallowRef<MateLine>({ source: "unknown" });
  /** 同じ局面で、CPU の手が続けて取れなかった回数 */
  let replyFailures = 0;

  const hintable = computed(() => line.value.source !== "none");

  function reset(): void {
    line.value = { source: "unknown" };
    replyFailures = 0;
  }

  function showStart(): void {
    const session = ctx.session();
    const mistake = session && currentMistake(session);
    const start = session && mateStartOf(session);
    if (!session || !mistake || !start) {
      return;
    }
    const { answer } = session;
    const picked =
      answer?.verdict.kind === "mistake" &&
      answer.verdict.mistake.move === mistake.move;
    reset();
    ctx.showMateStartBoard(start);
    ctx.setMarks([]);
    line.value = bakedLine(mistake.line);
    ctx.say(matePrompt(session.problem, mistake, picked));
  }

  /** CPU の手として置けるか（空点で、黒なら禁手でない）。 */
  function isPlayable(history: string, move: Position): boolean {
    const { board, nextColor } = createBoardFromRecord(history);
    if (board[move.row]?.[move.col] !== null) {
      return false;
    }
    return !(
      nextColor === "black" && isForbiddenForBlack(board, move.row, move.col)
    );
  }

  /** 詰ませた。手順の再生で終えたら、手数を言わない（`replayed`）。 */
  function finish(by: UnstoppableFour | "five", replayed: boolean): void {
    const session = ctx.session();
    const mistake = session && currentMistake(session);
    const start = session && mateStartOf(session);
    if (!session || !mistake || !start) {
      return;
    }
    const plies = pliesFrom(start, ctx.history());
    line.value = { source: "unknown" };
    ctx.setMarks([]);
    ctx.dispatch({ type: "mateDone", plies });
    if (!replayed) {
      ctx.cutin("win");
    }
    const after = ctx.session();
    // 誤着が残っていれば、続けて次の誤着の詰みを案内する
    const following =
      after?.phase === "answered" ? currentMistake(after) : null;
    ctx.say(
      mateDoneLine(
        by,
        replayed ? null : { plies, shortest: mistake.mate },
        following ?? undefined,
      ),
    );
  }

  /** CPU の受けを置き、勝ち負けを決める。 */
  function placeReply(attack: Position, reply: Position): void {
    const before = ctx.history();
    const { board, nextColor } = createBoardFromRecord(before);
    const defender = nextColor as "black" | "white";
    const outcome = judgeReply(board, defender, reply);
    ctx.setHistory(`${before} ${formatMove(reply)}`);
    if (outcome.kind === "continue") {
      line.value = advance(line.value, attack, reply);
      ctx.say(replyLine(formatMove(reply), outcome.replyIsFour));
      return;
    }
    line.value = { source: "unknown" };
    ctx.dispatch({ type: "lost" });
    ctx.cutin("lose");
    ctx.say(lostLine(outcome.kind === "five" ? "five" : outcome.by));
  }

  /**
   * 攻めの 1 手を打ち、受けを置く。置けたら true。
   *
   * @param preset 受けを決めてある（手順の再生）。無ければ手順か CPU から取る
   */
  async function step(
    target: Position,
    preset: Position | null,
  ): Promise<boolean> {
    const session = ctx.session();
    if (!session || session.phase !== "mate") {
      return false;
    }
    const mine = ctx.generation();
    const before = ctx.history();
    const attacker = attackSideOf(session.problem);
    const judgement = judgeAttack(
      createBoardFromRecord(before).board,
      attacker,
      target,
    );
    switch (judgement.kind) {
      case "forbidden":
        ctx.say(attackFeedback("forbidden"));
        await ctx.flashForbidden(target);
        return false;
      case "fourNotBlocked":
        ctx.say(attackFeedback("fourNotBlocked"));
        return false;
      case "five":
        ctx.setHistory(`${before} ${formatMove(target)}`);
        finish("five", ctx.replaying());
        return true;
      case "mate":
        ctx.setHistory(`${before} ${formatMove(target)}`);
        finish(judgement.by, ctx.replaying());
        return true;
      case "play":
        break;
      default: {
        const exhaustive: never = judgement;
        return exhaustive;
      }
    }

    ctx.setMarks([]);
    const played = `${before} ${formatMove(target)}`;
    ctx.setHistory(played);
    ctx.setBusy(true);
    try {
      const started = performance.now();
      const fixed = preset ?? replyOf(line.value, target);
      const reply =
        fixed ?? (await ctx.whileThinking(() => ctx.engine.reply(played)));
      if (mine !== ctx.generation()) {
        return false;
      }
      // 探索に時間がかかった分は、受けを置くまでの間から引く
      await ctx.wait(
        Math.max(0, ctx.delays.reply - (performance.now() - started)),
      );
      if (mine !== ctx.generation()) {
        return false;
      }
      if (!reply || !isPlayable(played, reply)) {
        // 利用者の手を取り消す（手順は進めない）
        ctx.setHistory(before);
        replyFailures++;
        ctx.say(replyFailedLine(replyFailures > 1));
        return false;
      }
      replyFailures = 0;
      placeReply(target, reply);
      return true;
    } finally {
      if (mine === ctx.generation()) {
        ctx.setBusy(false);
      }
    }
  }

  async function play(target: Position): Promise<void> {
    await step(target, null);
  }

  /**
   * 盤から決まる次の一手: 自分に五の点があれば五、相手に五の点があれば（受けが四）
   * 止め。どちらも無ければ null。
   */
  function forcedMove(history: string): Position | null {
    const { board, nextColor } = createBoardFromRecord(history);
    const attacker = nextColor as "black" | "white";
    const [five] = fivePoints(board, attacker);
    const [block] = fivePoints(board, opponentOf(attacker));
    return five ?? block ?? null;
  }

  /** いまの局面の手順。無ければ探す（探した結果は、次の着手まで覚える）。 */
  async function ensureLine(): Promise<MateLine> {
    const current = line.value;
    if (current.source !== "unknown") {
      return current;
    }
    const history = ctx.history();
    const forced = forcedMove(history);
    if (forced) {
      return { source: "searched", moves: [forced] };
    }
    const mine = ctx.generation();
    ctx.setBusy(true);
    try {
      const found = await ctx.whileThinking(() => ctx.engine.findWin(history));
      if (mine !== ctx.generation()) {
        return { source: "unknown" };
      }
      const session = ctx.session();
      const [first] = found ?? [];
      // 探した手順の初手も、打てる手か確かめる（打てなければ、示せない）
      const kind =
        session && first
          ? judgeAttack(
              createBoardFromRecord(history).board,
              attackSideOf(session.problem),
              first,
            ).kind
          : null;
      const playable =
        kind !== null && kind !== "forbidden" && kind !== "fourNotBlocked";
      line.value =
        found && playable
          ? { source: "searched", moves: found }
          : { source: "none" };
      return line.value;
    } finally {
      if (mine === ctx.generation()) {
        ctx.setBusy(false);
      }
    }
  }

  async function hint(): Promise<void> {
    const mine = ctx.generation();
    const found = await ensureLine();
    if (mine !== ctx.generation()) {
      return;
    }
    const first = hintOf(found);
    if (!first) {
      ctx.say(noHintLine());
      return;
    }
    ctx.dispatch({ type: "help" });
    ctx.setMarks([ctx.markAt("hint", first)]);
    ctx.say(hintLine(formatMove(first)));
  }

  async function replay(): Promise<void> {
    const mine = ctx.generation();
    ctx.setReplaying(true);
    try {
      for (let turn = 0; turn < MAX_REPLAY_TURNS; turn++) {
        // 手順を探し、手を置き、受けを待つので、順に進める
        // oxlint-disable-next-line no-await-in-loop
        const found = await ensureLine();
        if (mine !== ctx.generation()) {
          return;
        }
        const [attack, reply] = "moves" in found ? found.moves : [];
        if (!attack) {
          ctx.say(noHintLine());
          return;
        }
        if (turn === 0) {
          ctx.dispatch({ type: "help" });
        }
        // oxlint-disable-next-line no-await-in-loop
        const placed = await step(attack, reply ?? null);
        if (
          mine !== ctx.generation() ||
          !placed ||
          ctx.session()?.phase !== "mate"
        ) {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop
        await ctx.wait(ctx.delays.replay);
      }
    } finally {
      if (mine === ctx.generation()) {
        ctx.setReplaying(false);
      }
    }
  }

  return { hintable, showStart, play, hint, replay, reset };
}
