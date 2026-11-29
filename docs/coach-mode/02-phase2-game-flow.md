# Phase 2: 対局フロー統合

> **2026-11-28 追記**: 対局フロー（評価と CPU 思考の並列、状態機械、打ち直し、指導イベント）は現行のまま有効。評価の中身と締切の扱いは [08-forced-win-only.md](08-forced-win-only.md) §3・§6.3 を参照。称賛と、敗勢の告知・巻き戻しは廃止した。

## 1. 目標

指導対局トグルを追加し、プレイヤー着手 → 並列評価 → 介入（最善手マーク + 「打ち直す / このまま進む」）→ 打ち直し or 続行、の一連の流れを `CpuGamePlayer.vue` 上で動かす。解説文はこのフェーズでは仮文言（「ここに打つ手があったよ」+ カテゴリ名程度）でよい。

## 2. タスク詳細

### 2.1 セットアップと状態

- `CpuSetupPage.vue` - 「指導対局」トグルを追加（難易度・手番選択と並ぶ位置）
- `cpuGameStore` - `coachEnabled` フラグを追加。`startGame` の引数に含める
- `preferencesStore` - トグルの前回値を記憶（既存の設定永続化パターンに従う）

### 2.2 対局フロー制御 `useCoachGameFlow`（新規 composable）

`CpuGamePlayer.vue` の着手ハンドラに coach 分岐を挿す。**先行タスク**: 同 SFC は既に約 740 行で 400 行制約を大幅超過しているため、coach 分岐を足す前に現行の着手ハンドラ・対局進行部を composable へ抽出するリファクタを行う（coach 追加分は SFC 側で正味ゼロ行増を目標）。coach のフロー制御自体も `useCoachGameFlow` に切り出す。

状態機械（coach 有効時のプレイヤー着手後）：

```
idle → evaluating → (介入なし) → idle          … CPU応手をそのまま表示
                  → (介入あり) → intervening → (進む)     → idle  … 保留応手を解放
                                             → (打ち直す) → idle  … 応手破棄 + undo(1)
```

- プレイヤー着手時: 石を置いた直後に `useCoachEvaluator.evaluateMove()` と `useCpuPlayer.requestMove()` を**並列に**開始
- CPU 応手の保留: `requestMove` の解決結果を即 `addMove` せず保持する。介入なしなら着手、介入ありなら介入 UI が閉じるまで保持
- 「このまま進む」: 保持していた応手を `addMove` して通常フローに復帰
- 「打ち直す」: 保持応手を破棄し `cpuGameStore.undoMoves(1)`（プレイヤーの1手のみ。CPU 応手は未着手なので 1 で正しい。既存の undo ボタンの 2 とは異なる点に注意）。盤を再度入力可能にする
- **打ち直し待ちのガイド（2026-07-25 の実プレイで追加）**: undo すると解説の吹き出しも介入マークも消えるため、提示手を覚えていないと打ち直せない。undo 後に提示手の `circle`（ラベル「ここ！」）と座標を再掲するセリフ（`buildRedoGuideMessage`）を残し、次の着手時に消す
- **in-flight 応答の世代管理**: 「打ち直す」を選んだ時点で `requestMove` が未解決のことは普通にある（評価が先に終わって介入 UI が出るため）。着手ごとに世代トークンを振り、undo 後に遅延して届いた応手・評価結果は世代不一致で無視する（`useCpuPlayer` の `pendingResolve` 上書き構造のままでは undo 前の盤面への応手が新しい着手の応答に化けるレースがある）
- 評価と CPU 思考のどちらが先に終わってもよいよう `Promise.all` ではなく個別に await し、状態機械で合流させる。介入判定は評価完了で即分岐し、CPU 応手の到着を待たない
- **デッドライン**: 評価が所定のウォールクロック（CPU 応手の準備完了から `DEFAULT_DEADLINE_MS`）までに終わらなければ介入なしで続行する。評価エラー時も同様（指導が対局を壊さないこと最優先）
  - 実測値（2026-07-25 の実プレイ計測）: fullEval は序盤 ~3.1 秒、石数が増えると ~5.2 秒。詰みが絡む局面は 30ms〜1.5 秒で即決着する
  - 初期値 500ms → 3,000ms → **8,000ms**。3,000ms では隅打ちのような露骨な悪手すらデッドライン負けで取りこぼし、指導対局として機能しなかった。評価は CPU 思考と並列に走るため、実際の追加待ちは評価時間との差分のみ
- `fastCpuMove`（即着手設定）併用時は演出待機がなく評価時間が露出するため、coach 有効時は評価待ちの旨を軽く表示する（既存の思考中表示を流用）

