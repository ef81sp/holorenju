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

  it("reply は局面を送り、CPU の手を返す", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.reply("H8 H9 I8");
    const [worker] = made;
    expect(lastRequest(worker)).toMatchObject({
      earlyMate: "reply",
      history: "H8 H9 I8",
    });
    worker?.reply({ mode: "earlyMateReply", requestId: lastId(worker), move });
    expect(await promise).toEqual(move);
  });

  it("findWin は局面を送り、勝ち手順を返す", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWin("H8 H9 I8 I9");
    const [worker] = made;
    expect(lastRequest(worker)).toMatchObject({
      earlyMate: "findWin",
      history: "H8 H9 I8 I9",
    });
    worker?.reply({ mode: "earlyMateLine", requestId: lastId(worker), line });
    expect(await promise).toEqual(line);
  });

  it("要求と種類の違う応答は null で終える（番号が同じでも、手順を手として使わない）", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.reply("H8 H9 I8");
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    expect(await promise).toBeNull();
  });

  it("reset で worker を止めたら、その場で作り直して読み込ませる（dispose の後は作り直さない）", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const pending = client.reply("H8 H9 I8");
    client.reset();
    expect(await pending).toBeNull();
    expect(made).toHaveLength(2);
    expect(made[1]?.requests).toEqual([{ earlyMate: "warmup" }]);

    const again = client.reply("H8 H9 I8");
    client.dispose();
    client.reset();
    expect(await again).toBeNull();
    expect(made).toHaveLength(2);
  });

  it("番号の合わない応答は無視する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWinFrom("H8 H9", move);
    const [worker] = made;
    worker?.reply({ mode: "earlyMateLine", requestId: 999, line: null });
    worker?.reply({ mode: "earlyMateLine", requestId: lastId(worker), line });
    expect(await promise).toEqual(line);
  });

  it("reset: 探索が走っていたら worker を止め、待っている要求を null で終える", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const pending = client.findWinFrom("H8 H9", move);
    client.reset();
    expect(made[0]?.terminated).toBe(true);
    expect(await pending).toBeNull();

    // 次の要求は新しい worker で探索する
    const again = client.findWinFrom("H8 H9", move);
    expect(made).toHaveLength(2);
    made[1]?.reply({ mode: "earlyMateLine", requestId: lastId(made[1]), line });
    expect(await again).toEqual(line);
  });

  it("reset: 止めた worker から遅れて届いた応答は無視する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const old = client.findWinFrom("H8 H9", move);
    const oldId = lastId(made[0]);
    client.reset();
    expect(await old).toBeNull();

    const fresh = client.findWinFrom("H8 H10", move);
    made[0]?.reply({ mode: "earlyMateLine", requestId: oldId, line });
    made[1]?.reply({
      mode: "earlyMateLine",
      requestId: lastId(made[1]),
      line: null,
    });
    expect(await fresh).toBeNull();
  });

  it("形の違う応答（null など）は無視する", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWinFrom("H8 H9", move);
    made[0]?.onmessage?.({ data: null });
    made[0]?.onmessage?.({ data: "x" });
    made[0]?.reply({ mode: "earlyMateWarmup" });
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    expect(await promise).toEqual(line);
  });

  it("reset: 探索が走っていなければ worker は止めない", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const promise = client.findWinFrom("H8 H9", move);
    made[0]?.reply({ mode: "earlyMateLine", requestId: lastId(made[0]), line });
    await promise;
    client.reset();
    expect(made[0]?.terminated).toBe(false);
  });

  it("worker が異常終了したら、待っている要求を null で終え、次の要求で作り直す", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    const pending = client.findWinFrom("H8 H9", move);
    made[0]?.onerror?.();
    expect(await pending).toBeNull();
    expect(made[0]?.terminated).toBe(true);
    const next = client.findWinFrom("H8 H10", move);
    expect(made).toHaveLength(2);
    client.dispose();
    expect(await next).toBeNull();
  });

  it("dispose の後の要求は、worker を作り直さずに null で終える", async () => {
    const { create, made } = fakeWorkers();
    const client = createEarlyMateClient(create);
    client.warmup();
    client.dispose();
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
