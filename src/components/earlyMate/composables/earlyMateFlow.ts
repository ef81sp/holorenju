/**
 * 序盤即詰み問題の画面の進行
 *
 * 進行の状態遷移（`earlyMateSession`）、判定（`judgeDefense` / `judgeAttack`）、
 * 盤に出すもの（石・印）、フブキの台詞、記録をつなぐ。探索・台詞の出し先・記録の
 * 保存先・待ち時間は引数で受けるので、画面（Vue コンポーネント）も worker も無しで
 * テストできる。画面からは `useEarlyMateFlow` が実物をつないで使う。
 *
 * 待ち（探索の結果、受けの応手を置くまでの間、手順の再生の間）の間に、問題を変える・
 * やり直す・画面を離れることがある。
 *
 * - 待ちから戻ったら、世代（`generation`）が変わっていないことを確かめてから結果を
 *   使う。世代は、問題を始める・やり直す・受けに答える・画面を離れるときに進める
 * - 待ちの間は盤もボタンも止める（`busy`: 判定と受けの応手、`replaying`: 手順の
 *   再生）。再生の手と手の間に着手や 2 本目の再生が入ると、同じ手が棋譜に 2 回入る
 */
import { computed, ref, shallowRef, type ComputedRef, type Ref } from "vue";

import type {
  EarlyMateRecord,
  RecordDelta,
} from "@/logic/earlyMate/earlyMateRecord";
import type {
  EarlyMateMistake,
  EarlyMateProblem,
  EarlyMateSearcher,
} from "@/types/earlyMate";
import type { BoardState, Position } from "@/types/game";

import { fivePoints, opponentOf } from "@/logic/cpu/coach/coachBoard";
import { isSamePosition } from "@/logic/cpu/core/boardUtils";
import { judgeAttack } from "@/logic/earlyMate/attackJudge";
import {
  attackFeedback,
  defenseFeedback,
  defensePrompt,
  type GuideLine,
  hintLine,
  mateDoneLine,
  matePrompt,
  nextMistakeLine,
  noProblemLine,
  replyLine,
  statementOf,
} from "@/logic/earlyMate/earlyMateDialogues";
import {
  attackSideOf,
  defenseSideOf,
} from "@/logic/earlyMate/earlyMateProblem";
import {
  createSession,
  currentMistake,
  type EarlyMateSession,
  hasJustMated,
  isJustAnswered,
  pliesFrom,
  type SessionEvent,
  type SessionPhase,
  step,
} from "@/logic/earlyMate/earlyMateSession";
import { judgeDefense } from "@/logic/earlyMate/judgeDefense";
import {
  filterProblems,
  NO_FILTER,
  pickNext,
  type ProblemFilter,
} from "@/logic/earlyMate/problemFilter";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

/** 盤に出す印。 */
export interface FlowMark {
  /** 種類と位置から作る（毎回変わる id にすると、盤が印を作り直す） */
  id: string;
  position: Position;
  kind: "right" | "mistake" | "hint" | "forbidden";
}

/** 盤に出す石。 */
export interface FlowStone {
  position: Position;
  color: "black" | "white";
  /** 石に書く文字（手数。答えた石は「正」か「誤」、誤着の石は「誤」） */
  label: string;
}

export interface FlowDelays {
  /** 攻め手を置いてから、受けの応手を置くまで */
  reply: number;
  /** 手順の再生で、次の攻め手を置くまで */
  replay: number;
  /** 設定「受けの後、続けて詰みを打つ」で、答え合わせから詰みへ進むまで */
  autoMate: number;
  /** 判定がこれより長引いたら「考え中」を出す */
  thinking: number;
  /** 禁手の印を出しておく時間 */
  forbiddenMark: number;
}

export const DEFAULT_DELAYS: FlowDelays = {
  reply: 400,
  replay: 600,
  autoMate: 1500,
  thinking: 300,
  forbiddenMark: 1000,
};

/** カットイン。win = あっぱれ、lose = ざんねん */
export type FlowCutin = "win" | "lose";

