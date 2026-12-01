/**
 * 指導対局の評価の窓口（先読みと評価の順序・突き合わせ）のテスト
 *
 * docs/coach-mode/08 §3.5。worker は偽物に差し替え、要求の送信と worker の作り直しを
 * 観測する。
 */

import { describe, expect, test } from "vitest";

import type {
  CoachEvalResult,
  CoachPrecomputeResult,
  CoachWorkerRequest,
} from "@/types/coach";

import { createCoachEvalClient, type WorkerLike } from "./coachEvalClient";

const NO_WIN: CoachPrecomputeResult = { ownWin: null };
const QUIET: CoachEvalResult = {
  ownWin: null,
  playedWins: false,
  opponentWin: null,
  safeDefense: null,
};

type EvalRequest = Extract<CoachWorkerRequest, { requestId: number }>;

class FakeWorker implements WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  posted: CoachWorkerRequest[] = [];
  terminated = false;
  postMessage(request: CoachWorkerRequest): void {
    this.posted.push(request);
  }
  terminate(): void {
    this.terminated = true;
  }
  /** 探索の要求（warmup 以外）。 */
  get requests(): EvalRequest[] {
    return this.posted.filter(
      (r): r is EvalRequest => r.coachMode !== "warmup",
    );
  }
  /** 最後に送られた探索の要求。 */
  get lastRequest(): EvalRequest | undefined {
    const { requests } = this;
    return requests[requests.length - 1];
  }
  respond(data: unknown): void {
    this.onmessage?.({ data });
  }
}

function setup(): {
  client: ReturnType<typeof createCoachEvalClient>;
  workers: FakeWorker[];
  current: () => FakeWorker;
} {
  const workers: FakeWorker[] = [];
  const client = createCoachEvalClient(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  return { client, workers, current: () => workers[workers.length - 1]! };
}

function answerPrecompute(
  worker: FakeWorker,
  result: CoachPrecomputeResult | null = NO_WIN,
): void {
  const request = worker.requests.find((r) => r.coachMode === "precompute");
  worker.respond({
    mode: "coachPrecompute",
    requestId: request?.requestId,
    result,
  });
}

function answerEval(
  worker: FakeWorker,
  result: CoachEvalResult | null = QUIET,
): void {
  const request = worker.requests.find((r) => r.coachMode === "eval");
  worker.respond({ mode: "coachEval", requestId: request?.requestId, result });
}

describe("createCoachEvalClient: 起動", () => {
  test("要求が来るまで worker を作らない（指導オフの対局では作られない）", () => {
    const { workers } = setup();
    expect(workers).toHaveLength(0);
  });

  test("最初の要求で worker を作り、warmup を先に送る", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    expect(workers).toHaveLength(1);
    expect(workers[0]!.posted.map((r) => r.coachMode)).toEqual([
      "warmup",
      "precompute",
    ]);
  });
});

describe("createCoachEvalClient: 先読み", () => {
  test("局面の先読みを要求する", () => {
    const { client, current } = setup();
    client.precompute("H8 I9");
    expect(current().requests).toEqual([
      expect.objectContaining({
        moveHistory: "H8 I9",
        coachMode: "precompute",
      }),
    ]);
  });

  test("同じ局面を 2 度頼んでも要求は 1 回（打ち直しで同じ局面に戻る場合）", () => {
    const { client, current } = setup();
    client.precompute("H8 I9");
    answerPrecompute(current());
    client.precompute("H8 I9");
    expect(current().requests).toHaveLength(1);
  });

  test("別の局面に変わったとき、古い先読みが走っていれば worker を作り直す", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    client.precompute("H8 I9 I8 J8");
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[1]!.requests).toEqual([
      expect.objectContaining({ moveHistory: "H8 I9 I8 J8" }),
    ]);
  });

  test("古い先読みが終わっていれば worker は作り直さない", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    answerPrecompute(workers[0]!);
    client.precompute("H8 I9 I8 J8");
    expect(workers).toHaveLength(1);
  });
});

