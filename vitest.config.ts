import vue from "@vitejs/plugin-vue";
import { playwright } from "@vitest/browser-playwright";
import { URL, fileURLToPath } from "node:url";
import svgLoader from "vite-svg-loader";
import { defineConfig } from "vitest/config";

// Vitest 5 以降、インラインの project はこのファイルの設定（plugins・resolve）を継承する。
export default defineConfig({
  plugins: [vue(), svgLoader()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    globals: true,
    projects: [
      {
        test: {
          name: "unit",
          globals: true,
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/*.browser.test.ts", "src/**/*.perf.test.ts"],
          environment: "node",
          includeSource: ["src/**/*.ts"],
          // #43 PR-6: adapter pure-wasm 化に伴い、全ユニットテストで wasm を preload。
          setupFiles: ["src/test-setup/wasm-preload.ts"],
        },
      },
      {
        test: {
          name: "perf",
          globals: true,
          include: ["src/**/*.perf.test.ts"],
          environment: "node",
          // unit と同じく wasm を事前ロードする。振り返り経路（detectForcedWin →
          // validateVCTSequence → hasVCF）は forbidden wasm を要求する（#118）。
          setupFiles: ["src/test-setup/wasm-preload.ts"],
          fileParallelism: false,
          testTimeout: 120000,
          pool: "forks",
          // 旧 poolOptions.forks.singleFork 相当: 1 プロセスを全ファイルで使い回す
          maxWorkers: 1,
          isolate: false,
        },
      },
      {
        test: {
          name: "scripts",
          globals: true,
          include: ["scripts/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "browser",
          globals: true,
          include: ["src/**/*.browser.test.ts"],
          browser: {
            enabled: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
