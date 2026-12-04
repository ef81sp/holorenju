/**
 * 序盤即詰み問題の探索用 Web Worker
 *
 * 第 2 段（誤着の局面を詰ませる）の CPU の受けと、ヒントの勝ち手順を探す。中身は
 * `earlyMate/earlyMateWorkerHandler` が持つ。
 *
 * Vite の ?worker サフィックスでインポートして使用:
 * import EarlyMateWorker from './earlyMate.worker?worker'
 */

import type { EarlyMateWorkerRequest } from "@/types/earlyMate";

import type { WasmModuleContext } from "./wasm/types";

import { handleEarlyMateRequest } from "./earlyMate/earlyMateWorkerHandler";
import { preloadForbiddenWasm } from "./wasm/forbiddenAdapter";
import { loadWasmModule } from "./wasm/loader";
import { WasmSearchEngine } from "./wasm/searchEngine";
import { preloadThreatWasm } from "./wasm/threatAdapter";

/**
 * WASM の読み込み（1 回だけ）。読み込みの途中で次の要求が届いても二重に読み込まない
 * よう、結果ではなく Promise を覚える。
 */
let loading: Promise<WasmModuleContext> | null = null;

function loadAll(): Promise<WasmModuleContext> {
  // 手順の検査（反撃の四）と四の受けの点の判定が、禁手と脅威の thin wasm を使う。
  // 探索エンジンと一緒に読み込んでおく（フォールバックは無い）。
  loading ??= Promise.all([
    loadWasmModule(),
    preloadThreatWasm(),
    preloadForbiddenWasm(),
  ]).then(([wasm]) => wasm);
  return loading;
}

async function getEngine(): Promise<WasmSearchEngine> {
  return new WasmSearchEngine(await loadAll());
}

self.onmessage = async (event: MessageEvent<EarlyMateWorkerRequest>) => {
  self.postMessage(await handleEarlyMateRequest(event.data, getEngine));
};
