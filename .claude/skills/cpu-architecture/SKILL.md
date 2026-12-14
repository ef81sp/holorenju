---
name: cpu-architecture
description: CPUアルゴリズムのアーキテクチャを調査する際のクイックリファレンス
---

# CPUアーキテクチャ リファレンス

CPUアルゴリズムに関する調査・修正・機能追加の際に参照する。

## ファイル構成

探索・評価・禁手/図形判定の本体は Zig/WASM（`zig/src/`）。TS 側は Worker・アダプタ・振り返り
（review）のオーケストレーションと、一部の参照実装・パリティ用実装のみ。

```
src/logic/cpu/
├── cpu.worker.ts           # ブラウザ用 CPU 思考 Worker（WASM 探索を呼ぶ）
├── review.worker.ts        # 振り返り評価用 Worker
├── opening.ts / openingBook.ts / bookGate.ts  # 開局（珠型）・定石ブックと適用条件
├── randomization.ts        # 難易度別のランダム手選択
├── moveGenerator.ts        # 候補手の近傍判定
├── wasm/                   # WASM ローダ・アダプタ（searchEngine, bridge, forbidden/threat/patterns 等）
├── review/                 # 振り返り評価（fullEval, 強制勝ち/負け検出, PV 検証, ワーカープール）
├── search/                 # TS 側の脅威判定（threatPatterns, threatMoves, vctValidation 等）
├── evaluation/             # スコア定数（patternScores.ts が SSoT）と TS 側の脅威検出
├── lineTable/              # ビットマスクのライン表（TS 側の判定で使用）
├── core/                   # 定数・盤面ユーティリティ・ライン解析
└── profiling/counters.ts   # 探索統計カウンター

zig/src/
├── main.zig                # WASM export の集約
├── search.zig              # 反復深化 + 事前チェック（findPreSearchMove / findBestMoveIterative）
├── minimax.zig / quiescence.zig / move_gen.zig / move_order.zig / tt.zig / zobrist.zig
├── vcf.zig / vct.zig / mise_vcf.zig / forced_win_tree.zig  # 追い詰め探索・詰み木
├── evaluate.zig / incremental_eval.zig / position_eval.zig / prospect.zig / scores.zig
├── threats.zig / patterns.zig / jump_patterns.zig / line_lookup.zig / bitboard.zig
├── forbidden.zig           # 禁手判定（三三・四四・長連）の SSoT
└── budget.zig / deadline.zig  # 時間・ノード予算
```

## Worker構成

| Worker             | 管理 composable         | 用途                                      |
| ------------------ | ----------------------- | ----------------------------------------- |
| `cpu.worker.ts`    | `useCpuPlayer.ts`       | CPU思考（1つ、Vite `?worker` インポート） |
| `review.worker.ts` | `useReviewEvaluator.ts` | 振り返り評価プール（2-8個、コア数依存）   |

- `useCpuPlayer.ts`: Worker生成→1リクエスト/1レスポンス→unmount時terminate
- `useReviewEvaluator.ts`: Workerプール + タスクキュー方式

ベンチマークは `pnpm commit:bench`（`scripts/commit-bench.ts`。2 コミットの CPU 実装を
`scripts/cpu-bridge-worker.ts` 経由で対戦させる）。使い方は `scripts/README.md` を参照。

## 探索フロー（Zig）

```
findBestMoveIterative()  [zig/src/search.zig]
  ├─ 事前チェック findPreSearchMove()（即勝ち・必須防御・VCF・Mise-VCF・VCT）
  ├─ 動的時間配分 calculateDynamicTimeLimit()
  ├─ Iterative Deepening ループ（Aspiration Windows）
  │   └─ minimax.zig（TT / NMP / LMR / Futility / 静止探索 quiescence.zig）
  └─ 根の後処理（非生産的四の引き下げ / 自ら追い詰めに入る手の検証）
```

時間・ノード予算の扱いは `budget.zig`、決定的モード（`--fixed-nodes`）は
`docs/plans/bench-fixed-nodes-2026-09-06.md` を参照。

## 評価関数・難易度

- スコア定数: `src/logic/cpu/evaluation/patternScores.ts`（Zig 側は `zig/src/scores.zig` が同値）
- 盤面評価: `zig/src/evaluate.zig` / `incremental_eval.zig`、候補手評価: `position_eval.zig`
- 難易度パラメータ: `src/types/cpu.ts` の `DIFFICULTY_PARAMS`

## 関連ドキュメント

| ファイル                           | 内容                           |
| ---------------------------------- | ------------------------------ |
| `docs/cpu-algorithm.md`            | CPUアルゴリズム初心者向け解説  |
| `docs/cpu-performance-strategy.md` | 性能向上戦略（ポンダリング等） |
| `docs/leaf-eval-gap-analysis.md`   | 末端評価ギャップ分析           |
| `docs/wasm-execution-flow.md`      | WASM 実行フロー                |
