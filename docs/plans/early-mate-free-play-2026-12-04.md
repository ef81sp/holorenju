# 序盤即詰 第 2 段を自由に打たせる（2026-12-04）

## 背景

第 2 段（誤着の局面を攻め側で詰ませる）は、利用者の 1 手ごとに「詰みが続くか」を自前の探索（`findWinFrom`）で判定し、続かなければ「詰み筋が見えない」と退けていた。全 200 局面の最初の局面で、候補 11,634 手を Rapfi と突き合わせた結果（`bench-results/early-mate-judge-2026-12-04.json`）:

| 手の種類               | 候補   | Rapfi で勝ち | 画面が認める | 偽陰性 | 偽陽性 |
| ---------------------- | ------ | ------------ | ------------ | ------ | ------ |
| 四                     | 476    | 376          | 244          | 132    | 0      |
| 三                     | 925    | 661          | 389          | 275    | 3      |
| ミセ手                 | 490    | 257          | 1            | 256    | 0      |
| 四追いが生じる静かな手 | 781    | 200          | 0            | 200    | 0      |
| それ以外の静かな手     | 8,962  | 560          | 0            | 560    | 0      |
| 計                     | 11,634 | 2,054        | 634          | 1,423  | 3      |

- 勝てる手の 69% を退けている。偽陽性（負ける手を認める）も 3 件ある（問 2 の K11 は、受けの H7 で受け側が 19 手で勝つ）。
- 根は、探索が脅威を形（四・三）で、受けを形から決まる点で決め打ちしていること。ミセ手などの脅威を読めず（偽陰性）、受け側の攻め返しを読まない（偽陽性）。探索を強くしても、受け側の攻め返しまで完全に読まない限り偽陽性は残る。

## 方針（ボス判断 2026-12-04）

判定をやめ、自由に打たせる。棒四・四四（止められない四）ができたら詰み。

1. 利用者の手は、禁手と「相手の四を止めない手」だけ退ける（今と同じ台詞）。ほかはすべて打たせる。
2. CPU の受け: 焼き込んだ手順（Rapfi の読み）の上にいる間は手順の受け。外れたら hard の評価設定の探索（時間の上限は 3 秒に絞る。序盤ブックは引かない）。CPU は勝てるなら攻め返す。
3. 終わり方:
   - 利用者が止められない四を作る → 詰み（成功）。手数と最短の手数を言う。
   - CPU が五か止められない四を作る → 失敗。「やり直して」と促す。
4. 記録: 詰みの達成（ヒント・手順の再生なし）に加え、最短での達成（手数 ≤ 誤着の詰み手数）も記録する。
5. ヒントと「手順を見る」: 手順の上なら手順の手。外れたら自前の探索（`findWin`）で局面の勝ち手順を探し、出れば使う。出なければ「ここからの詰み筋は示せないよ。やり直して手順を見よう」。

CPU の受けの強さ（最初の局面で、Rapfi では勝てない四・三・ミセ手など 300 手を打たせた測定）: hard が咎めたのは 80%。実は長い詰みで勝てる手が 8%、咎め損ね（受けの後も攻め側の詰みが残る）が 12% で、残る詰みの多くは 15 手以上。CPU の 1 手は最長 1.5 秒。咎め損ねても、利用者が実際に棒四を作れたなら詰ませたことに変わりはないので、許容する。

## 設計（レビュー反映 2026-12-04）

### 判定（`src/logic/earlyMate/mateJudge.ts`。`attackJudge.ts` を改名）

探索を外し、盤だけで決まる同期の純粋関数にする。五・止められない四の判定は側に依らない 1 関数（`outcomeOf`）に集め、攻めと受けの両方から使う。

```ts
type Outcome = { kind: "five" } | { kind: "mate"; by: UnstoppableFour };
function outcomeOf(board, side, move): Outcome | null; // move を置いた盤で
type AttackJudgement =
  | Outcome
  | { kind: "forbidden" }
  | { kind: "fourNotBlocked" }
  | { kind: "play" }; // 打たせる（CPU が受ける）
function judgeAttack(board, attacker, move): AttackJudgement;
type ReplyOutcome =
  | Outcome // CPU の勝ち
  | { kind: "continue"; replyIsFour: boolean }; // replyIsFour: CPU の受けが四（受け側＝CPU に五の点ができた）
function judgeReply(board, defender, reply): ReplyOutcome;
```

