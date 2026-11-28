# Phase 1: 単発評価パイプラインと介入判定

> **2026-11-28 追記**: 評価器と介入判定（振り返りの fullEval を流用する設計、評価値差による介入）は [08-forced-win-only.md](08-forced-win-only.md) §2・§3 で置き換えた。この文書で現行のまま有効なのは、warmup（§2.2）と、珠型・ブック内の手を評価しない規則（§2.5）。

## 1. 目標

プレイヤーの1着手を渡すと「介入すべきか・なぜか・最善手はどこか」が返る評価パイプラインを、UI なしで完成させる。純関数（介入判定）と composable（worker 呼び出し）に分け、前者を TDD で固める。

## 2. タスク詳細

### 2.1 評価は coach プロファイルの fullEval 1本（2段構えはしない）

当初案の lightEval→fullEval 2段は採用しない。理由（レビュー指摘）：

- 既存 lightEval が検出するのは**着手前局面の自分の強制勝ちのみ**（VCF 限定）。被詰み検出は含まれず、「強制勝ちがあった」だけでは実手がそれを逃したかも確定できない
- 単一 worker 上の直列2段は待ち時間が加算されるだけで、fullEval は冒頭で同等以上の詰み検出を行うため情報が包含されている

代わりに `COACH_PROFILE`（`reviewConstants.ts` に追加）を定義する。ポイントは **timeLimit が制限するのは minimax 部のみ**で、fullEval の実ウォールタイムは詰み検出サブパス（現状 VCT が timeLimit Infinity、フォールバック最大40初手×100k nodes）に支配されるという実態（FAST 5,000ms 指定でも実測最大 ~10 秒）への対処：

- minimax timeLimit は **FAST と同じ 5,000ms を維持**する。しきい値 150/400/2500 は FAST で較正されており、短縮は較正前提を崩す（「浅読みは深い四追いを検証できない」既知の教訓）。短縮したくなったら、振り返りテスト棋譜で詰み検出一致率を確認するゲートを通すこと
- **詰み検出サブパス（VCT・フォールバック反復）に coach 用の時間/ノード上限を導入**する（現状の Infinity を有限化）
- `collectBranches`（詰み手順の分岐収集）は介入判定には不要なのでオフ。手順表示（Phase 3）が必要になった**介入確定後に遅延実行**する
- `verifyCandidates` の予算は 0 または小さい固定値（候補検証は振り返り品質用で介入要否には過剰）
- `clearTT: false` を検討（同一対局の連続局面評価なので TT 持ち越しが効く。決定論性の要求は振り返りより弱い）

それでもテールは残るため、**最終防衛線はフロー側のウォールクロック・デッドライン**（Phase 2 §2.2。超過したら介入なしで続行）。coach は「時々見逃すが対局を待たせない」を正とする。

### 2.2 `useCoachEvaluator`（新規: `src/components/cpu/composables/useCoachEvaluator.ts`）

`useReviewEvaluator` はバッチ解析（全手キュー + worker プール + 進捗）特化のため別 composable とする。worker（`review.worker.ts`）とメッセージ型は共有する。

- `evaluateMove(moveHistory, playerFirst)` - 最終手（直前のプレイヤー着手）を coach プロファイルの fullEval で評価し、**`reviewLogic.ts` の補正を通した結果**（§2.3）を返す Promise
- `cancel()` - 進行中の評価を破棄。**セマンティクスは「terminate + 即再生成 + warmup」**。worker の同期 WASM 探索はメッセージでは中断できず、結果無視だけでは worker が数秒 busy のままで次の評価が詰まるため
- worker は対局開始時に1つ生成して常駐。**生成直後に warmup メッセージ**（WASM・thin wasm・ブックの preload のみ実行する新メッセージ種別を `review.worker.ts` に追加）を送り、初回評価にロードコストが乗らないようにする。cancel 後の再生成時も同様
- リクエストに**世代トークン（着手 ID）**を付け、stale な応答（打ち直し前の局面への評価結果）を捨てる

