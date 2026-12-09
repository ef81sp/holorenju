# 相手の活三を止める三を追い詰めの手に含める（2026-12-10）

## 発端

棋譜 `H8 I9 H7 G8 G9 F10 E7 F8 F7 G7 E9 F9 E8 E6 D9 G6 D8 F6` の黒番（19手目）。

- 実戦の H6 は、白の活三（E6 F6 G6）を止めつつ黒の三（H6 H7 H8）を作る手。Rapfi は黒の詰み（21手）と判定する。
- 振り返りは H6 を悪手、D6 を最善とした。D6 は D7 C8 E10 C9 と進んだ後、白 D11 で白勝ちになる（Rapfi: 白の 49 手）。
- 当エンジンの追い詰め探索は、深さ 24 でも 0〜13ms で「なし」を返す。

## 原因

`zig/src/vct.zig` は、相手が活三・ミセ手（四三点）・四追いを持つなら三で追わない。この判定を**着手前の局面**で行う。

| 箇所 | 現状 |
|---|---|
| `findVCTSequenceInner` の入口（`opponentBlocksThreePursuitAtRoot`） | 真なら四追いのみ（`tryVCFOnly`） |
| `findVCTSequenceFromFirstMove` / `isVCTFirstMove` の入口 | 真なら即「なし」 |
| `hasVCT` / `findVCTSequenceRecursive` の三の区間の直前 | 真なら残りの三をすべて打ち切る |
| `checkSequenceBreaksByCF`（Zig）/ `validateVCTSequence`（TS `vctValidation.ts:134`） | 相手に脅威があれば、次の攻め手は四/五でなければ崩壊とする |

着手前に真でも、三がその脅威を止めていれば、着手後は偽になりうる。その三を候補から外しているのが誤り。

単調性に注意する。攻め側が黒で相手が白の場合、自分の石を置いても相手の脅威は増えない。攻め側が白の場合は、白石が黒の三三点を崩して合法の四三点に変えることがあり、増えうる。着手前に偽なら再判定しない現状の挙動はこの穴を含むが、従来からあるので本件では変えない（範囲外に記載）。

## 方針

範囲は「着手前に真となった理由が**活三・ミセ手（安い述語）だけ**で、相手に四追いがない」場合に限る。相手に四追いがある場合は従来どおりとする（打ち切り / `tryVCFOnly`）。根の四から入る追い詰めも従来どおりで、入れない。

### 判定の一元化

着手前の判定を3値にする。

```zig
const OpponentThreat = enum { none, three_or_mise, vcf };
```

強さ（`cheap` / `shallow(node_depth)` / `root`）は enum で渡し、1つの関数 `classifyOpponentThreat(cells, opp, strength, limiter)` で評価する。既存の `opponentBlocksThreePursuit*` 3種はこの関数の薄い呼び出しにする。

三を打つ前に使う判定は `threeMoveClearsThreat(cells, color, move, strength, limiter) bool` に一本化する。仮置きして安い述語が偽であることを確かめ、強さに応じて浅い/フルの `hasVCF` が偽であることを確かめてから戻す。安い述語を先に評価して、ほとんどの三をここで落とす。

`hasVCF` は予算切れでも偽を返す。予算切れのときは「止めていない」と判定し、根の集合には入れず、記憶もしない（偽の追い詰めを防ぐ）。根の三の評価順は「安い述語 → 反撃の四の判定 → フル `hasVCF`」とする。

着手後の `hasVCF` は省かない。攻め側が黒でも、黒石が増えると黒の禁手点が新たに生じ、白の四追い（止め点が禁手）が成立しうるため。

初手検証の2関数・根の候補選び・手順検証（Zig `checkSequenceBreaksByCF`）は、いずれも `threeMoveClearsThreat` を使い、同じ判定を手書きしない。初手の可否は `firstMoveAllowed(cells, color, move, limiter)` にまとめて2関数から呼ぶ。

### 各箇所

1. `hasVCT` / `findVCTSequenceRecursive`（深さ 1 以上）
   - 着手前の判定が `none` なら従来どおり。
   - `vcf` なら従来どおり `break` する。
   - `three_or_mise` なら `continue` 化し、三ごとに `threeMoveClearsThreat` を通ったものだけを展開する。
2. 根（深さ 0、`findVCTSequenceInner`）
   - 入口でフル判定（安い述語 → フル `hasVCF`）を行う。`vcf` なら `tryVCFOnly`（従来どおり）。
   - `three_or_mise` なら、まず根の三のうち `threeMoveClearsThreat(root)` を通る集合を計算する。集合が空なら `tryVCFOnly`（従来どおり）。空でなければ反復深化に入り、深さ 0 ではこの集合の三だけを展開する。四は展開しない。
   - この集合と入口の判定結果は、`RootCFCache` を「根の記憶」（`RootCache`）に拡張してそこに入れる。context の独立フィールドにはしない。反撃の四による崩壊の判定（既存の `rootThreeBrokenByCounterFour`）も同じ構造体に入れる。深さ 0 の三は従来どおりこの判定も通す。
