# Phase 4: 静かな手の解説（prospect 内訳）と振り返り連携

## 1. 目標

`betterMove` カテゴリ（詰みの絡まない形勢の差）で「なぜその手が良いのか」を、prospect 評価の空点カテゴリ内訳の差分から語れるようにする。あわせて指導イベントログを対局後振り返りに表示する。

Phase 3 までで機能は成立しているため、本フェーズは独立に価値検証（体感確認）してから着手する。

## 2. 背景

評価値の実体は「全空点のプロスペクトカテゴリ（f4+f3 複合点、三々リスク点等）のスコア総和」（`zig/src/prospect.zig`）。カテゴリは人間の連珠用語に対応するため、**最善手後と実手後の高カテゴリ空点の差分**を取れば、評価関数の内訳そのものを解説として提示できる。後付けの特徴抽出と違い、エンジンの判断と解説が食い違わない。

## 3. タスク詳細

### 3.1 WASM export: prospect 内訳の取得

- Zig 側（`zig/src/main.zig` + `prospect.zig`）に局面問い合わせ API を追加:
  - `getProspectSummary(board, perspective)` - 上位 N 空点の (position, 自色カテゴリ, 相手色カテゴリ, スコア) リストを返す。WASM 境界はフラット配列（N × 固定フィールド数の i32）で受け渡す
  - 既存の `evaluateFull` の計算をそのまま流用し、集計前の空点カテゴリを上位のみ抽出して返す。探索は伴わない（1局面 1 パスで軽量。2盤面 × 1回の呼び出しコストは無視できる）
- **実行場所は常駐 coach worker**。WASM インスタンスは現在 worker 内にしか存在しないため、main スレッドに第2インスタンスを作らない。`review.worker.ts` にリクエスト種別 `prospectSummaryOnly` を追加し、`WasmSearchEngine`（`src/logic/cpu/wasm/searchEngine.ts`）のラッパは worker 内から呼ぶ
- composable 層（`useCoachEvaluator` 拡張）が最善手後・実手後の2局面分を取得し、`coachExplanation` には**取得済みサマリを入力として渡す**（coachExplanation は純関数のまま。logic=純関数 / composable=I/O の境界を Phase 1〜3 と揃える）
- カテゴリ名は既存の正準名テーブル（`getProspectCategoryName`）を使い、TS 側に名前の重複定義を作らない

### 3.2 差分解説の生成

- `coachExplanation.ts` の `betterMove` 分岐を拡張:
  - 最善手を打った後の盤面と実手を打った後の盤面それぞれで `getProspectSummary` を取得
  - 自色の高カテゴリ点の増減を比較し、差の大きい上位 1〜2 点だけを語る（例: 「この手なら四と活三を同時に狙える点が2つできる。あなたの手はどちらも育てていない」）
  - カテゴリ → 連珠用語のマッピングテーブルを `coachDialogues.ts` に追加。**確信を持って言語化できるカテゴリのみ語り、対応の怪しいカテゴリは沈黙する**（無理な言語化をしない。overview §4.4 の用語規約に従う）
  - 有意な差分が抽出できないときは Phase 3 の軽い提示にフォールバック

**2026-07-25 の実プレイで判明した修正（実装済み）:**

- **単独の四・五を攻めの利点として語っていた**（ボス指摘 2026-07-25）。「F8ならE8の五とD8の四を狙えるんだ」のような解説になっていたが、連珠では単独の四は相手が受けて終わりで、四を引いて相手の見逃しを待つのは初心者の手。攻めが続くのは四三・達四・四四か、その布石になる活三だけ。**攻め用と受け用で語彙テーブルを分け**（`prospectCategoryTerm(category, role)`）、攻めからは `WIN` / `SOLO_B4` / `B4_F2` を外した。受け側には残す（相手に四を打たれれば受けを強いられるのは事実）
- **受け（相手の点を消す）を語れるカテゴリが足りなかった**: 語彙が四三/達四/活三だけだったため、相手が五・四を作る点を消す**必須の受け**が「相手の点」として認識されず、副次的な攻めだけを語って手の意味を取り違えさせていた（例: 相手の五を止める E6 を「活三が育つ点」と説明）。`WIN`=五 / `SOLO_B4`・`B4_F2`=四 / `DOUBLE_FOUR_WHITE`=四四 / `DOUBLE_THREE_WHITE`=三三 を語彙に追加した。`DOUBLE_THREE_BLACK_RISK`（黒の三三＝禁手）は「作れる点」と言うと誤解を招くため意図的に載せない
- **攻めと受けの優先順位**: 消せる点のほうが強い（`prospectTermRank` 比較）ときは受けを主文にし、攻めを従にする（`prospectDefenseFirst`）
- **実手そのものの座標は「狙える点」として挙げない**: 打ち直せば空くので最善手後のサマリには載るが、「その手より提示手が良い」と言った直後に実手を挙げると矛盾して聞こえる

### 3.3 振り返り連携

- `coachEvents` の保存は Phase 2 で済んでいる（`cpuRecordStore`、`coached` フラグ含む）。本フェーズは**表示のみ**
- `CpuReviewPlayer` の手順リストに介入マーカーを表示（「ここで指導が入った。打ち直した/そのまま進んだ」。打ち直しで消えた元の手も見せる）
- 戦績・進捗上の指導付き対局の扱い（通常勝利と区別するか）をここで決定する
- 振り返り側の評価と指導時の評価が食い違う場合（timeLimit 差による）はそのまま表示してよいが、しきい値と探索プロファイルの差を README に明記する

## 4. 変更対象ファイル

- 変更: `zig/src/main.zig`, `zig/src/prospect.zig`（export 追加。既存評価パスの変更はしない）
- 変更: `src/logic/cpu/wasm/searchEngine.ts`（ラッパ）、`src/logic/cpu/review.worker.ts`（`prospectSummaryOnly` リクエスト種別）、`src/components/cpu/composables/useCoachEvaluator.ts`（2局面分の取得）
- 変更: `src/logic/cpu/coach/coachExplanation.ts`, `coachDialogues.ts`
- 変更: `src/stores/cpuRecordStore.ts`, `src/components/cpu/CpuReviewPlayer.vue`

## 5. テスト

- Zig 側: `getProspectSummary` の単体テスト（既知局面で上位点とカテゴリが期待通り。`evaluateFull` との整合）
- TS 側: 差分解説の単体テスト（カテゴリ差分 → セリフ骨子、語れないカテゴリで沈黙、フォールバック）
- パリティ注意: 本フェーズは連珠ルール判定に触れないため TS⇄Zig パリティテスト対象外だが、`prospect.zig` に触れる変更なので `renjuParity.test.ts` と既存 Zig テストが緑であることをコミット条件にする

## 6. リスクと保留事項

- カテゴリ → 用語の言語化品質が体感を左右する。まず社内（ボス）確認用に、実対局サンプルに対する差分解説の出力一覧を生成して妥当性を見る
- `betterMove` の解説が「点の羅列」になって学習効果が薄い場合は、Phase 3 の軽い提示のままとし本フェーズの解説拡張は撤回してよい（撤回容易な構造にしておく）
