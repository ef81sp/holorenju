import { describe, expect, it } from "vitest";

import type {
  EarlyMateWorkerRequest,
  EarlyMateWorkerResponse,
} from "@/types/earlyMate";
import type { Position } from "@/types/game";

import type { WorkerLike } from "../workerLike";

import { createEarlyMateClient } from "./earlyMateClient";

type FakeWorker = WorkerLike<EarlyMateWorkerRequest> & {
  requests: EarlyMateWorkerRequest[];
  terminated: boolean;
  reply: (response: EarlyMateWorkerResponse) => void;
};

/** 偽物の worker を作る工場。作った worker を順に覚える。 */
function fakeWorkers(): { create: () => FakeWorker; made: FakeWorker[] } {
  const made: FakeWorker[] = [];
  const create = (): FakeWorker => {
    const worker: FakeWorker = {
      requests: [],
      terminated: false,
      onmessage: null,
      onerror: null,
      postMessage(request) {
        worker.requests.push(request);
      },
      terminate() {
        worker.terminated = true;
      },
      reply(response) {
        worker.onmessage?.({ data: response });
      },
    };
    made.push(worker);
    return worker;
  };
  return { create, made };
}

const line: Position[] = [{ row: 7, col: 7 }];
const move: Position = { row: 3, col: 4 };
/** 最後に送った要求。 */
function lastRequest(
  worker: FakeWorker | undefined,
): EarlyMateWorkerRequest | undefined {
  return worker?.requests[worker.requests.length - 1];
}
/** 最後に送った探索の要求の番号。 */
function lastId(worker: FakeWorker | undefined): number {
  const request = lastRequest(worker);
  if (!request || request.earlyMate === "warmup") {
    throw new Error("探索の要求が無い");
  }
  return request.requestId;
}

describe("earlyMateClient", () => {
  it("warmup で worker を作り、読み込みの要求を送る（2 回目は何もしない）", () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    expect(made).toHaveLength(0);
    client.warmup();
    client.warmup();
    expect(made).toHaveLength(1);
    expect(made[0]?.requests).toEqual([{ earlyMate: "warmup" }]);
  });

  it("findWin は要求を送り、応答の手順で解決する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWin("H8 H9");
    const [worker] = made;
    expect(lastRequest(worker)).toMatchObject({
      earlyMate: "findWin",
      history: "H8 H9",
    });
    worker?.reply({ mode: "earlyMateLine", requestId: lastId(worker), line });
    expect(await promise).toEqual(line);
  });

  it("同じ局面の findWin は 1 回だけ探索し、結果を使い回す", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const first = client.findWin("H8 H9");
    const second = client.findWin("H8 H9");
    const [worker] = made;
    worker?.reply({ mode: "earlyMateLine", requestId: lastId(worker), line });
    expect(await first).toEqual(line);
    expect(await second).toEqual(line);
    expect(await client.findWin("H8 H9")).toEqual(line);
    expect(
      worker?.requests.filter((r) => r.earlyMate === "findWin"),
    ).toHaveLength(1);
  });

  it("findWinFrom は手を添えて要求を送る", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWinFrom("H8 H9", move);
    const [worker] = made;
    expect(lastRequest(worker)).toMatchObject({
      earlyMate: "findWinFrom",
      history: "H8 H9",
      move,
    });
    worker?.reply({
      mode: "earlyMateLine",
      requestId: lastId(worker),
      line: null,
    });
    expect(await promise).toBeNull();
  });

  it("番号の合わない応答は無視する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWin("H8 H9");
    const [worker] = made;
    worker?.reply({ mode: "earlyMateLine", requestId: 999, line: null });
    worker?.reply({ mode: "earlyMateLine", requestId: lastId(worker), line });
    expect(await promise).toEqual(line);
  });

  it("reset: 探索が走っていたら worker を止め、待っている要求を null で終える。結果は残さない", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const pending = client.findWin("H8 H9");
    client.reset();
    expect(made[0]?.terminated).toBe(true);
    expect(await pending).toBeNull();

    // 止めた探索の null は覚えない。次の要求は新しい worker で探索し直す
    const again = client.findWin("H8 H9");
    expect(made).toHaveLength(2);
    made[1]?.reply({ mode: "earlyMateLine", requestId: lastId(made[1]), line });
    expect(await again).toEqual(line);
  });

  it("reset: 終わっている探索の結果は残す（探索し直さない）", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const done = client.findWin("H8 H9");
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    await done;

    // 別の探索が走っている間にやり直す
    const running = client.findWinFrom("H8 H9", move);
    client.reset();
    expect(await running).toBeNull();
    expect(made[0]?.terminated).toBe(true);

    expect(await client.findWin("H8 H9")).toEqual(line);
    expect(made).toHaveLength(1);
  });

  it("reset: 止めた worker から遅れて届いた応答は無視する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const old = client.findWin("H8 H9");
    const oldId = lastId(made[0]);
    client.reset();
    expect(await old).toBeNull();

    const fresh = client.findWin("H8 H10");
    made[0]?.reply({ mode: "earlyMateLine", requestId: oldId, line });
    made[1]?.reply({
      mode: "earlyMateLine",
      requestId: lastId(made[1]),
      line: null,
    });
    expect(await fresh).toBeNull();
  });

  it("見つからなかった結果（null）は覚えない。次の要求で探索し直す", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const first = client.findWin("H8 H9");
    made[0]?.reply({
      mode: "earlyMateLine",
      requestId: lastId(made[0]),
      line: null,
    });
    expect(await first).toBeNull();

    const second = client.findWin("H8 H9");
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    expect(await second).toEqual(line);
  });

  it("形の違う応答（null など）は無視する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWin("H8 H9");
    made[0]?.onmessage?.({ data: null });
    made[0]?.onmessage?.({ data: "x" });
    made[0]?.reply({ mode: "earlyMateWarmup" });
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    expect(await promise).toEqual(line);
  });

  it("reset: 探索が走っていなければ worker は止めない", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWin("H8 H9");
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    await promise;
    client.reset();
    expect(made[0]?.terminated).toBe(false);
  });

  it("worker が異常終了したら、待っている要求を null で終え、次の要求で作り直す", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const pending = client.findWin("H8 H9");
    made[0]?.onerror?.();
    expect(await pending).toBeNull();
    expect(made[0]?.terminated).toBe(true);
    const next = client.findWin("H8 H10");
    expect(made).toHaveLength(2);
    client.dispose();
    expect(await next).toBeNull();
  });

  it("dispose の後の要求は、worker を作り直さずに null で終える", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    client.warmup();
    client.dispose();
    expect(await client.findWin("H8 H9")).toBeNull();
    expect(await client.findWinFrom("H8 H9", move)).toBeNull();
    client.warmup();
    expect(made).toHaveLength(1);
  });

  it("dispose で worker を止める", () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    client.warmup();
    client.dispose();
    expect(made[0]?.terminated).toBe(true);
  });
});
