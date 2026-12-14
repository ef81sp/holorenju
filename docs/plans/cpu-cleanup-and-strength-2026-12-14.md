# ゴミコードの片付けと CPU 強化（2026-12-14）

ブランチ `claude/determined-bohr-fqu9vm`。development（7d85d29）からの作業記録。

## 結論

| 区分     | 内容                                                                               | 結果                                       |
| -------- | ---------------------------------------------------------------------------------- | ------------------------------------------ |
| 片付け   | 起動できないスクリプト・未使用モジュール・未使用 export・未使用 WASM export を削除 | 約 9,000 行削除。全テスト緑                |
| 速度     | 結果不変の最適化 4 件                                                              | 150 局面で diffs=0、実時間 0.893 倍        |
| 機能     | 黒の三の夏止め列挙漏れ（J2）を修正                                                 | 偽の詰み 1 件が消える。TS⇄Zig パリティ追加 |
| 機能     | 静止探索で放置された相手の四も強制受け（既知の限界 b）                             | Rapfi で負け手の K5 を選ばなくなる         |
| 強さ     | hard を深さ 8・2.5M ノードへ                                                       | 時間モード 200 局で +57.9 Elo [+23, +94]   |
| 開発環境 | Zig 単体テストを ReleaseSafe 化                                                    | 負荷下で 1 時間超 → 数分                   |

## 片付け

- 削除済みモジュール（`benchmark/headless.ts`、`search/{vcf,vct,miseVcf}.ts`）を import して起動時に落ちていたスクリプトを削除した: `bench`（bench-ai）、`ab:bench`、`tune:params`、`analyze:weakness`、`analyze:position`、`debug:vcf` ほか。これらを前提とするスキル（run-bench、analyze-weakness、analyze-position）も削除し、cpu-architecture スキルを現状の Zig/WASM 構成に書き直した。
- 本番（main / editor-main / worker）から到達しない src を knip の production モードで洗い出して削除した: ScenarioMenu.vue、ProgressSummary.vue、BoardSection.vue、未使用バレル、zobrist.ts、テスト専用の lineScan / lineFourMoves / lineThreats ほか。
- 未使用 export を削除または非公開化した（isResilientToCounterFours 一式、evaluateMultiThreat、systemClock / defaultRandom など）。
- TS から呼ばれない WASM export（boardGet、evaluateDirectionScores、classifyPointWasm、getDeterministicMode）と profiler.zig を削除した。
- 残したもの: vctHelpers.ts と threatAnalysis.ts（reviewSnapshot.test.ts が特徴量に使う）、テスト補助、rapfi 依存スクリプト（gitignore 下のローカル資産に依存）。

## 速度（結果不変）

compare:modes の 150 局面（決定的 1.2M ノード）で着手・評価値・深さ・ノード数が一致することを確かめた。命令数は callgrind で測った。

| コミット                                    | 内容                                                                        | 命令数 |
| ------------------------------------------- | --------------------------------------------------------------------------- | ------ |
| Futility の静的評価を候補手ソートから再利用 | `SortMovesResult.static_evals`。安全検査つきビルドで再計算値と一致を assert | −3.4%  |
| 四四判定を 11 マス 1 回読み＋ビット演算に   | 旧実装をテストに残し乱数 2000 局面で一致                                    | −4.4%  |
| 禁手判定の作業領域の 0 埋めを遅延           | 安全検査つきビルドで従来経路と一致を assert                                 | −2.3%  |
| EvalOptions を参照渡し                      | memcpy 削減                                                                 | −0.9%  |

見送り: 五点判定の SWAR 化（−0.36% で効果なし）、ライン単位の石数を差分保持（placeStone が多く +4.1% で逆効果）。

## J2: 黒の三の夏止め

黒の連続三を片側に伸ばした四の五点の先が黒石なら、その四は長連にしかならず達四ではない。この側を「開いている」と数えていたため、反対側の一路先（夏止め）を受けに列挙せず、VCT が偽の詰みを返していた。TS・Zig の `getOpenThreeDefensePositions` を揃えて直し、1 ライン全列挙の TS⇄Zig パリティテストを追加した。#115 のテスト局面は両側とも長連のウソの三だったので期待値を直した。探索の golden は不変。