export interface FlowDeps {
  searcher: EarlyMateSearcher & {
    /** 走っている探索を打ち切る（問題を変える・やり直すとき） */
    reset: () => void;
  };
  /** フブキの台詞を出す。台詞の欄は消さない（次の台詞が出るまで、前の台詞を残す） */
  say: (line: GuideLine) => void;
  /**
   * カットインを出す。受けを答えたとき（当てたら あっぱれ、誤ったら ざんねん）と、
   * 自分の手で詰ませたとき（あっぱれ）。手順の再生では出さない
   */
  cutin: (type: FlowCutin) => void;
  /** 記録に足す */
  record: (problem: EarlyMateProblem, delta: RecordDelta) => void;
  recordOf: (problem: EarlyMateProblem) => EarlyMateRecord;
  /** 黒の禁手か */
  isForbidden: (board: BoardState, position: Position) => boolean;
  /** 設定「受けの後、続けて詰みを打つ」 */
  autoMate: () => boolean;
  wait?: (ms: number) => Promise<void>;
  delays?: FlowDelays;
}

export interface EarlyMateFlow {
  problems: Ref<EarlyMateProblem[]>;
  filter: Ref<ProblemFilter>;
  /** 絞り込みに合う問題 */
  filtered: ComputedRef<EarlyMateProblem[]>;
  problem: ComputedRef<EarlyMateProblem | null>;
  phase: ComputedRef<SessionPhase | null>;
  /** 問題文 */
  statement: ComputedRef<string>;
  board: ComputedRef<BoardState>;
  stones: ComputedRef<FlowStone[]>;
  marks: Ref<FlowMark[]>;
  /** 次に盤へ打つ側 */
  sideToMove: ComputedRef<"black" | "white">;
  /** 盤に打てるか（受け待ちか、詰みで待ちが無いとき） */
  canPlace: ComputedRef<boolean>;
  canStartMate: ComputedRef<boolean>;
  /** ヒント・手順の再生を使えるか */
  canHint: ComputedRef<boolean>;
  canRetry: ComputedRef<boolean>;
  /** 判定が長引いている（「考え中」を出す） */
  thinking: Ref<boolean>;
  /** 終了した（「次の問題」を強調する） */
  finished: ComputedRef<boolean>;
  setProblems: (problems: EarlyMateProblem[]) => void;
  start: (problem: EarlyMateProblem) => void;
  /** 絞り込みに合う問題から、いまの問題を除いて 1 問選んで始める。無ければ false */
  next: () => boolean;
  place: (position: Position) => Promise<void>;
  startMate: () => void;
  hint: () => void;
  /** いまの局面から、勝ち手順を詰み（棒四・四四）まで再生する */
  replay: () => Promise<void>;
  retry: () => void;
  /** 画面を離れるとき。走っている待ちを無効にし、以後は台詞も記録も出さない */
  dispose: () => void;
}

const realWait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** 結果を待たずに走らせる（先読みや、時間で出す表示）。 */
function background(promise: Promise<unknown>): void {
  promise.catch((error: unknown) => {
    console.error("序盤即詰み問題: 裏で走らせた処理が失敗しました", error);
  });
}

const markAt = (kind: FlowMark["kind"], position: Position): FlowMark => ({
  id: `${kind}-${position.row}-${position.col}`,
  position,
  kind,
});

/** 詰みの最初の局面（誤着を打った局面）の棋譜。 */
const mateStartOf = (
  problem: EarlyMateProblem,
  mistake: EarlyMateMistake,
): string => `${problem.moves} ${mistake.move}`;