- 順序は今の `judgeAttack` と同じ（五 → 禁手 → 相手の四を止めない手 → 止められない四 → play）。
- `judgeReply`: CPU の五 → lost。次に、攻め側（利用者）に五の点が残っていれば（CPU が利用者の四を止めなかった）continue（利用者が五を打って詰みになる。`replyIsFour` とは別の条件）。それ以外で CPU の止められない四 → lost。四四・止めが黒の禁手になる四も `UnstoppableFour` の種類で言い分ける。
- `isAttackCandidate`・`EarlyMateSearcher`・`notFound` は消す。`attackFeedback` の引数は `Extract<AttackJudgement["kind"], ...>` から導く。

### 手順（`src/logic/earlyMate/mateLine.ts`、純粋）

```ts
type MateLine =
  | { source: "baked" | "searched"; moves: Position[] }
  | { source: "none" } // 探したが無かった（次の着手まで探し直さない）
  | { source: "unknown" }; // まだ探していない
function advance(line, attack, reply?): MateLine;
// attack が手順の初手なら: baked は受け＝手順の 2 手目（replyOf で取る）。
// searched は CPU の受けが手順の 2 手目と一致すれば残りを、違えば unknown。
function replyOf(line, attack): Position | null; // baked の初手なら手順の受け
function hintOf(line): Position | null;
```

### 第 2 段の進行（`composables/mateStage.ts` に分ける）

`earlyMateFlow` は第 1 段・問題の選択・つなぎ役に絞り、第 2 段は `createMateStage(ctx)` に出す（`history`・`generation`・`whileThinking`・`say` などは ctx で渡す）。`playAttack` は 3 つに分ける。

- `placeAttack(move)`: `judgeAttack`。play なら置く。五・mate なら `finishMate`。
- `placeReply(reply)`: 受けを置き `judgeReply`。lost なら失敗。continue なら台詞（四なら「まず止めよう」）。
- `finishMate(plies, replayed)`（`replayed` は台詞の出し分けだけに使う。記録の判断は session の `helped` だけで行う）

`createMateStage` の ctx は `MateStageContext` interface として、要るものだけを読み書きの関数で渡す（flow の内部の ref を丸ごと渡さない）。flow の「やり直す」は `mateStage.showStart()` と `mateStage.reset()` だけを呼ぶ。利用者の手を取り消すときは、`advance` の前に盤を戻す。

自由に打つ 1 手: `placeAttack` → 受けを決める（`replyOf` があればそれ、無ければ worker の `reply`）→ `placeReply` → `advance`。待ちは `max(0, delays.reply - 探索の経過時間)`。

worker の `reply` が null（打ち切り・失敗）、または返った手が空点でない・黒の禁手のとき: 世代が変わっていなければ利用者の手を取り消し、「うまく考えられなかったよ。もう一度打ってね」と言う。同じ局面で 2 回続けて取れなければ「やり直してみよう」と言い、やり直しを促す。

### ヒントと手順の再生

- 共通の `ensureLine()`: `unknown` なら worker の `findWin` を求める（`whileThinking` を通し、その間は盤とボタンを止める）。結果は `searched` か `none`。
- ヒントの手は盤から先に決まる場合がある: 攻め側（利用者）に五の点があれば五の点。そうでなく受け側（CPU）に五の点があれば（受けが四）止めの点。どちらも探索しない。探索した手順の初手も `judgeAttack` で play/五/mate か確かめ、駄目なら none とする。
- ヒント: `hintOf` の手を示す。示せたときだけ `help` を記録。none なら「ここからの詰み筋は示せないよ。やり直して手順を見よう」（記録しない）。
- 手順を見る: `ensureLine` の後、手順の手を 2 手ずつ `step` / `placeReply` に直接渡す（worker に CPU の手を求めない）。攻めの手が止められない四・五になった時点で終える。例外は盤から決まる手（自分の五・相手の四の止め）で、`ensureLine` は探さずにこの 1 手だけを返すので、止めの後の受けだけは CPU に求める。取れなければ再生を止め、「示せない」と言う（実装時に追記）。再生の上限は盤が埋まるまでの組の数（無限の繰り返しを防ぐ安全弁。実際は詰み・失敗・手順切れで抜ける）。`help` を記録。終わりの台詞は手数・最短を言わない「これで詰みだよ」。searched の手順は自前の探索（受けは探索が返したまま）の読みで、最善の受けとは限らない。見本としては許容する。
- `canHint` は「mate 段で待ちが無く、line が none でない」。