固定ノード 300 局（opening-suite-v2）で J2 の前後を比べると −4.6 Elo [−29.6, +20.3]（B 視点）。150 ペア中 148 ペアが同一結果で、発火がまれな正しさの修正として採用する。

さらに深さ 9・5M ノードを同じ条件（時間モード 200 局）で現行（深さ 8・2.5M）と比べると +27.9 Elo [−14.1, +70.7]（有意でない）、平均思考時間 826ms → 1,874ms。伸びが鈍り待ち時間が倍以上になるので見送った。

## 静止探索の強制受け（既知の限界 b）

`forcedBlockOrLoss` は直前手が作った四しか見ず、一段手前で放置された止め四があっても stand-pat を許していた。`forcedReply` で相手の五点がちょうど 1 つならそこへの受けを強制する（受け点が禁手なら負け）。ゴールデン A のうち、Rapfi で負け手と分かっていた K5（score 7761）を選んでいた局面が I12（365）に変わった。固定ノード 300 局で −2.3 Elo [−27.2, +22.6]（B 視点、149 ペアが同一結果）。中立で、正しさの修正として採用する。

## hard の予算の再較正

9 月以降の高速化（累計 3〜7 倍）で、時間モードの hard は持ち時間 10s に対して平均 0.4s しか使っていなかった。固定ノードで 2.5M が 1.2M より +53 強い（bench-fixed-nodes §7.12）ことは分かっていたので、時間モードで確かめた。

```
pnpm commit:bench --commitA=HEAD --commitB=HEAD --max-nodes-b=2500000 --max-depth-b=8 \
  --openings=scripts/data/opening-suite-v2.json --max-games=200 --jobs=3
```

- B（深さ 8・2.5M）視点で +57.9 Elo、ペア 95%CI [+23, +94]。pentanomial ll 19 / ld 9 / dd 65 / wd 0 / ww 7。
- 平均深度 4.87 → 5.28、平均思考時間 382ms → 725ms（jobs=3、本機）。
- 遅い端末でも 10s の上限で打ち切られるので、待ち時間の増加は約 2 倍で頭打ちになる。

## 静止探索の強制受けノードの TT キー分離（不採用）

既知の限界 (a)（強制受けと非強制のノードが同じ TT エントリに混ざる）を、強制受けのときだけキーに定数を XOR して分けた。固定ノード 300 局で −2.3 Elo [−27.2, +22.6]（B 視点、147 ペアが同一結果）。中立で、ゴールデンの更新も要るので見送った。

## 置換表を手をまたいで残す（不採用）

`TTContinuity`（前回の探索の続きの局面なら TT をクリアしない）を作り、commit-bench に `--keep-tt-a/b` を足して測った。固定ノード 300 局で −3.5 Elo [−38.6, +31.6]（keep 側視点）、平均深度 +0.05、思考時間 −2.5%。効果が見えないので対局 CPU には適用しない。判定とフラグはベンチ用に残す。

## 開発環境

- `zig build test` を ReleaseSafe 既定にした（`-Dtest-optimize=Debug` で従来どおり）。Debug 限定だった整合 assert は `std.debug.runtime_safety` で有効のまま。
- coachEval.wasm.test.ts のノリ手テストが評価を 2 回走らせ、負荷で 2 回目が時間切れになって落ちていた。同じ評価結果から判定するよう直した。

## 今後の候補（未着手）

- 禁手判定の局面単位キャッシュ（禁手判定は全体の約 16%）。
- ミセ手を挟む追い詰め（H6）を読めない。df-pn で VCT を作り直す案。
- コーチ評価の探索が壁時計の持ち時間で切れるため、テストが負荷に弱い。ノード予算の併用で決定的にできる。
- scripts/ は型チェックの対象外で、gameAnalyzer.ts などに型エラーが残っている。