3. `findVCTSequenceFromFirstMove` / `isVCTFirstMove`
   - 入口が `three_or_mise` で初手が三の場合に限り、`threeMoveClearsThreat(root)` と `!rootThreeBrokenByCounterFour(.lenient)` の両方を満たせば先に進む。
   - それ以外（`vcf`、初手が四）は従来どおり「なし」。
   - この2関数は、ほかに反撃の四の検証を持たない（レビュー指摘）。止める三でこの穴が表に出ないように、反撃の四の検証を必須とする。
   - `findVCTSequenceFromFirstMove` は、得た手順を `isResilientToCounterFours` にも通す（根の採用基準と揃える）。`isVCTFirstMove` は手順を持たないので、手順に依存しない判定（`rootThreeBrokenByCounterFour`）だけとする。
4. 手順検証（Zig `checkSequenceBreaksByCF`、TS `validateVCTSequence`）
   - 次の攻め手が四/五でなくても、それを置いた後に相手の活三・ミセ手・四追いがすべてなければ崩壊としない。
   - 線形リプレイなので、四追いまで見る（TS はもとから四追いまで見る）。
   - Zig と TS を同時に直し、パリティテストを足す。

`tryVCFOnly` は根の `vcf` と「集合が空」の経路で残る。根で四を展開しなくても取りこぼさない。四追いの優先探索（`findVCFSequenceWithParent`）が反復深化より先に走るため。

`hasVCT` は入口の判定を持たない公開 API で、深さ 0 でも浅い強さで判定する（従来どおり）。フル判定を使うのは `findVCTSequenceInner` 系の根だけ。

## 範囲外（別件）

- `evaluateCounterThreat` の `.three`（受けの手が活三を作る）→ 四追いのみ。
- 相手に四追いがある局面での止める三、根の四から入る追い詰め。
- 白の攻めで、相手黒の禁手が外れて脅威が増えるケース（着手前に偽 → 着手後に真）。
- `mise_vcf.zig:262, 445` の着手前の `hasOpenThree`。
- ミセ手の連続を詰みとして読む探索。
- 相手の三の防御点の共通部分による事前絞り込み。計測でコストが見えたら入れる。

## テスト（TDD）

Zig（`vct.zig` 末尾）:

- H6: `findVCTSequence` が見つけ、初手は H6。`isVCTFirstMove(H6)`・`findVCTSequenceFromFirstMove(H6)`・`hasVCT` も真。**（修正前は赤を確認済み）**
- D6: 2関数とも偽（Rapfi で詰まない）。
- H6 の後の局面: 白の `findVCTSequence`（strict / lenient）がともに「なし」（Rapfi で黒勝ち）。白が H5/H9 などの止める三で偽の追い詰めを作らないことを確かめる。
- 止める三が反撃の四で崩れる局面: 初手検証の2関数が偽を返すこと（Rapfi で確認した局面を探して使う）。
- 相手に四追いがある局面: 止める三があっても従来どおり三で追わないこと。
- 既存の活三判定のテスト（#116/#118）は緑のまま。

TS:

- `validateVCTSequence` の止める三の受理（Zig とのパリティ）。
- 振り返りの予算（`REVIEW_FORCED_WIN_LIMITS`）で H6 局面の `detectForcedWin` が H6 を返すこと（wasm テスト）。

手順の正しさは Rapfi で確認する（H6 の手順を打ち進めて詰みが続くこと）。

## 影響と検証

- 対局 CPU（`search.zig` の事前の追い詰め、`minimax.zig` のプローブ）と振り返りの両方に効く。
- コスト: 根では、従来は安い述語で短絡していた局面でも、3値を区別するためにフル `hasVCF` が1回走る。それ以外は `three_or_mise` のノードだけで増える。三ごとに安い述語2回（全盤走査。ノードとして数えない）がかかり、深さ 0〜1 では止める三だけ浅い `hasVCF` が加わる。根ではフル `hasVCF` が止める三の本数だけ走る。
- 計測:
  - プローブの上限到達率と1回あたりのノード数を修正前後で比べる（`vct_cap_hit`）。
  - 時間モードの思考時間を比べる（全盤走査は固定ノードに現れないため）。
  - 必要なら `/profile-cpu` で `hasOpenThree` / `hasFourThreeAvailable` を見る。
- ゴールデン（`search_golden_test.zig` 等）が変わった場合は、差分の局面を Rapfi で確認してから更新する。
- ベンチ: commit-bench（固定ノードの決定的モード、開局スイート v2）で dev と比べる。強さが中立以上で、思考時間が悪化しないこと。
- 振り返り: 本局面で H6 が悪手にならないことをブラウザで確認する。