`ReviewEvalRequest` に coach プロファイル指定（詰み検出上限・collectBranches オフ等）を追加する。review 側のデフォルト挙動は変えない。

### 2.3 判定の入力は `reviewLogic.ts` の補正済み評価（SSoT）

生の `FullEvalResult` から介入判定を再実装しない。`src/logic/reviewLogic.ts` には較正済み判定の SSoT が既にある：

- `classifyMoveQuality`（150/400/2500）
- `buildEvaluatedMove`（missedDoubleMise の扱い、forcedLossType 降格、isBookMove 抑制、負の scoreDiff の 0 丸め）
- `adjustCandidatesForForcedLoss`（**被詰みを許す候補を除外して bestMove を再計算**。これを通さないと「負ける手をここ！と教える」事故が起きる）

coach はこれらを通した `EvaluatedMove` を入力とする。しきい値定数は `reviewLogic.ts` から export して共有し、coach 側に同値の別定数を作らない。

### 2.4 介入判定 `coachDecision.ts`（新規: `src/logic/cpu/coach/coachDecision.ts`）

純関数。補正済み `EvaluatedMove` を受け取り「補正済み評価 → 介入要否・カテゴリへの写像」だけを行う。

- `decideIntervention(evaluatedMove, context)` - `CoachIntervention | null` を返す
- `CoachIntervention` 型（`src/types/coach.ts` 新規）: `category` / `bestMove` / `playedMove` / `scoreDiff` / 解説用根拠データ（`forcedWinTree?` は遅延収集のため参照情報のみ、`doubleMiseTargets?`, `opponentThreat?`）

介入カテゴリと条件：

| category           | 条件                                                                                                          | 優先度 |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | ------ |
| `missedFive`       | **探索前の即時判定**。着手前に自分が五を作れる空点があり、実手がその点でなかった（`coachImmediateWin.ts`）    | 最高   |
| `missedWin`        | 着手前に自分の詰み（四追い/追い詰め/両ミセ）があり、実手の評価（fullEval 全体の結果）でそれを逃したと確定した | 最高   |
| `allowedLoss`      | 実手によって相手に詰みが生じ、**かつ着手前局面では回避可能だった**（補正後 bestMove が被詰みを回避する）      | 最高   |
| `missedDoubleMise` | 補正済み評価で両ミセ見逃し                                                                                    | 高     |
| `betterMove`       | 上記に該当せず quality が mistake 以上（scoreDiff がしきい値 400 以上）                                       | 通常   |

判定順は表の上から。複数該当時は最上位のみ。

**探索上限（2026-07-25 実測で改訂）**: `detectForcedWin` は coach でも振り返りの既定で走っていた（VCF 5,000ms + ミセ四追い 5,000ms + **VCT は `timeLimit: Infinity`**）。設計時は「詰み検出サブパスの上限は VCT リトライ側（`COACH_VCT_RETRY_OPTIONS`）で対処する」としていたが、実際に支配的なのは**初回の VCT 探索**で、リトライ側は 0ms だった。さらに `findVCTByFirstMoveIteration`（初手ごとの検証フォールバック）が初手ごとに `timeLimit: Infinity` で回るため、工程全体では上限の何倍にもなっていた。

対策として `COACH_FORCED_WIN_LIMITS`（VCF 1,500 / ミセ四追い 1,500 / VCT 2,500ms）を新設し、VCT 本体とフォールバックを合わせて 1 つの予算に収めた（`findVCTWithinBudget`）。`scripts/coach-eval-profile.ts` で coach と振り返りを突き合わせた結果:

| 棋譜               | 最悪の 1 手      | 判定の食い違い |
| ------------------ | ---------------- | -------------- |
| みこ★（12手）      | 35.2 秒 → 3.9 秒 | 1 / 12         |
| フブキ★★★★（18手） | 7.6 秒 → 7.3 秒  | 0 / 18         |