describe("createCoachEvalClient: 先読みの完了の通知", () => {
  function setupWithListener(): {
    client: ReturnType<typeof createCoachEvalClient>;
    worker: () => FakeWorker;
    notified: [string, CoachPrecomputeResult][];
  } {
    const workers: FakeWorker[] = [];
    const notified: [string, CoachPrecomputeResult][] = [];
    const client = createCoachEvalClient(
      () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
      (history, result) => {
        notified.push([history, result]);
      },
    );
    return { client, worker: () => workers[workers.length - 1]!, notified };
  }

  test("結果が届いたら、局面と結果を知らせる", () => {
    const { client, worker, notified } = setupWithListener();
    client.precompute("H8 I9");
    expect(notified).toEqual([]);
    answerPrecompute(worker());
    expect(notified).toEqual([["H8 I9", NO_WIN]]);
  });

  test("失敗した先読みと、保持済みの結果の使い回しは知らせない", () => {
    const { client, worker, notified } = setupWithListener();
    client.precompute("H8 I9");
    answerPrecompute(worker(), null);
    client.precompute("H8 I9");
    expect(notified).toEqual([]);
  });

  test("局面が変わった後に届いた古い結果は知らせない", () => {
    const { client, worker, notified } = setupWithListener();
    client.precompute("H8 I9");
    const old = worker();
    client.precompute("H8 I9 I8 J8");
    answerPrecompute(old);
    expect(notified).toEqual([]);
  });
});

describe("createCoachEvalClient: 評価", () => {
  test("先読みが終わっていれば、その結果を添えて評価を要求する", () => {
    const { client, current } = setup();
    const precomputed: CoachPrecomputeResult = {
      ownWin: {
        type: "vcf",
        firstMove: { row: 7, col: 6 },
        doubleMiseMoves: [],
      },
    };
    client.precompute("H8 I9");
    answerPrecompute(current(), precomputed);
    client.evaluateMove("H8 I9 I8");
    expect(current().lastRequest).toMatchObject({
      moveHistory: "H8 I9 I8",
      moveIndex: 2,
      coachMode: "eval",
      precomputed,
    });
  });

  test("相手の手の確認の指定は、先読みの要求に載せる", () => {
    const { client, current } = setup();
    client.precompute("H8 I9", { checkReply: true });
    expect(current().lastRequest).toMatchObject({
      coachMode: "precompute",
      moveHistory: "H8 I9",
      checkReply: true,
    });
  });

  test("受けの検査を省く指定は、評価の要求に載せる", () => {
    const { client, current } = setup();
    client.evaluateMove("H8 I9 I8", { skipDefense: true });
    expect(current().lastRequest).toMatchObject({
      coachMode: "eval",
      skipDefense: true,
    });
  });

  test("先読みが走っている間に着手したら、worker を止めずに応答を待ってから評価を送る", async () => {
    const { client, workers, current } = setup();
    client.precompute("H8 I9");
    const promise = client.evaluateMove("H8 I9 I8");
    expect(workers).toHaveLength(1);
    expect(current().requests.filter((r) => r.coachMode === "eval")).toEqual(
      [],
    );

    answerPrecompute(current());
    expect(current().lastRequest).toMatchObject({
      coachMode: "eval",
      precomputed: NO_WIN,
    });

    answerEval(current());
    await expect(promise).resolves.toEqual(QUIET);
  });

  test("先読みが無い局面の着手は、先読みなしで評価を送る", () => {
    const { client, current } = setup();
    client.evaluateMove("H8 I9 I8");
    expect(current().lastRequest).toEqual({
      coachMode: "eval",
      requestId: expect.any(Number),
      moveHistory: "H8 I9 I8",
      moveIndex: 2,
      precomputed: undefined,
    });
  });

  test("別の局面の先読みが走っているときの着手は、worker を作り直してから評価を送る", () => {
    const { client, workers } = setup();
    client.precompute("A1 B2");
    client.evaluateMove("H8 I9 I8");
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[1]!.lastRequest).toMatchObject({ coachMode: "eval" });
  });

  test("先読みが失敗（null）なら、先読みなしで評価を送る", () => {
    const { client, current } = setup();
    client.precompute("H8 I9");
    answerPrecompute(current(), null);
    client.evaluateMove("H8 I9 I8");
    expect(current().lastRequest).toMatchObject({
      coachMode: "eval",
      precomputed: undefined,
    });
  });

  test("番号の合わない応答は捨てる", async () => {
    const { client, current } = setup();
    const promise = client.evaluateMove("H8 I9 I8");
    let settled = false;
    const watcher = promise.then(() => {
      settled = true;
    });
    current().respond({ mode: "coachEval", requestId: -1, result: QUIET });
    await Promise.resolve();
    expect(settled).toBe(false);
    answerEval(current());
    await expect(promise).resolves.toEqual(QUIET);
    await watcher;
  });
});

