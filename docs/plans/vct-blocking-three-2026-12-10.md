# 相手の活三を止める三を追い詰めの手に含める（2026-12-10）

## 発端

棋譜 `H8 I9 H7 G8 G9 F10 E7 F8 F7 G7 E9 F9 E8 E6 D9 G6 D8 F6` の黒番（19手目）。

- 実戦の H6 は、白の活三（E6 F6 G6）を止めつつ黒の三（H6 H7 H8）を作る手。Rapfi は黒の詰み（21手）と判定する。
- 振り返りは H6 を悪手、D6 を最善とした。D6 は D7 C8 E10 C9 と進んだ後、白 D11 で白勝ちになる（Rapfi: 白の 49 手）。
- 当エンジンの追い詰め探索は、深さ 24 でも 0〜13ms で「なし」を返す。

## 原因

`zig/src/vct.zig` は、相手が活三・ミセ手（四三点）・四追いを持つなら三で追わない。この判定を**着手前の局面**で行う。

| 箇所                                                                                 | 修正前                                                    |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `findVCTSequenceInner` の入口（`opponentBlocksThreePursuitAtRoot`）                  | 真なら四追いのみ（`tryVCFOnly`）                          |
| `findVCTSequenceFromFirstMove` / `isVCTFirstMove` の入口                             | 真なら即「なし」                                          |
| `hasVCT` / `findVCTSequenceRecursive` の三の区間の直前                               | 真なら残りの三をすべて打ち切る                            |
| `checkSequenceBreaksByCF`（Zig）/ `validateVCTSequence`（TS `vctValidation.ts:134`） | 相手に脅威があれば、次の攻め手は四/五でなければ崩壊とする |

着手前に真でも、三がその脅威を止めていれば、着手後は偽になりうる。その三を候補から外しているのが誤り。

単調性に注意する。攻め側が白の場合は、白石が黒の三三点を崩して合法の四三点に変えることがあり、相手の脅威が増えうる。攻め側が黒でも、黒石が増えると黒の禁手点が生じ、白の四追い（止め点が禁手）が成立しうる。着手前に偽なら再判定しない現状の挙動はこの穴を含むが、従来からあるので本件では変えない。

## 方針（実装済み）

止める三は**根に限る**。範囲は「相手の脅威が活三・ミセ手（安い述語）で、四追いではない」場合。

### 判定の一元化

- `classifyOpponentThreat(cells, opp, strength, limiter) OpponentThreat`: 着手前の判定を3値（`none` / `three_or_mise` / `vcf`）にする。活三・ミセ手があれば VCF は見ない。強さは `ThreatCheck`（`cheap` / `shallow(node_depth)` / `root` / `capped(nodes)`）。既存の `opponentBlocksThreePursuit*` はこの関数の薄い呼び出し。
- `threeMoveClearsThreat(cells, color, move, strength, limiter) bool`: 三を仮置きし、相手の活三・ミセ手・（強さに応じた）VCF がすべて消えるか。VCF が予算切れで判定できなければ「消えない」。着手後の VCF は省かない（上の単調性の理由）。

### 各箇所

1. 根（`findVCTSequenceInner`）
   - `vcf` なら従来どおり `tryVCFOnly`。
   - `three_or_mise` なら、VCF 優先探索の後、根の三のうち `threeMoveClearsThreat(.root)` を通るものを `RootCache` に集める（旧 `RootCFCache` を拡張）。空なら「なし」（従来の `tryVCFOnly` と同じ結果）。空でなければ反復深化に入り、深さ 0 ではこの三だけを展開する（四は展開しない。四追いは VCF 優先探索で先に見ている）。深さ 0 の三は従来どおり反撃の四の判定（`rootThreeBrokenByCounterFour`）と採用時の耐性検証も通す。
   - 止める三からの反復深化は別枠のノード予算 `BLOCKING_THREE_ROOT_MAX_NODES`（5 万）で回す（下の「予算」）。親にノード上限があり残りが 5 万以下なら親の残りを継承する（`TimeLimiter.child` はノードの min を取らないため。プローブの 3000 などを超えない）。別枠の上限で止まったときは親の打ち切り（`tripped`）にしないが、時間・デッドラインで止まったときは伝える。候補集め（`restrictToBlockingThrees`）は親の予算で回す。
2. 初手検証（`findVCTSequenceFromFirstMove` / `isVCTFirstMove`）
   - `firstMoveGate` にまとめた。`three_or_mise` で初手が三の場合に限り、`threeMoveClearsThreat(.root)` と `!rootThreeBrokenByCounterFour(.lenient)` の両方を満たせば先に進む。`vcf`・初手が四・五は従来どおり「なし」。
   - この2関数はほかに反撃の四の検証を持たないため、止める三では必須とした。`findVCTSequenceFromFirstMove` は得た手順を `isResilientToCounterFours` にも通す。
   - `isVCTFirstMove` は止める三を `findVCTSequenceFromFirstMove` の判定に委ねる。継続の `hasVCT` は手順を持たず手順込みの検証ができないうえ、振り返り（`evaluatePlayedMove.ts`）は FromFirstMove が失敗すると `isVCTFirstMove` に戻るため、判定を揃えないと FromFirstMove が棄却した手を詰みと返す。
   - 初手検証の継続（受けの後の `findVCTSequenceWithLimiter`）は根の探索なので、手順の途中に止める三が現れうる。継続の根でも候補採用時の耐性検証が働く。
   - 反撃の四の厳格度は `.lenient` 固定（初手検証を呼ぶのは攻め側の詰み判定だけ）。根の探索は呼び出し元の `ResilienceMode` に従う。strict（被詰み判定）では、テストの I8 も反撃の四の判定（止めた石が四にならなければ崩壊）で棄却される。修正前と同じく見逃し側。