食い違った 1 手は 33.8 秒かけて見つかる深い追い詰めで、上限前もデッドライン超過で表示されていなかった（実害なし）。打ち切りは「見つからなかった」に倒れるだけで誤検出は生まない。minimax 側の `timeLimit`（5,000ms）は較正値なので触っていない。

`missedFive` は fullEval を待たない（2026-07-25 の実プレイで追加）。fullEval は詰み検出サブパスのテールが長く、四が盤上にある局面では **10〜18 秒**かかることがある。デッドラインを超えると介入は破棄されるため、「そこに打てば五だった」という一番わかりやすい見逃しが指摘されないまま流れていた。五の点は空点を1つずつ置いて `checkWin` を見るだけで分かる（探索不要・盤1枚の全走査）ので、評価リクエストを投げる前に済ませて即介入する。実測 222ms。

`allowedLoss` の実装上の割り切り：VCT による被詰みは fullEval では `needsVCTCheck` フラグ止まりで、確定には別パス（`vctCheckOnly`、現状 timeLimit Infinity）が要る。**初期リリースは VCF/両ミセVCF 被詰みのみを対象**とし、`needsVCTCheck` が立った場合はデッドライン残時間内でのみ coach 用上限付きの追加パスを走らせる（間に合わなければ介入なし）。

介入しない条件：

- quality が mistake 未満（good/inaccuracy 帯）で詰み絡みなし
- 実手が補正後 bestMove と一致、または同格スコア
- **着手前から被詰みが確定している**（どう打っても負け。介入すると打ち直し無限ループになり「それを消す受け」も存在しない）
- 実手自体が勝ち（勝った手に説教しない）

### 2.5 スキップ判定（評価前・同期）

- `shouldSkipCoaching(moveHistory, moveIndex, openingMoveCount)` - 珠型内・ブック内の手は**評価リクエスト自体を出さない**。ブック判定は `openingBook.ts` の同期関数 `isBookMove` を評価前にメインスレッドで呼ぶ（evalResult には依存しない。前提: 対局開始時の warmup と合わせて `preloadOpeningBook` を await 済みにしておく）。珠型スキップは `reviewQueue.ts` の `isOpeningMove` 規則と共用する（注: reviewQueue はブックを見ていないので、ブックスキップは coach 独自の追加規則）

## 3. 変更対象ファイル

- 新規: `src/logic/cpu/coach/coachDecision.ts`
- 新規: `src/types/coach.ts`
- 新規: `src/components/cpu/composables/useCoachEvaluator.ts`
- 変更: `src/logic/cpu/review/reviewConstants.ts`（COACH プロファイル + 詰み検出上限）
- 変更: `src/logic/reviewLogic.ts`（しきい値 export、必要なら `buildEvaluatedMove` の単発利用向け引数整理）
- 変更: `src/types/review.ts`（プロファイル指定・warmup メッセージ型）
- 変更: `src/logic/cpu/review.worker.ts`（プロファイル受け取り、warmup メッセージ、詰み検出上限の配線）

## 4. 単体テスト

- `src/logic/cpu/coach/coachDecision.test.ts`
  - 詰み逃し確定 → `missedWin`
  - 実手で相手詰み発生・着手前は回避可能 → `allowedLoss`
  - **着手前から被詰み確定 → null**
  - 両ミセ見逃し → `missedDoubleMise`
  - scoreDiff 400 以上・詰みなし → `betterMove`
  - scoreDiff 400 未満 → null
  - 実手 = 補正後 bestMove → null
  - 実手が勝着 → null
  - 複数該当 → 最上位カテゴリのみ
- `shouldSkipCoaching`: 珠型内 → skip、ブック内 → skip（評価前判定であること）
- `useCoachEvaluator` は worker 依存のため、request 構築・世代トークンによる stale 判定を関数抽出してテスト（worker 統合は Phase 2 の実機確認で担保）
- 詰み検出上限の追加が振り返り側の挙動を変えていないこと（review のデフォルトパスの既存テストが緑）
