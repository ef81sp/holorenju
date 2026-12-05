/**
 * 序盤即詰み問題の画面の進行（実物をつなぐ）
 *
 * 進行の中身は `earlyMateFlow`。ここは、探索の worker、フブキの台詞（dialogStore）、
 * 記録（earlyMateProgressStore）、設定をつなぎ、問題データを読み込み、画面を離れる
 * ときの後始末をする。開いたときは、URL の問題、無ければ最後に開いた問題（終えて
 * いればその次）から始める。
 */
import { onMounted, onUnmounted, ref, watch, type Ref } from "vue";

import type { WorkerLike } from "@/logic/cpu/workerLike";
import type {
  EarlyMateProblem,
  EarlyMateWorkerRequest,
} from "@/types/earlyMate";

import EarlyMateWorker from "@/logic/cpu/earlyMate.worker?worker";
import { createEarlyMateClient } from "@/logic/cpu/earlyMate/earlyMateClient";
import { isForbiddenForBlack } from "@/logic/cpu/wasm/forbiddenAdapter";
import {
  type GuideLine,
  loadFailedLine,
  loadingLine,
} from "@/logic/earlyMate/earlyMateDialogues";
import { problemCode } from "@/logic/earlyMate/problemCode";
import { parseText } from "@/logic/textParser";
import { useAppStore } from "@/stores/appStore";
import { useDialogStore } from "@/stores/dialogStore";
import { useEarlyMateProgressStore } from "@/stores/earlyMateProgressStore";
import { usePreferencesStore } from "@/stores/preferencesStore";

import {
  createEarlyMateFlow,
  type EarlyMateFlow,
  type FlowCutin,
} from "./earlyMateFlow";

/** 案内役。指導対局と同じく、フブキが話す。 */
const GUIDE = "fubuki";

/** ブラウザの Worker を、窓口が使う最小の形に合わせる。 */
function createWorker(): WorkerLike<EarlyMateWorkerRequest> {
  const worker = new EarlyMateWorker();
  const adapter: WorkerLike<EarlyMateWorkerRequest> = {
    postMessage: (request) => {
      worker.postMessage(request);
    },
    terminate: () => {
      worker.terminate();
    },
    onmessage: null,
    onerror: null,
  };
  worker.onmessage = (event: MessageEvent): void => {
    adapter.onmessage?.({ data: event.data });
  };
  worker.onerror = (): void => {
    adapter.onerror?.();
  };
  return adapter;
}

/** 問題データを読み込む（序盤ブックと同じく、使うときに読み込む）。失敗したら null。 */
async function loadProblems(): Promise<EarlyMateProblem[] | null> {
  try {
    const data = await import("@/assets/early-mate-problems.json");
    // JSON の型は文字列の詳細（"三" など）を落とすので、unknown を挟んで型を付ける。
    // 中身が型どおりであることは scripts/early-mate/selectProblems.test.ts が確かめている
    return data.default as unknown as EarlyMateProblem[];
  } catch (error) {
    console.error("序盤即詰み問題のデータを読み込めませんでした", error);
    return null;
  }
}

export interface UseEarlyMateFlowReturn {
  flow: EarlyMateFlow;
  /** 問題データを読み込んでいる */
  loading: Ref<boolean>;
  /** 問題データを読み込めなかった */
  loadFailed: Ref<boolean>;
}

/**
 * @param showCutin カットイン（あっぱれ・ざんねん）を出す。部品は画面側にある
 */
export function useEarlyMateFlow(
  showCutin: (type: FlowCutin) => void,
): UseEarlyMateFlowReturn {
  const appStore = useAppStore();
  const dialogStore = useDialogStore();
  const progressStore = useEarlyMateProgressStore();
  const preferencesStore = usePreferencesStore();
  const client = createEarlyMateClient(createWorker);
  const loading = ref(true);
  const loadFailed = ref(false);
  let unmounted = false;
  let nextDialogId = 0;

  function say(line: GuideLine): void {
    dialogStore.showMessage({
      id: `early-mate-${nextDialogId++}`,
      character: GUIDE,
      text: parseText(line.text),
      emotion: line.emotion,
    });
  }

  const flow = createEarlyMateFlow({
    engine: client,
    say,
    cutin: showCutin,
    record: progressStore.add,
    opened: progressStore.markOpened,
    finished: progressStore.markFinished,
    recordOf: progressStore.recordOf,
    isForbidden: (board, position) =>
      isForbiddenForBlack(board, position.row, position.col),
    autoMate: () => preferencesStore.earlyMateAutoMate,
  });

  // フブキと台詞の欄は常に出しておく。問題を読み込む間も、ひとこと出す
  say(loadingLine());

  onMounted(async () => {
    // 第 1 段は探索を使わない。その間に WASM の読み込みを済ませておく
    client.warmup();
    const list = await loadProblems();
    // 読み込みの間に画面を離れていたら、何も始めない
    if (unmounted) {
      return;
    }
    if (!list) {
      loading.value = false;
      loadFailed.value = true;
      say(loadFailedLine());
      return;
    }
    flow.setProblems(list);
    loading.value = false;
    // URL の問題の符号（パーマリンク）があればその問題、無ければ最後に開いた問題
    // （終えていればその次。初めてなら 1 問目）から
    const code = appStore.earlyMateProblemCode;
    const linked =
      code === null
        ? undefined
        : list.find((p) => problemCode(p.moves) === code);
    const first = progressStore.resumeFrom(list, linked);
    if (first) {
      flow.start(first);
    } else {
      flow.next();
    }
  });

  // 出している問題の符号を URL に載せる
  watch(
    () => flow.problem.value?.moves,
    (moves) => {
      if (moves !== undefined) {
        appStore.setEarlyMateProblem(problemCode(moves));
      }
    },
  );

  onUnmounted(() => {
    unmounted = true;
    // 先に進行を止める（待ちから戻った処理が、台詞や探索を出さないように）
    flow.dispose();
    client.dispose();
    dialogStore.reset();
  });

  return { flow, loading, loadFailed };
}