### 探索の上限（`earlyMateLimits`）

- `EARLY_MATE_REPLY`: 受けの探索。hard の深さ・ノード数・評価設定のまま、時間の上限 3,000ms（`findBestMoveWithParams`）。対局 CPU の序盤ブック（`bookGate`）は通さない（意図した違い。受けは利用者の手を咎めるためのもので、ブックは要らない）。
- `EARLY_MATE_HINT_LIMITS`: ヒントの `findWin`。時間の大半は手順の検査（1 回 = `verifyMs` + 反撃の四の検査の超過分）が候補ごとに走ることなので、上限を絞るだけでは縮まない。そこで:
  - ヒントでは受けの差し替え（`prolongDefense`）を通さない。
  - `findWinRaw` に全体の期限（`deadlineMs`）を渡し、候補の間で打ち切る。最悪時間 = 期限 + 候補 1 本の上限（探索 + 検査 1 回）。
  - 追い詰め 1 本 1,000ms、`verifyMs` を小さくし、反撃の四の検査の予算も引数で絞る。
  - 期限は候補を始める前に判定する。始めた候補は、WASM の絶対デッドライン（`worstHintMs` を `withDeadline` で立てる）で止める（実装時に追記。ミセ手からの四追いは内側の四追いごとに時間上限を使い、候補 1 本の上限にならないため）。`worstHintMs(limits)` をこの形で書き、5 秒以下をテストで縛る。両ミセの列挙は期限の外で走るので、全問の通しで測った最大値とも照らし合わせる。
  - 焼き込みは今の `EARLY_MATE_LIMITS`（差し替えあり）のまま。
- worker は 1 本。ヒントの探索中は盤を止めるので、`reply` と `findWin` は同時に走らない。`reset` で、待っている要求があって worker を止めたときは、その場で作り直して WASM を読み込ませる（次の要求に読み込み時間を乗せない）。`dispose` の後は作り直さない。

### worker と窓口

- 要求: `warmup` / `reply`（棋譜の局面で手番側の手）/ `findWin`（棋譜の局面＝攻め番の勝ち手順）。`findWinFrom` は消す。
- 応答は `mode` で見分ける: `earlyMateReply { requestId; move: Position | null }` / `earlyMateLine { requestId; line: Position[] | null }`。失敗は null（対局 CPU の worker のように中央を返さない）。
- 窓口: `interface EarlyMateEngine { reply(history): Promise<Position | null>; findWin(history): Promise<Position[] | null> }` を `types/earlyMate.ts` に置き、flow はこれと `reset` にだけ依存する。打ち切りも null で返るので、呼ぶ側は世代を確かめてから使う（今と同じ）。

### 進行の状態（`earlyMateSession`）

- 段に `lost` を足す。盤は最後の局面のまま、打てない。ヒント・手順を見るも使えない。CPU が勝ったら「ざんねん」のカットインを出す。
- `mateDone` に手数を持たせる: `{ type: "mateDone"; plies: number }`。ヒントなしなら `mateSolved`、さらに `plies <= mistake.mate` なら `mateShortest`。
- 「やり直す」の行き先は純粋関数 `retryTargetOf(session, atMateStart)` で決め、flow は表示に移すだけにする。lost からは詰みの最初の局面へ（`restartMate`。helped は戻さない＝今の「詰みの途中でやり直す」と同じ）。詰みの最初の局面でさらにやり直すと、受け待ちへ（今と同じ）。
- `plies` は `pliesFrom(mateStart, history)`（純粋関数）で数える。
- 問題文: `lost` は「相手の勝ち。」