### 2.3 介入 UI

新規コンポーネントは原則作らず既存資産で構成する：

- 盤面マーク: `boardStore.addMarks()` で bestMove に `circle` + ラベル「ここ！」、実手に `cross`。介入終了時に `clearMarks()`
- キャラ発話: 現状の `useCpuDialogue.showDialogue(situation)` は定型状況キー専用で、任意メッセージ・choices・セリフ列を渡せない。**coach 用の発話口を `useCpuDialogue` に追加する**（セリフ列 + choices + 感情 ID を受けて `dialogStore.showMessage` に流す）。選択肢は `dialogStore` の `choices`（`selectChoice`）で「打ち直す」「このまま進む」の2択
- 発話の切り替え: 評価待ち中に出ている思考中セリフから介入セリフへの遷移、「進む」選択後に保留応手を出す際の演出（即置きか短い間を挟むか）をここで確定する
- 発話キャラ: 対局相手キャラがそのまま指導役を兼ねる（相手キャラ vs 第三者コーチの分裂を避ける。口調は Phase 3 のセリフ設計で対局相手らしく調整）
- 介入中は盤面入力を無効化（`isBoardDisabled` の条件に intervening を追加）

### 2.4 既存機能との干渉整理

- **undo ボタン（2手戻し）**: 介入中は不可。idle 中は従来通り
- **投了・中断・リマッチ**: 評価中/介入中でも可能にする。`useCoachEvaluator.cancel()` と保留応手の破棄を確実に行う
- **勝敗確定**: プレイヤーの着手で勝敗が付いた場合は評価をキャンセルし通常の終局フローへ
- **禁手**: 既存の着手前禁手チェックに変更なし（禁手は置けないので coach の対象外）
- **打ち直し後の再着手**: 通常の着手として再び評価対象になる（無制限。overview §2）。ただし直前に提示した bestMove と同じ手を打った場合は評価をスキップして即続行（結果が自明のため）

### 2.5 指導イベントログ

- `cpuGameStore` に `coachEvents` 配列を追加。1介入 = 1イベント（moveIndex、category、bestMove、実手（打ち直しで消える前の手を含む）、プレイヤーの選択（打ち直した/進んだ））
- **対局記録（`cpuRecordStore`）への保存もこのフェーズで行う**（表示は Phase 4）。打ち直すと `moveHistory` から元の手が消えるため、ここで保存しないと「何を間違えたか」が対局後に一切残らず、Phase 4 の価値検証材料も失われる
- 対局記録に `coached` フラグを付け、指導付き対局であることを戦績・進捗上区別できるようにする（表示上の扱いは Phase 4 で決定。データだけ先に持つ）

## 3. 変更対象ファイル

- 新規: `src/components/cpu/composables/useCoachGameFlow.ts`
- 変更: `src/components/cpu/CpuGamePlayer.vue`（先行リファクタでのハンドラ抽出 + coach 分岐、介入中の入力無効化）
- 変更: `src/components/cpu/composables/useCpuPlayer.ts`（世代トークンによる stale 応答の破棄）
- 変更: `src/components/cpu/composables/useCpuDialogue.ts`（coach 用発話口の追加）
- 変更: `src/components/cpu/CpuSetupPage.vue`（トグル）
- 変更: `src/stores/cpuGameStore.ts`（`coachEnabled`、`coachEvents`）
- 変更: `src/stores/cpuRecordStore.ts`（`coachEvents`・`coached` フラグの保存）
- 変更: `src/stores/preferencesStore.ts`（トグル記憶）

## 4. テスト

- `useCoachGameFlow` の状態機械を純関数部分（遷移判定）とし、単体テスト:
  - 介入なし → CPU 応手が解放される
  - 介入あり → 応手保留 → 「進む」で解放
  - 介入あり → 「打ち直す」で応手破棄 + undo 1手
  - **未解決のまま打ち直し → 遅延して届いた応手・評価結果が世代不一致で無視される**
  - 評価エラー/デッドライン超過 → 介入なしとして続行
  - 介入中の勝敗確定・中断 → キャンセルと後始末
  - 提示手と同じ手の打ち直し → 評価スキップ
- E2E（Playwright、headless）: トグル ON で対局開始 → わざと悪い手を打つ再現局面で介入 UI が出る → 打ち直しで盤面が戻る、の1シナリオ
- 実機確認: 初心者想定のわざと弱い打ち回しで1局あたりの介入回数と、介入なし手の追加待ち時間（easy/normal 帯）を計測。鬱陶しさ・待ちが目立てばしきい値・プロファイル・デッドラインを調整（coach 評価と cpu.worker の並走による探索品質低下もここで観察する）
