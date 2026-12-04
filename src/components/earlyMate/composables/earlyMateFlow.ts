/**
 * 序盤即詰み問題の画面の進行
 *
 * 進行の状態遷移（`earlyMateSession`）、第 1 段の判定（`judgeDefense`）、第 2 段の
 * 進行（`mateStage`）、盤に出すもの（石・印）、フブキの台詞、記録をつなぐ。探索・台詞の出し先・記録の
 * 保存先・待ち時間は引数で受けるので、画面（Vue コンポーネント）も worker も無しで
 * テストできる。画面からは `useEarlyMateFlow` が実物をつないで使う。
 *
 * 待ち（CPU の受けやヒントの探索、受けの応手を置くまでの間、手順の再生の間）の間に、問題を変える・
 * やり直す・画面を離れることがある。
 *
 * - 待ちから戻ったら、世代（`generation`）が変わっていないことを確かめてから結果を
 *   使う。世代は、問題を始める・やり直す・受けに答える・画面を離れるときに進める
 * - 待ちの間は盤もボタンも止める（`busy`: 探索と受けの応手、`replaying`: 手順の
 *   再生）。再生の手と手の間に着手や 2 本目の再生が入ると、同じ手が棋譜に 2 回入る
 */
import { computed, ref, shallowRef, type ComputedRef, type Ref } from "vue";

import type {
  EarlyMateRecord,
  RecordDelta,
} from "@/logic/earlyMate/earlyMateRecord";
import type { EarlyMateEngine, EarlyMateProblem } from "@/types/earlyMate";
import type { BoardState, Position } from "@/types/game";

import { isSamePosition } from "@/logic/cpu/core/boardUtils";
import {
  defenseFeedback,
  defensePrompt,
  type GuideLine,
  noProblemLine,
  statementOf,
} from "@/logic/earlyMate/earlyMateDialogues";
import { defenseSideOf } from "@/logic/earlyMate/earlyMateProblem";
import {
  createSession,
  currentMistake,
  type EarlyMateSession,
  isJustAnswered,
  retryTargetOf,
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

import { createMateStage } from "./mateStage";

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
  /** 探索がこれより長引いたら「考え中」を出す */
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
  engine: EarlyMateEngine & {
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
  /** 探索が長引いている（「考え中」を出す） */
  thinking: Ref<boolean>;
  /** 終了した（「次の問題」を強調する） */
  finished: ComputedRef<boolean>;
  setProblems: (problems: EarlyMateProblem[]) => void;
  start: (problem: EarlyMateProblem) => void;
  /** 絞り込みに合う問題から、いまの問題を除いて 1 問選んで始める。無ければ false */
  next: () => boolean;
  place: (position: Position) => Promise<void>;
  startMate: () => void;
  /** いまの局面の勝ち手順の初手を示す（無ければ探す） */
  hint: () => Promise<void>;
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
  /** 探索か、受けの応手を待っている */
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
    () => phase.value === "mate" && idle.value && mateStage.hintable.value,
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

  const mateStage = createMateStage({
    session: () => session.value,
    dispatch,
    history: () => history.value,
    setHistory: (value) => {
      history.value = value;
    },
    showMateStartBoard: (startHistory) => {
      const current = session.value;
      history.value = startHistory;
      special.value = current
        ? { index: current.problem.moves.split(" ").length, label: "誤" }
        : null;
    },
    setMarks: (value) => {
      marks.value = value;
    },
    markAt,
    say,
    cutin: (type) => {
      if (!disposed) {
        deps.cutin(type);
      }
    },
    engine: deps.engine,
    generation: () => generation,
    setBusy: (value) => {
      busy.value = value;
    },
    setReplaying: (value) => {
      replaying.value = value;
    },
    replaying: () => replaying.value,
    whileThinking,
    flashForbidden,
    wait,
    delays,
  });

  /** 受け待ちの表示にする。 */
  function showDefense(target: EarlyMateProblem): void {
    history.value = target.moves;
    special.value = null;
    marks.value = [];
    mateStage.reset();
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
    deps.engine.reset();
    invalidate();
    session.value = { ...createSession(target), recordable: !seen };
    showDefense(target);
  }

  /** やり直す。行き先は `retryTargetOf`（盤に出ている段の最初）。 */
  function retry(): void {
    const current = session.value;
    if (!current || !canRetry.value || disposed) {
      return;
    }
    // 再生中・探索待ちは、盤がまだ最初の局面でも「途中」として扱う
    const mistake = currentMistake(current);
    const atMateStart =
      current.phase === "mate" &&
      idle.value &&
      mistake !== null &&
      history.value === `${current.problem.moves} ${mistake.move}`;
    const target = retryTargetOf(current, atMateStart);
    deps.engine.reset();
    invalidate();
    if (target.event) {
      dispatch(target.event);
    }
    if (target.show === "mateStart") {
      mateStage.showStart();
    } else {
      showDefense(current.problem);
    }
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

  /** 第 2 段を始める。 */
  function startMate(): void {
    const current = session.value;
    if (!current || !currentMistake(current) || !canStartMate.value) {
      return;
    }
    dispatch({ type: "startMate" });
    mateStage.showStart();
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
      await mateStage.play(target);
    }
  }

  async function hint(): Promise<void> {
    if (!canHint.value || disposed) {
      return;
    }
    await mateStage.hint();
  }

  async function replay(): Promise<void> {
    if (!canHint.value || disposed) {
      return;
    }
    await mateStage.replay();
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