### 記録（`earlyMateRecord`・store・一覧）

- `EarlyMateRecord` に `mateShortest` を足す。store の `load()` で各記録を `{ ...EMPTY_RECORD, ...stored }` にそろえる（`add()` も古い形のまま足すので、読み込みの 1 か所で埋める）。古い形の記録に 1 回足すテストを置く。
- 詰みの印は `mateMarkOf(record)`（`earlyMateRecord.ts`、単体テスト）: 最短 / 済み / 挑戦のみ / 未挑戦。一覧の SFC（414 行）には足さない。
- `summary()` に最短の数を足す。画面では、問題一覧の各問の「詰み」の印の右肩に★を付けて出す（2026-12-04 ボス指示）（種類の選択の集計は受けの数のまま。実装時に変更）。絞り込みは今のまま。

### 台詞（`earlyMateDialogues`）

- 出題: 「O1 と受けた局面だよ。黒で詰ませてみよう。最短は 7 手」
- 詰み: 「棒四ができたね。7 手で詰み、最短だよ」/「棒四ができたね。11 手で詰みだよ（最短は 7 手）」。手順の再生で終えたときは手数を言わない。
- 誤着が複数ある問題: 詰みの台詞に「O3 と受けた場合も詰ませてみよう」を続ける（今は次の誤着の台詞だけで、詰みの台詞が消える）。
- 失敗: 「相手に五を作られちゃった」/「相手に棒四（四四）を作られちゃった」＋「やり直してみよう」。
- ヒントが出せない・CPU の手が取れない: 上記。

### 消す・直すもの

- `findWinFrom`（`findWin.ts`）とその要求・テスト、`worstFindWinFromMs`、`EARLY_MATE_LIMITS.vcfFrom/vctFrom`（使い先が無くなれば）。
- `types/earlyMate.ts` の `EarlyMateSearcher` と、`EarlyMateMistake.line` の「画面は最初の局面ではこれを使い、探索しない」。`earlyMateClient`・`findWin.ts` の冒頭の説明。各 README（src/logic/earlyMate、src/logic/cpu/earlyMate、src/components/earlyMate）。
- 全問の通し（`allProblems.perf.test.ts`）: 判定が無くなるので作り直す。
  - 焼き込んだ手順を打ち、受けごとに `judgeReply` が continue、黒の受けが禁手でない、最後の攻め手で初めて mate、手数 = `mate`。
  - 各問の最初の局面で、手順から外れた手（手順の初手以外の三など）を 1 手打ち、`reply` の時間と、その後の局面の `findWin`（ヒントの上限）の時間を測る。見つからない局面を含める。最大値を上限でテストする。最悪で 200 × 約 8 秒 ≒ 27 分かかるので、今と同じく perf の別ファイル（CI では走らせず、手元で走らせる。タイムアウトは 40 分）に置く。
- ブラウザの通し: 今の手順の再生に加え、手順から外れた手を 1 手打って CPU の手が置かれるまでを 1 本足す。

`findWin`・`prolongDefense`・`verifyLine` はヒントの探索と焼き込みで使うので残す。

## 進め方（TDD、1 PR）

1. 判定を盤だけにする（`mateJudge`: `outcomeOf`・`judgeAttack`・`judgeReply`）
2. 記録に最短を足す（`earlyMateRecord`・store の補い・`mateMarkOf`・`summary`）、進行の状態（`lost`・`plies`・`retryTargetOf`）
3. 手順（`mateLine`）
4. 探索の上限・worker・窓口（`reply`・`findWin`、応答の型、`reset` の作り直し）
5. 第 2 段の進行（`mateStage`）と台詞、flow のつなぎ直し
6. 全問の通し・ブラウザの通し・README・計画書

## 確かめること

- 単体・ブラウザ・全問の通し
- 手で数問: 手順どおり（最短の台詞と記録）、手順から外れて詰ませる、負ける手を打って CPU に勝たれる、ヒント（手順の上・外れた後・出せない場合・相手が四を打った後）