3. 手順の途中（`hasVCT` / `findVCTSequenceRecursive` の深さ 1 以上）は**従来どおり**（相手に脅威があれば三を打ち切る）。
4. 手順検証（Zig `checkSequenceBreaksByCF`、TS `validateVCTSequence`）
   - 次の攻め手が四/五でなくても、それを置いた後に相手の活三・ミセ手・四追いがすべて消えるなら崩壊としない。初手検証の継続（受けの後の `findVCTSequenceWithLimiter`）は根として止める三を使うので、手順の途中に止める三が現れる。
   - Zig は四追いをノード上限 3000 で見る（呼び出し元の予算を継承して計上し、予算切れは崩壊扱い）。TS はもとから四追いを上限なしで見る。活三・ミセ手の部分は同じで、両方に同じ局面のテストを置いた。

### 止める三を根に限る理由

止められた相手の三は止め三として残り、反撃の四の材料になる。手順の途中でも止める三を許したところ、ベンチ対局の局面（`H8 I9 J7 G9 H5 H9 J9 I6 J8 J10` の回転形）で、途中の止める三（白のミセ手を止める黒 H9）を含む手順が返るようになった。Rapfi では詰んでいるが、その手順は反撃の四に耐えず、検査（`verifyLine`）で落ちて問題集の詰み手順が出なくなった。反撃の四を厳密に検証できるのは根（候補の採用時の耐性検証）と初手検証だけなので、止める三はそこに限る。

### 予算

詰みの無い局面では、止める三からの探索が予算を使い切るまで読む。従来は四追いだけで即答していた局面が時間切れになり、指導対局の受けの検査で、安全な受け（ノリ手の局面の J7。Rapfi で白勝ち）を時間内に確かめられなくなった。

ベンチ対局 100 局の「相手に活三かミセ手がある局面」985 個（時間上限 1 秒、深さ 5）:

|                | 修正前 | 予算なし | 予算 5 万 |
| -------------- | ------ | -------- | --------- |
| 見つかった詰み | 146    | 159      | 154       |
| 平均時間       | 8.0ms  | 21.3ms   | 10.8ms    |
| p99            | 245ms  | 991ms    | 371ms     |
| 時間切れ       | 4      | 10       | 5         |

止める三から見つかる詰み 191 個（3 ファイル分）のうち、探索全体のノード上限 5 万で見つかるのは 136 個（71%）。参考に、相手に脅威の無い局面（1842 個）の追い詰め探索は平均 149ms・時間切れ 10%。

## 第2段（未着手）: H6 が詰みと判定されない

本修正で H6 は止める三として候補に入るが、H6 以降の継続が見つからない。

| H6 の後の白 | Rapfi            | 当エンジン                                                   |
| ----------- | ---------------- | ------------------------------------------------------------ |
| H5          | 黒の詰み（25手） | 深さ 12 なら発見。通常の深さ 5（振り返り 6）では見つからない |
| H9          | 黒の詰み（21手） | 深さ 12・2000 万ノードでも見つからない                       |

Rapfi の手順（H6 H9 の後）は黒の四・三と白の反撃の四への止めだけでできている（`H6 H9 E10 E11 C8 G5 G4 B7 D6 F11 F12 D5 C10 …`）。白 G5 は C8 の三を受けずに挟む四。反撃の四が絡む継続の扱いか深さが原因とみる。H6 局面のテストは第2段の完了条件にする。

## 範囲外（別件）

- `evaluateCounterThreat` の `.three`（受けの手が活三を作る）→ 四追いのみ。
- 相手に四追いがある局面での止める三、根の四から入る追い詰め、手順の途中の止める三。
- 単調性の穴（着手前に偽 → 着手後に真）。
- `mise_vcf.zig:262, 445` の着手前の `hasOpenThree`。
- ミセ手の連続を詰みとして読む探索。

## テスト

Zig（`vct.zig` 末尾）:

- 止める三の詰み（ベンチ対局から採取、白 I8。Rapfi: 白の 11 手）: 3値判定・`threeMoveClearsThreat`・`findVCTSequence`・`isVCTFirstMove`・`findVCTSequenceFromFirstMove`。
- D6: 初手検証の2関数とも偽（Rapfi で詰まない）。
- H6 の後: 白の `findVCTSequence`（strict / lenient）がともに「なし」。
- 止めても反撃の四で三が消える局面（手作り）: `firstMoveGate` が `reject`（反撃の四の判定を外すと赤になることを確認済み）。
- `checkSequenceBreaksByCF`: 受けでできた相手の活三を止める三（TS と同じ局面）。

TS（`vctValidation.wasm.test.ts`）: `validateVCTSequence` が上と同じ局面で止める三を受理し、止めない三は崩壊とする。

## 検証

- Rapfi による偽の詰みの確認: ベンチ対局の局面で、修正後に初めて見つかる詰み（初手が三）を Rapfi で確認する。
- ベンチ: commit-bench で dev と比べる。