export function createEarlyMateFlow(deps: FlowDeps): EarlyMateFlow {
  const wait = deps.wait ?? realWait;
  const delays = deps.delays ?? DEFAULT_DELAYS;

  const problems = shallowRef<EarlyMateProblem[]>([]);
  const filter = ref<ProblemFilter>({ ...NO_FILTER });
  const session = shallowRef<EarlyMateSession | null>(null);
  /** 盤に出している棋譜 */
  const history = ref("");
  /** 手数の代わりに文字を書く石（棋譜の何手目か。0 始まり） */
  const special = ref<{ index: number; label: string } | null>(null);
  const marks = ref<FlowMark[]>([]);
  /** いまの局面の勝ち手順（詰みの段だけ） */
  const line = shallowRef<Position[]>([]);
  /** 判定か、受けの応手を待っている */
  const busy = ref(false);
  /** 手順を再生している */
  const replaying = ref(false);
  const thinking = ref(false);
  /** 待ちの前後で比べる。変わっていたら、待ちの結果は捨てる */
  let generation = 0;
  let disposed = false;

  const say = (guide: GuideLine): void => {
    if (!disposed) {
      deps.say(guide);
    }
  };

  const position = computed(() => createBoardFromRecord(history.value));
  const problem = computed(() => session.value?.problem ?? null);
  const phase = computed(() => session.value?.phase ?? null);
  const board = computed(() => position.value.board);
  const sideToMove = computed(
    () => position.value.nextColor as "black" | "white",
  );
  const stones = computed<FlowStone[]>(() =>
    history.value
      .split(" ")
      .filter(Boolean)
      .map((move, index) => ({
        position: parseMove(move),
        color: index % 2 === 0 ? "black" : "white",
        label:
          index === special.value?.index
            ? special.value.label
            : String(index + 1),
      })),
  );
  const statement = computed(() =>
    session.value
      ? statementOf(session.value.problem, session.value.phase)
      : "",
  );
  const filtered = computed(() =>
    filterProblems(problems.value, filter.value, deps.recordOf),
  );
  const idle = computed(() => !busy.value && !replaying.value);
  const canPlace = computed(
    () => (phase.value === "defense" || phase.value === "mate") && idle.value,
  );
  const canStartMate = computed(
    () =>
      phase.value === "answered" &&
      idle.value &&
      session.value !== null &&
      currentMistake(session.value) !== null,
  );
  const canHint = computed(
    () => phase.value === "mate" && idle.value && line.value.length > 0,
  );
  const canRetry = computed(
    () => phase.value !== null && phase.value !== "defense",
  );
  const finished = computed(() => phase.value === "done");

  function dispatch(event: SessionEvent): void {
    if (!session.value || disposed) {
      return;
    }
    const result = step(session.value, event);
    session.value = result.session;
    if (result.record) {
      deps.record(result.session.problem, result.record);
    }
  }

  /** 走っている待ちを無効にし、待ちの表示を戻す。 */
  function invalidate(): number {
    generation++;
    busy.value = false;
    replaying.value = false;
    thinking.value = false;
    return generation;
  }

  /** 受け待ちの表示にする。 */
  function showDefense(target: EarlyMateProblem): void {
    history.value = target.moves;
    special.value = null;
    marks.value = [];
    line.value = [];
    say(defensePrompt());
  }

  function start(target: EarlyMateProblem): void {
    if (disposed) {
      return;
    }
    // 答えを見た後に同じ問題を出し直しても、記録の対象には戻さない
    // （「やり直す」と同じ扱い）
    const current = session.value;
    const seen =
      current !== null &&
      current.problem.id === target.id &&
      (current.phase !== "defense" || !current.recordable);
    deps.searcher.reset();
    invalidate();
    session.value = { ...createSession(target), recordable: !seen };
    showDefense(target);
  }

  /**
   * やり直す。盤に出ている段の最初に戻る。
   * - 詰みの途中: 詰みの最初の局面へ（受けの答えと記録はそのまま）
   * - 詰ませた後: いま詰ませた詰みの最初の局面へ（もう一度詰ませても記録しない）
   * - 受けの答え合わせ、または詰みの最初の局面: 受け待ちへ（その後は記録しない）
   */
  function retry(): void {
    const current = session.value;
    if (!current || !canRetry.value || disposed) {
      return;
    }
    // 再生中・判定待ちは、盤がまだ最初の局面でも「途中」として扱う
    const atMateStart =
      current.phase === "mate" &&
      idle.value &&
      history.value === mateStartHistory();
    deps.searcher.reset();
    invalidate();
    if (current.phase === "mate" && !atMateStart) {
      showMateStart();
      return;
    }
    if (hasJustMated(current)) {
      dispatch({ type: "retryMate" });
      showMateStart();
      return;
    }
    dispatch({ type: "retry" });
    showDefense(current.problem);
  }

  /** 詰みの最初の局面（誤着を打った局面）の棋譜。詰ませる誤着が無ければ null。 */
  function mateStartHistory(): string | null {
    const current = session.value;
    const mistake = current && currentMistake(current);
    return current && mistake ? mateStartOf(current.problem, mistake) : null;
  }

  function next(): boolean {
    if (disposed) {
      return false;
    }
    // 絞り込みに合うのがいまの問題だけなら、同じ問題を出し直す
    const picked = pickNext(filtered.value, session.value?.problem.id ?? null);
    if (!picked) {
      say(noProblemLine());
      return false;
    }
    start(picked);
    return true;
  }

  /** 探索の結果を待つ。長引いたら「考え中」を出す。 */
  async function whileThinking<T>(run: () => Promise<T>): Promise<T> {
    const mine = generation;
    let searching = true;
    busy.value = true;
    background(
      wait(delays.thinking).then(() => {
        // 「考え中」を出すのは、まだ同じ探索を待っているときだけ
        if (mine === generation && searching) {
          thinking.value = true;
        }
      }),
    );
    try {
      return await run();
    } finally {
      searching = false;
      if (mine === generation) {
        thinking.value = false;
      }
    }
  }

  /** 禁手の印を、しばらく出して消す。 */
  async function flashForbidden(target: Position): Promise<void> {
    const mine = generation;
    const mark = markAt("forbidden", target);
    marks.value = [mark];
    await wait(delays.forbiddenMark);
    if (mine === generation) {
      marks.value = marks.value.filter((m) => m !== mark);
    }
  }

  /** 第 2 段を始める。最初の局面の勝ち手順は、問題データに焼き込んだもの（探索しない）。 */
  function startMate(): void {
    const current = session.value;
    if (!current || !currentMistake(current) || !canStartMate.value) {
      return;
    }
    dispatch({ type: "startMate" });
    showMateStart();
  }

  /** 詰みの最初の局面（誤着を打った局面）の表示にする。 */
  function showMateStart(): void {
    const current = session.value;
    const mistake = current && currentMistake(current);
    if (!current || !mistake) {
      return;
    }
    const { answer } = current;
    const picked =
      answer?.verdict.kind === "mistake" &&
      answer.verdict.mistake.move === mistake.move;
    history.value = mateStartOf(current.problem, mistake);
    special.value = {
      index: current.problem.moves.split(" ").length,
      label: "誤",
    };
    marks.value = [];
    line.value = mistake.line.split(" ").map(parseMove);
    say(matePrompt(current.problem, mistake, picked));
  }

  /** 第 1 段: 受けを答える。 */
  async function answerDefense(target: Position): Promise<void> {
    const current = session.value;
    if (!current) {
      return;
    }
    const asked = current.problem;
    const move = formatMove(target);
    const forbidden =
      defenseSideOf(asked) === "black" && deps.isForbidden(board.value, target);
    const verdict = judgeDefense(asked, move, forbidden);
    say(defenseFeedback(asked, move, verdict));
    if (verdict.kind === "forbidden") {
      await flashForbidden(target);
      return;
    }
    const mine = invalidate();
    deps.cutin(verdict.kind === "right" ? "win" : "lose");
    dispatch({ type: "answer", move, verdict });
    history.value = `${asked.moves} ${move}`;
    // 選んだ石に、正着なら「正」、詰まされる手なら「誤」と書く
    // （活三を止めない手は、どちらでもないので手数のまま）
    const answerIndex = asked.moves.split(" ").length;
    if (verdict.kind === "right") {
      special.value = { index: answerIndex, label: "正" };
    } else if (verdict.kind === "mistake" || verdict.kind === "losing") {
      special.value = { index: answerIndex, label: "誤" };
    } else {
      special.value = null;
    }
    marks.value = [
      ...asked.right
        .filter((right) => right !== move)
        .map((right) => markAt("right", parseMove(right))),
      ...asked.mistakes
        .filter((mistake) => mistake.move !== move)
        .map((mistake) => markAt("mistake", parseMove(mistake.move))),
    ];
    if (deps.autoMate() && session.value && isJustAnswered(session.value)) {
      await wait(delays.autoMate);
      if (mine === generation && canStartMate.value) {
        startMate();
      }
    }
  }

  /**
   * 第 2 段: 攻め手を打つ。置けたら true。
   *
   * 呼ぶ側が、ほかの待ちが無いこと（`busy` でないこと）を確かめる。
   */
  async function playAttack(target: Position): Promise<boolean> {
    const current = session.value;
    if (!current || busy.value) {
      return false;
    }
    const mine = generation;
    const before = history.value;
    const attacker = attackSideOf(current.problem);
    // 判定は盤に一時的に石を置くので、表示用とは別の盤を渡す
    const judgement = await whileThinking(() =>
      judgeAttack(
        {
          board: createBoardFromRecord(before).board,
          attacker,
          history: before,
          move: target,
          line: line.value,
        },
        deps.searcher,
      ),
    );
    if (mine !== generation) {
      return false;
    }
    switch (judgement.kind) {
      case "accepted":
        // 認めた手を置き、少し待ってから受けの応手を置く。その間は盤を止めたまま
        marks.value = [];
        history.value = `${before} ${formatMove(target)}`;
        await wait(delays.reply);
        if (mine !== generation) {
          return false;
        }
        history.value = `${history.value} ${formatMove(judgement.reply)}`;
        line.value = judgement.nextLine;
        busy.value = false;
        say(
          replyLine(
            formatMove(judgement.reply),
            // 受けが四か（相手に五の点ができたか）
            fivePoints(
              createBoardFromRecord(history.value).board,
              opponentOf(attacker),
            ).length > 0,
          ),
        );
        return true;
      case "five":
      case "mate": {
        busy.value = false;
        marks.value = [];
        history.value = `${before} ${formatMove(target)}`;
        line.value = [];
        dispatch({
          type: "mateDone",
          plies: pliesFrom(mateStartHistory() ?? before, history.value),
        });
        if (!replaying.value) {
          deps.cutin("win");
        }
        const following = session.value && currentMistake(session.value);
        // 誤着が残っていれば、次の誤着の詰みを案内する
        if (session.value?.phase === "answered" && following) {
          say(nextMistakeLine(following));
        } else {
          say(mateDoneLine(judgement.kind === "mate" ? judgement.by : "five"));
        }
        return true;
      }
      case "forbidden":
        busy.value = false;
        say(attackFeedback("forbidden"));
        await flashForbidden(target);
        return false;
      case "notFound":
      case "fourNotBlocked":
        busy.value = false;
        say(attackFeedback(judgement.kind));
        return false;
      default: {
        const exhaustive: never = judgement;
        return exhaustive;
      }
    }
  }

  async function place(target: Position): Promise<void> {
    if (!canPlace.value || disposed) {
      return;
    }
    const occupied = board.value[target.row]?.[target.col] ?? null;
    if (occupied !== null) {
      return;
    }
    if (phase.value === "defense") {
      await answerDefense(target);
    } else {
      await playAttack(target);
    }
  }

  function hint(): void {
    const [first] = line.value;
    if (!canHint.value || !first) {
      return;
    }
    dispatch({ type: "help" });
    marks.value = [markAt("hint", first)];
    say(hintLine(formatMove(first)));
  }

  async function replay(): Promise<void> {
    if (!canHint.value || disposed) {
      return;
    }
    const mine = generation;
    dispatch({ type: "help" });
    // 再生の間は、手と手の間も含めて、盤とボタンを止める
    replaying.value = true;
    try {
      // 詰み手数の上限（11 手）を大きく超えたら打ち切る
      for (let turn = 0; turn < 20; turn++) {
        const [first] = line.value;
        if (mine !== generation || phase.value !== "mate" || !first) {
          return;
        }
        // 探索の結果を待つ必要があるので、順に進める
        // oxlint-disable-next-line no-await-in-loop
        const placed = await playAttack(first);
        if (mine !== generation || !placed) {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop
        await wait(delays.replay);
      }
    } finally {
      if (mine === generation) {
        replaying.value = false;
      }
    }
  }

  function setProblems(list: EarlyMateProblem[]): void {
    problems.value = list;
  }

  function dispose(): void {
    disposed = true;
    invalidate();
  }

  return {
    problems,
    filter,
    filtered,
    problem,
    phase,
    statement,
    board,
    stones,
    marks,
    sideToMove,
    canPlace,
    canStartMate,
    canHint,
    canRetry,
    thinking,
    finished,
    setProblems,
    start,
    next,
    place,
    startMate,
    hint,
    replay,
    retry,
    dispose,
  };
}

/** 盤の印が、その点にあるか。 */
export function hasMark(
  marks: FlowMark[],
  kind: FlowMark["kind"],
  position: Position,
): boolean {
  return marks.some(
    (mark) => mark.kind === kind && isSamePosition(mark.position, position),
  );
}