describe("createCoachEvalClient: 打ち切り", () => {
  test("評価中に abortEvaluation すると null で解決し、worker を止める", async () => {
    const { client, workers } = setup();
    const promise = client.evaluateMove("H8 I9 I8");
    client.abortEvaluation();
    await expect(promise).resolves.toBeNull();
    expect(workers[0]!.terminated).toBe(true);
  });

  test("止めた後の要求は、新しい worker に送る", () => {
    const { client, workers } = setup();
    client.evaluateMove("H8 I9 I8");
    client.abortEvaluation();
    client.precompute("H8 I9 I8 J8");
    expect(workers).toHaveLength(2);
    expect(workers[1]!.requests).toEqual([
      expect.objectContaining({ coachMode: "precompute" }),
    ]);
  });

  test("先読みの応答を待っている評価を打ち切ると、走っている先読みも止める", async () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    const promise = client.evaluateMove("H8 I9 I8");
    client.abortEvaluation();
    await expect(promise).resolves.toBeNull();
    expect(workers[0]!.terminated).toBe(true);
    // 止めた先読みの結果は持っていないので、同じ局面を頼むと要求し直す。
    client.precompute("H8 I9");
    expect(workers[1]!.requests).toHaveLength(1);
  });

  test("abortEvaluation は終わっている先読みの結果を残す", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    answerPrecompute(workers[0]!);
    client.evaluateMove("H8 I9 I8");
    client.abortEvaluation();
    // 打ち直しで同じ局面に戻っても、先読みは要求し直さない。
    client.precompute("H8 I9");
    expect(workers).toHaveLength(1);
  });

  test("何も走っていなければ abortEvaluation も cancel も worker を止めない", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    answerPrecompute(workers[0]!);
    client.abortEvaluation();
    client.cancel();
    expect(workers[0]!.terminated).toBe(false);
  });

  test("cancel は走っている先読みを止め、持っている結果も捨てる", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    client.cancel();
    expect(workers[0]!.terminated).toBe(true);
    // 同じ局面をもう一度頼むと、結果を持っていないので要求し直す。
    client.precompute("H8 I9");
    expect(workers[1]!.requests).toHaveLength(1);
  });

  test("評価の途中で次の局面の先読みが来たら、古い評価を捨てて worker を作り直す", async () => {
    const { client, workers } = setup();
    const promise = client.evaluateMove("H8 I9 I8");
    client.precompute("H8 I9 I8 J8");
    await expect(promise).resolves.toBeNull();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.requests).toEqual([
      expect.objectContaining({ coachMode: "precompute" }),
    ]);
  });

  test("worker が異常終了したら、待っている評価を null で解決し、次の要求で作り直す", async () => {
    const { client, workers } = setup();
    const promise = client.evaluateMove("H8 I9 I8");
    workers[0]!.onerror?.();
    await expect(promise).resolves.toBeNull();
    expect(workers[0]!.terminated).toBe(true);
    client.precompute("H8 I9 I8 J8");
    expect(workers).toHaveLength(2);
  });

  test("dispose は worker を止める", () => {
    const { client, workers } = setup();
    client.precompute("H8 I9");
    client.dispose();
    expect(workers[0]!.terminated).toBe(true);
  });
});
