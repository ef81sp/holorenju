---
name: analyze-bench
description: ベンチマーク結果を分析して戦術的洞察を提供
allowed-tools:
  - Bash(pnpm bench:reanalyze:*)
  - Bash(pnpm analyze:deep:*)
  - Bash(node --eval:*)
  - Bash(ls:*)
  - Write(docs/bench-reports/*.md)
---

# 対局分析スキル

## 概要

`bench-results/` のベンチマーク結果 JSON（`commit-bench-*.json` / weight-bench の出力）を分析し、AI の強さや傾向を戦術的・アルゴリズム的観点から洞察を提供する。

## 前提知識

- 人間が見る座標は、左下が原点。左上が15A, 右下が1Oの形式。
- row/colは0始まりインデックス。これは左上が原点（例: 15A = row0, col0）

## 使用方法

```
/analyze-bench                     # 最新ファイルを分析
/analyze-bench <filename.json>     # 特定ファイルを分析
```

## MoveRecordに記録される情報

各着手（`moveHistory` の要素、`scripts/commit-game-runner.ts` の `MoveRecord`）には以下の情報が記録される:

| フィールド | 型                      | 説明                               |
| ---------- | ----------------------- | ---------------------------------- |
| row, col   | number                  | 着手位置                           |
| time       | number                  | 思考時間（ms）                     |
| isOpening  | boolean                 | 開局定石かどうか                   |
| depth      | number?                 | 到達探索深度（開局時は undefined） |
| score      | number?                 | 選択された手の探索スコア           |
| stats      | Record<string, number>? | wasm 探索統計（nodes, ttHits 等）  |

`stats` のキーは wasm の探索統計そのまま（`nodes`, `ttHits`, `ttCutoffs`, `betaCutoffs`, `nullMoveCutoffs`, `futilityPrunes`, `qSearchNodes`, `probeNodes` など）。

候補手（candidates）・深度別履歴（depthHistory）・禁手追い込みフラグ（forcedForbidden）は旧ベンチ（bench-ai、削除済み）にしか無く、現行の JSON には記録されない。

## ゲームデータ構造

ベンチマークJSONのゲーム構造:

```
games[]: {
  playerA: string,        // "commitA" など
  playerB: string,
  isABlack: boolean,      // playerAが黒番(先手)かどうか
  winner: "A" | "B" | "draw",
  reason: "five" | "forbidden" | "draw" | "move_limit",
  moves: number,          // 総手数
  duration: number,       // 対局時間(ms)
  moveHistory: MoveRecord[],
  jushuName: string,      // 開局ラベル（珠型名または開局 id）
  pairId?: string         // 同一開局の A黒/A白 2 局が共有する id
}
```

トップレベルには `wdl`・`eloDiff`・`sprt`・`paired`（ペア統計）・`performanceStats`（A/B ごとの searchedMoves, avgDepth, maxDepth, avgThinkingTime）・`config` がある。

## レポート出力

分析結果は `docs/bench-reports/` にMarkdownファイルとして保存する。

### ファイル命名規則

```
docs/bench-reports/bench-report-YYYY-MM-DD-N.md
```

- `N` は同日の通し番号（1から開始）
- 例: `bench-report-2026-02-04-1.md`, `bench-report-2026-02-04-2.md`

既存ファイルを確認して次の番号を決定:

```bash
ls docs/bench-reports/bench-report-2026-02-04-*.md 2>/dev/null | wc -l
```

### レポート構成

1. タイトル（日付-通し番号とベンチマークファイル名）
2. 変更概要（commitA/commitB、config の差分）
3. WDL・Elo 差（三項とペア）・SPRT 判定
4. 先手(黒)/後手(白)勝率
5. 勝利理由（five/forbidden/move_limit）
6. A/B 別の探索統計（performanceStats: 探索手数、平均・最大到達深度、平均思考時間）
7. 開局別の勝敗（偏りのある開局）
8. blunder 分布・advantage-squandered（`pnpm analyze:deep`）
9. 問題点・改善提案
10. 結論

### 注意事項

- 分析完了後、必ずレポートをmdファイルに出力すること
- 前回のベンチマークとの比較がある場合は差分を明記
- 改善提案は具体的なパラメータ値を含めること

## 分析手順

### 重要: ツール呼び出しの最小化

`pnpm bench:reanalyze` と `pnpm analyze:deep` で必要な集計はほぼ揃う。
特定ゲームの深掘り分析が必要な場合のみ、Nodeワンショットスクリプトで個別データを取得する。

### 1. 全体統計（`pnpm bench:reanalyze`）

```bash
pnpm bench:reanalyze <file> --openings  # 引数なしで最新の commit-bench-*.json を自動選択
```

三項・ペアの Elo 差と CI、pentanomial の内訳、ペア SPRT、distinct 棋譜数、色別勝率、`--openings` で開局ラベル別の勝敗を出す。`performanceStats` は JSON を `node --eval` で直接読む。

### 2. 深掘り分析（`pnpm analyze:deep`）

blunder分布、advantage-squandered詳細、time-pressure-error詳細、特定ゲームの手順表示を行う。

```bash
pnpm analyze:deep                         # 最新ファイルの全分析
pnpm analyze:deep --blunders              # blunder分布のみ
pnpm analyze:deep --squandered            # advantage-squanderedのみ
pnpm analyze:deep --tpe                   # time-pressure-errorのみ
pnpm analyze:deep --game=35               # 特定ゲームの手順表示
pnpm analyze:deep --file=<file.json>      # 特定ファイル指定
```

出力内容:

- **blunder分布**: 深度別内訳、スコア差範囲、Top 10
- **advantage-squandered**: ピークスコア、VCFフラグ、ピーク後のスコア推移
- **game手順**: 全手のscore/depth

中断フラグ・time-pressure-error・top candidate は旧ベンチの JSON にしか無いフィールドを使うため、現行の JSON では常に 0 件（空欄）になる。

### 3. 特定ゲームの更に詳細な調査（必要な場合のみ）

`pnpm analyze:deep` で気になるゲームが見つかった場合、`node --eval` でJSONを直接読み込んで各手の score・depth・stats を調査する。局面の再探索が要るなら `pnpm profile:review` を使う。

### 4. 戦術的観点からの洞察

| 分析項目          | 観点                                | 参照ドキュメント                       |
| ----------------- | ----------------------------------- | -------------------------------------- |
| 強さの差          | ペア Elo 差と CI、SPRT 判定         | `docs/cpu-ai-algorithm.md`             |
| 探索              | 平均・最大到達深度、思考時間、nodes | `docs/cpu-ai-algorithm.md`             |
| 先手/後手バランス | 黒勝率                              | `docs/renju-tactics-and-evaluation.md` |
| 勝利パターン      | five/forbidden/move_limit の比率    | `docs/renju-tactics-and-evaluation.md` |
| 評価関数の安定性  | blunder 分布、advantage-squandered  | `docs/renju-tactics-and-evaluation.md` |
| 開局の偏り        | 開局ラベル別の勝敗                  | `docs/renju-tactics-and-evaluation.md` |

### 5. 改善提案生成

分析結果に基づいて具体的な改善ポイントを提示:

- **到達深度が浅い・思考時間が長い場合**: 探索予算（maxNodes/depth）や枝刈りを検討
- **禁手負けが多い場合**: 禁手回避・禁手追い込みの評価を確認
- **先手勝率が偏っている場合**: 評価関数のバランス調整を検討
- **advantage-squandered が多い場合**: 評価関数の horizon effect を検討
- **特定の開局で負けが偏る場合**: 開局ごとの局面を `pnpm profile:review` で調べる

## 出力フォーマット例

```
## ベンチマーク分析: commit-bench-2026-12-14T18-15-31-493Z.json

### 基本統計
- A=e4a307b B=e4a307b difficulty=hard 200局
- WDL(A視点): +87 =10 -103、ペア Elo差 -27.9 [-70.7, +14.1]、ペア SPRT continue
- 黒勝率 44.0%

### 探索
- A: 平均深度 5.5 / 最大 8、平均思考 826ms
- B: 平均深度 5.9 / 最大 9、平均思考 1874ms

### 深掘り
- blunder 136件（うち 50000+ が 62件）
- advantage-squandered 22件

### 改善提案
1. ...
```

## 関連ファイル

| ファイル                        | 役割                                |
| ------------------------------- | ----------------------------------- |
| `scripts/bench-reanalyze.ts`    | 全体統計の再集計 CLI                |
| `scripts/analyze-bench-deep.ts` | 深掘り分析CLI（blunder/squandered） |
| `scripts/lib/benchDeepDive.ts`  | 深掘り分析ライブラリ                |
| `scripts/types/commit-bench.ts` | commit-bench 結果 JSON の型         |
| `scripts/commit-game-runner.ts` | MoveRecord / GameResult の定義      |
