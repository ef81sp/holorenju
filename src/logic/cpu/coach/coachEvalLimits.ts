/**
 * 指導対局の評価（詰み探索だけ）の時間上限
 *
 * docs/coach-mode/08-forced-win-only.md §3.4。評価は着手ごとに走るので、手順ごとに
 * 上限を置き、最悪の和をフロー側の締切より短く保つ（`worstCaseMs` をテストで固定）。
 * 値は初期値。実プレイの計測で配り直す。
 */

import type { PlayedForcedWinLimits } from "../review/evaluatePlayedMove";
import type { ForcedWinSearchLimits } from "../review/reviewConstants";
import type {
  MiseVCFSearchOptions,
  VCFSearchOptions,
  VCTSearchOptions,
} from "../search/types";
import type { NodeClock } from "../wasm/nodeClock";

import {
  CANDIDATE_VERIFY_VCT_OPTIONS,
  type ForcedLossCheckOptions,
} from "../review/forcedLossCheck";

/**
 * 評価の探索を数えるノード時計（`WasmSearchEngine.withNodeClock`）。
 *
 * このファイルの上限はすべて ms で書いてあり、評価はそれをノード数に換算して走る
 * （T ms → T × `nodesPerMs` ノード）。予算の配分（受けの候補・詰み木・反撃の四）に
 * 使う経過時間もノード数から作るので、評価の結果は盤面だけで決まり、マシンの速さや
 * 負荷では変わらない。
 *
 * - `nodesPerMs`: 2026-12-14 の実測（Xeon 2.3GHz の node 単発）で、時間で打ち切られて
 *   いた探索の速さの中央値（1,661 ノード/ms）に近い値。評価の所要時間の合計は換算前と
 *   ほぼ同じになる。ただし 1 ノードの重さは局面で 2.7 倍ほど違う（下位 5% 802、
 *   上位 10% 2,181 ノード/ms）ので、重い局面では換算前の 2 倍ほどかかる
 * - `timeSafetyFactor`: 時間上限は換算前の 5 倍に広げ、遅いマシンでの安全網として残す。
 *   重い局面は換算の 2 倍ほどかかるので、3 倍では 2 倍遅い端末で判定が変わり始めた。
 *   2026-12-15 の模擬（壁時計を k 倍速にして 94 局面を評価）: 判定が変わった数は
 *   3 倍で k=2: 2 / k=3: 4 / k=4: 4、5 倍で 0 / 1 / 2。評価時間の最大は 3 倍で 4.1 秒、
 *   5 倍で 6.5 秒（中央値と 90% 点はほぼ同じ）
 */
export const COACH_NODE_CLOCK: NodeClock = {
  nodesPerMs: 1_600,
  timeSafetyFactor: 5,
};

/** フロー側の締切（ms）。評価の最悪の和はこれより短くする。 */
export const COACH_DEADLINE_MS = 13_000;

const NODE_CAP = 200_000;

/** 追い詰めの読みの深さ（自分の詰み・相手の詰み・受けの検査で共通）。 */
const VCT_DEPTH = 6;

/**
 * 相手の詰みの検査（`checkForcedLoss`）の上限を作る。
 *
 * `checkForcedLoss` は四追い系で最悪 `FORCED_LOSS_SEARCHES` 回探索する。1 回あたりの
 * 上限を `perSearchMs` にすると、四追い系は `FORCED_LOSS_SEARCHES × perSearchMs` に
 * 収まる。
 *
 * @param vctMs 相手の追い詰めの探索に使う時間。省略すると追い詰めは見ない
 */
export function forcedLossOptionsFor(
  perSearchMs: number,
  vctMs?: number,
): ForcedLossCheckOptions {
  const vcfOptions: VCFSearchOptions = {
    maxDepth: 16,
    timeLimit: perSearchMs,
    maxNodes: NODE_CAP,
  };
  const miseVcfOptions: MiseVCFSearchOptions = {
    vcfOptions: { maxDepth: 12, timeLimit: perSearchMs, maxNodes: NODE_CAP },
    timeLimit: perSearchMs,
  };
  if (vctMs === undefined) {
    return {
      vcfOptions,
      miseVcfOptions,
      vctOptions: CANDIDATE_VERIFY_VCT_OPTIONS,
      skipVCT: true,
    };
  }
  return {
    vcfOptions,
    miseVcfOptions,
    vctOptions: {
      ...CANDIDATE_VERIFY_VCT_OPTIONS,
      // 自分の詰みの検出（`OWN_WIN_VCT`）と同じ深さまで読む。振り返りの既定の
      // 深さ 4 では、負けを決めた手を見逃し、受けが無くなってから介入していた
      // （実対局 2026-12-01: `H8 H7 J10 G7 I7 G9` の黒 J8）。
      maxDepth: VCT_DEPTH,
      timeLimit: vctMs,
      // 時間の上限が先に効く大きさにする。打ち切りを経過時間で見分けるため
      // （`isInconclusive`）、ノード数で先に切れてはいけない。
      maxNodes: OWN_VCT_NODE_CAP,
      vcfOptions: {
        ...CANDIDATE_VERIFY_VCT_OPTIONS.vcfOptions,
        timeLimit: vctMs,
      },
    },
  };
}

/**
 * 受けの候補 1 つの検査のうち、四追い系の上限。配分 `shareMs` の半分を使う
 * （残りの半分は追い詰め。`defenseVctOptionsFor`）。
 *
 * この検査だけは、打ち切りが危険な側に倒れる: 時間切れは「詰み無し」と返るので、
 * 受けにならない手が検査を通ってしまう（自分の詰みの検出では、打ち切りは見逃しに
 * 倒れるだけ）。候補を絞って 1 つあたりの時間を確保する。打ち切りを見分けて
 * 「読み切れなかった受けは示さない」にするのは 08 §6.2。
 *
 * 受けの検査は相手の追い詰めまで見る。四追いだけ消えても追い詰めが残る受けを
 * 「ここに受ければ消せた」と提示しないため（2026-11-28 の新旧照合で、四追いしか
 * 見ない検査を通った受けの 2 割強に相手の追い詰めが残っていた）。追い詰めは
 * `defenseVctOptionsFor` で別に探すので、ここは四追い系だけ。
 */
export function defenseCheckOptionsFor(
  shareMs: number,
): ForcedLossCheckOptions {
  return forcedLossOptionsFor(shareMs / 2 / FORCED_LOSS_SEARCHES);
}

/**
 * 受けの候補 1 つの検査のうち、相手の追い詰めの探索の上限。
 *
 * 相手の詰みの検出（手順 4）と同じ深さで、より広く読む。検出は見逃しても黙るだけだが、
 * ここの見逃しは、受けにならない手を「ここなら消せた」と示すことになる
 * （実対局 2026-12-01: `H8 H7 J10 G7 I7 G9 J8 G8` の黒 G6 に G10 を示したが、
 * G10 の後も白に 13 手の詰み。深さ 4 では見えず、深さ 6 なら 0.1 秒で見つかる）。
 *
 * - 深さは検出と同じ `VCT_DEPTH`（深さ 4 のときは、検出も検査もこの詰みを見逃した）
 * - 反撃の四で崩れるかもしれない手順も捨てない探索（`wasmFindVCTSequence`）を使う。
 *   検出で使う厳しい側の探索は、受け側に反撃の四があると手順を捨てるので、
 *   詰みが残っていても「無し」と返す
 *
 * Rapfi との照合（2026-12-01、受けの提示 193 件）: 提示手の後に 13 手までの詰みが
 * 残っていた 42 件のうち 32 件を落とせる。詰みが証明されなかった 72 件のうち、
 * 誤って落とすのは 1 件。15 手以上の長い勝ち（静かな手を挟むもの）は拾えない。
 */
export function defenseVctOptionsFor(shareMs: number): VCTSearchOptions {
  return {
    maxDepth: VCT_DEPTH,
    timeLimit: defenseVctMs(shareMs),
    // 時間の上限が先に効く大きさにする（打ち切りを経過時間で見分けるため）。
    maxNodes: OWN_VCT_NODE_CAP,
    collectBranches: false,
  };
}

/** 受けの候補 1 つの検査のうち、追い詰めに使う時間（配分の半分）。 */
export function defenseVctMs(shareMs: number): number {
  return shareMs / 2;
}

/**
 * `checkForcedLoss` 1 回の四追い系の最悪の探索回数。
 *
 * 相手の四追い → 自分の四追い（フクミ手の確認）→ 相手のミセ四追いの 3 回に加え、
 * 両ミセ・ミセ四追い・三三（相手が白のとき）のそれぞれで「相手の初手の後に自分の
 * 四追いが残るか」を 1 回ずつ探す（`retainsVCFAfterOpponentMove`）。
 */
const FORCED_LOSS_SEARCHES = 6;

/**
 * 手順 1: 自分の詰み（四追い / ミセ四追い / 追い詰め）。
 *
 * 振り返りの既定（四追い 5 秒＋ミセ四追い 5 秒＋追い詰め 10 秒）は、着手ごとに走る
 * 指導対局には長すぎる（2026-07-25 の実測で 1 手 10〜35 秒。締切を超えて介入が丸ごと
 * 破棄されていた）。打ち切りは「見つからなかった」に倒れるだけで誤検出は生まない。
 *
 * 追い詰めのノード上限は、時間の上限が先に効く大きさにする。20 万だと 0.14 秒で
 * 打ち切られ、2 秒の持ち時間をほとんど使わずに「見つからない」になっていた
 * （2026-11-29。毎秒 約 140 万ノード）。
 *
 * 追い詰めの検出では受けの分岐を集めない（集めると 2 倍ほど遅い）。分岐は、詰みが
 * 確定した初手に対して `COACH_WIN_TREE_LIMITS` で別に取る。
 */
const OWN_VCT_NODE_CAP = 2_000_000;
const OWN_WIN_VCT: VCTSearchOptions = {
  maxDepth: VCT_DEPTH,
  timeLimit: 2_000,
  maxNodes: OWN_VCT_NODE_CAP,
  vcfOptions: { maxDepth: 16 },
  collectBranches: false,
};
export const COACH_OWN_WIN_LIMITS: ForcedWinSearchLimits = {
  vcf: { maxDepth: 16, timeLimit: 1_000, maxNodes: NODE_CAP },
  miseVcf: {
    vcfOptions: { maxDepth: 12, timeLimit: 1_000, maxNodes: NODE_CAP },
    timeLimit: 1_500,
  },
  vct: OWN_WIN_VCT,
  // 追い詰め本体と初手総当たりのフォールバックを合わせた上限。
  vctTotalBudgetMs: OWN_WIN_VCT.timeLimit,
};

/**
 * 手順 1 の続き: 追い詰めの詰み木（受けの分岐）。「詰みの流れ」で相手の受けを
 * 選べるようにするためのもの。
 *
 * 詰みと確定した初手 1 つに対して、分岐を集めながら探し直す。時間切れなら木は付かず、
 * 流れは一本道（探索が返した手順）になる。詰みの判定は変わらない。
 *
 * 探し直しは 2 通りの探索を順に試す（`coachEval.vctTreeFrom`）。`timeLimit` は 2 つを
 * 合わせた上限で、先に試す方は `COACH_WIN_TREE_FIRST_MS` まで。実対局の実測（node 単発）:
 * 全体の探索の引き直しが 1.2〜1.6 秒、初手指定が 0.9 秒。片方しか木を返さない局面が
 * どちら向きにもあるので、先の探索が時間を使い切っても後の探索に 1 秒残す。
 */
export const COACH_WIN_TREE_LIMITS: VCTSearchOptions = {
  ...OWN_WIN_VCT,
  timeLimit: 2_500,
  collectBranches: true,
};
export const COACH_WIN_TREE_FIRST_MS = 1_500;

/**
 * 手順 2 の続き: 自分の詰みが相手の反撃の四で崩れないかの検査（`coachCounterFour`）。
 *
 * 反撃の四 1 つごとに、止めた後の盤で詰みが残るかを短く探す。全体で
 * `COACH_COUNTER_FOUR_BUDGET_MS` まで。使い切ったら「確かめ切れない」として詰みを
 * 取り消す（介入しない側に倒す）。
 */
export const COACH_COUNTER_FOUR_BUDGET_MS = 600;
const COACH_COUNTER_FOUR_LIMITS: ForcedWinSearchLimits = {
  vcf: { maxDepth: 16, timeLimit: 100, maxNodes: NODE_CAP },
  miseVcf: {
    vcfOptions: { maxDepth: 12, timeLimit: 100, maxNodes: NODE_CAP },
    timeLimit: 150,
  },
  vct: { ...OWN_WIN_VCT, timeLimit: 300 },
  vctTotalBudgetMs: 300,
};

/**
 * 反撃の四を止めた後の盤で見つかった詰みの初手が提示手と違うとき、提示手が詰みの
 * 手かを確かめる上限。
 */
const COACH_COUNTER_FOUR_PLAYED_LIMITS: PlayedForcedWinLimits = {
  vcf: { maxDepth: 16, timeLimit: 100, maxNodes: NODE_CAP },
  vct: { ...OWN_WIN_VCT, timeLimit: 300 },
  vctFirstMoveCheck: { ...OWN_WIN_VCT, timeLimit: 200 },
};

/** 反撃の四の検査の内側の探索の上限（検査を使う側が差し替えられるように組にしたもの）。 */
export interface CounterFourSearchLimits {
  /** 反撃の四を止めた後の盤で、詰みが残るかを探す上限 */
  forcedWin: ForcedWinSearchLimits;
  /** 見つかった詰みの初手が提示手と違うとき、提示手が詰みの手かを確かめる上限 */
  played: PlayedForcedWinLimits;
}

export const COACH_COUNTER_FOUR_SEARCH_LIMITS: CounterFourSearchLimits = {
  forcedWin: COACH_COUNTER_FOUR_LIMITS,
  played: COACH_COUNTER_FOUR_PLAYED_LIMITS,
};

/**
 * 内側の探索の時間上限だけを `timeLimitMs` に差し替えた上限（深さ・ノード数は既定のまま）。
 * 結果を負荷に左右させたくないテストや問題データの焼き込みが、時間を大きく取るのに使う。
 */
export function counterFourSearchLimitsWithTime(
  timeLimitMs: number,
): CounterFourSearchLimits {
  const timed = <T extends { timeLimit?: number }>(options: T): T => ({
    ...options,
    timeLimit: timeLimitMs,
  });
  const { forcedWin, played } = COACH_COUNTER_FOUR_SEARCH_LIMITS;
  return {
    forcedWin: {
      ...forcedWin,
      vcf: timed(forcedWin.vcf),
      miseVcf: {
        ...timed(forcedWin.miseVcf),
        vcfOptions: timed(forcedWin.miseVcf.vcfOptions ?? {}),
      },
      vct: timed(forcedWin.vct),
      vctTotalBudgetMs: timeLimitMs,
    },
    played: {
      vcf: timed(played.vcf),
      vct: timed(played.vct),
      vctFirstMoveCheck: timed(played.vctFirstMoveCheck),
    },
  };
}

/**
 * 反撃の四の検査（`isBrokenByCounterFour`）が、渡した予算を超えて走りうる時間（ms）。
 *
 * 検査は、反撃の四 1 つを調べ始める前にしか締切を見ない。最後の 1 つは、内側の
 * 探索の上限いっぱいまで走りうる。予算を変えて検査を使う側（序盤即詰み問題）も、
 * 待ち時間の見積もりにこれを使う。
 */
export function counterFourOverrunMs(
  limits: CounterFourSearchLimits = COACH_COUNTER_FOUR_SEARCH_LIMITS,
): number {
  const { vcf, miseVcf, vctTotalBudgetMs } = limits.forcedWin;
  const { played } = limits;
  return (
    (vcf.timeLimit ?? Infinity) +
    (miseVcf.timeLimit ?? Infinity) +
    (vctTotalBudgetMs ?? Infinity) +
    (played.vcf.timeLimit ?? Infinity) +
    (played.vct.timeLimit ?? Infinity) +
    (played.vctFirstMoveCheck.timeLimit ?? Infinity)
  );
}

/**
 * 先読みの追加: 相手が打った手が、相手の詰みの初手かの確認（`findOpponentLineFrom`）。
 *
 * 相手の詰みを検出していたのに、相手が別の手を打ったときだけ走る。見つからなければ
 * 知らせないだけなので、短く切る。
 *
 * 追い詰めは 2 段で探す。先に手順だけ（実測 0.1 秒前後）、見つかったら詰み木
 * （自分の受けの分岐。実測 0.3 秒前後）を取りにいく。木が時間内に取れなければ、
 * 手順 1 本だけを見せる。
 */
export interface ReplyLineLimits {
  vcf: VCFSearchOptions;
  /** 追い詰めの手順（詰みかどうかを決める） */
  vct: VCTSearchOptions;
  /** 追い詰めの詰み木（取れなくても詰みの判定は変わらない） */
  tree: VCTSearchOptions;
  /** 見つけた追い詰めが、自分の反撃の四で崩れないかの検査の予算 */
  counterFourMs: number;
}
const REPLY_VCT: VCTSearchOptions = {
  maxDepth: VCT_DEPTH,
  timeLimit: 300,
  maxNodes: OWN_VCT_NODE_CAP,
  vcfOptions: { maxDepth: 16 },
  collectBranches: false,
};
export const COACH_REPLY_LINE_LIMITS: ReplyLineLimits = {
  vcf: { maxDepth: 16, timeLimit: 100, maxNodes: NODE_CAP },
  vct: REPLY_VCT,
  tree: { ...REPLY_VCT, timeLimit: 400, collectBranches: true },
  counterFourMs: 200,
};

/** 手順 2: 詰みの初手の検査（1 探索あたり）。 */
export const COACH_FIRST_MOVE_CHECK_MS = 80;

/**
 * 手順 3: 実手が詰みの手か。
 *
 * ここの打ち切りは誤った介入に倒れる（実手が追い詰めなのに「詰みを見逃した」と
 * 言ってしまう）。提示手と違う追い詰めを打った場合に備え、追い詰めは検出（手順 1）
 * に近い深さまで読む（2026-11-29: 0.3 秒・20 万ノードでは、0.74 秒かかる追い詰めの
 * 実手を見逃しと扱っていた）。
 */
const PLAYED_VCT: VCTSearchOptions = {
  maxDepth: VCT_DEPTH,
  timeLimit: 1_000,
  maxNodes: OWN_VCT_NODE_CAP,
  vcfOptions: { maxDepth: 16 },
  collectBranches: false,
};
export const COACH_PLAYED_WIN_LIMITS: PlayedForcedWinLimits = {
  vcf: { maxDepth: 16, timeLimit: 400, maxNodes: NODE_CAP },
  vct: PLAYED_VCT,
  vctFirstMoveCheck: { ...PLAYED_VCT, timeLimit: 300 },
};

/**
 * 手順 4 の後: 相手の追い詰めの詰み木（自分の受けの分岐）を集める探索。
 *
 * 検出とは別に走らせる。検出の探索で木も集めると読む順が変わり、検出の結果
 * （見つかる手順）まで変わるので、検出はそのままにして、追い詰めが見つかった
 * ときだけ木を取りにいく。時間内に取れなければ、手順 1 本だけを見せる。
 */
const COACH_OPPONENT_TREE_MS = 500;
export const COACH_OPPONENT_TREE_OPTIONS: VCTSearchOptions = {
  // 深さとノード数は検出の探索と同じにする（時間だけ短い）。
  ...forcedLossOptionsFor(COACH_OPPONENT_TREE_MS, COACH_OPPONENT_TREE_MS)
    .vctOptions,
  collectBranches: true,
};

/** 手順 4: 実手の後の相手の詰み（四追い系の 1 探索あたり）。 */
export const COACH_OPPONENT_WIN_MS = 150;
/**
 * 手順 4: 実手の後の相手の追い詰め（08 §6）。打ち切りは「見つからなかった」に
 * 倒れるだけ（介入しない）。
 */
export const COACH_OPPONENT_VCT_MS = 1_000;

/** 手順 4 の探索の合計（四追い系の最悪の回数ぶんと、追い詰め）。 */
export const COACH_OPPONENT_SEARCH_MS =
  COACH_OPPONENT_WIN_MS * FORCED_LOSS_SEARCHES + COACH_OPPONENT_VCT_MS;

/**
 * ノリ手で生じる相手の詰みの検査（`coachNori`）。実手が四のときだけ走る。そのとき
 * 手順 4 の探索は「相手は四を止めるしかない」として走らないので、同じ時間を使う。
 * 止めた石が活三になる形では、受けの候補（`COACH_NORI_MAX_REPLIES` 個まで）で等分する。
 */
export const COACH_NORI_BUDGET_MS = COACH_OPPONENT_SEARCH_MS;
export const COACH_NORI_MAX_REPLIES = 6;

/** ノリ手の検査 1 回の上限。合計が `ms` になるよう、手順 4 と同じ比で割る。 */
export function noriCheckOptionsFor(ms: number): ForcedLossCheckOptions {
  const scale = ms / COACH_NORI_BUDGET_MS;
  return forcedLossOptionsFor(
    COACH_OPPONENT_WIN_MS * scale,
    COACH_OPPONENT_VCT_MS * scale,
  );
}

/**
 * 相手の詰みの検査が、読み切れずに終わった疑いがあるか。
 *
 * 探索は時間切れでも「詰み無し」を返す。受けの検査でこれを「通った」と扱うと、
 * 読み切れていない手を「ここに受ければ消せた」と言うことになる（08 §6.2）。
 * 探索結果に打ち切りの情報は無いので、かかった時間が追い詰めの持ち時間に
 * 届いていたら読み切れなかったとみなす（安全側。その受けは示さない）。
 *
 * @param elapsedMs 追い詰めの探索にかかった時間（四追い系の打ち切りは見ない）
 * @param vctMs その検査の追い詰めの持ち時間
 */
export function isInconclusive(elapsedMs: number, vctMs: number): boolean {
  return elapsedMs >= vctMs * 0.9;
}

/**
 * 受けの検査 1 回に配れる最小の時間。`defenseCheckOptionsFor` は半分を四追い系の
 * `FORCED_LOSS_SEARCHES` 回に割るので、これを切ると 1 回が 1ms 未満になり、WASM の
 * 時間上限（整数 ms、0 は無制限）が無制限に化ける。
 */
export const COACH_MIN_LOSS_CHECK_MS = 2 * FORCED_LOSS_SEARCHES;

/** 手順 5: 受けの検査。候補の合計の予算と、検査する候補の数。 */
export const COACH_DEFENSE_BUDGET_MS = 1_500;
export const COACH_DEFENSE_MAX_CANDIDATES = 6;
/**
 * 受けの検査の 2 段目（石の近くの点）: 候補 1 つに配る時間と、これを切ったら
 * 打ち切る残り時間。1 段目が使い残した予算の中で回す。
 */
export const COACH_NEARBY_DEFENSE_SHARE_MS = 200;
export const COACH_NEARBY_DEFENSE_MIN_MS = 40;

/**
 * 受けの候補 `index`（0 始まり）に配る時間（ms）。
 *
 * 先頭に予算の半分（先頭は相手の詰みの初手の点で、受けとして通る見込みが一番高い。
 * 短い持ち時間で打ち切られるのを避ける）。2 つ目以降は、その時点の残りを残りの候補で
 * 等分する。前の候補が早く終われば、使い残しが後ろの候補に回る（固定の等分だと、
 * 先頭が一瞬で落ちても後ろは 0.15 秒ずつしか読めず、読み切れない受けが続いた）。
 *
 * @param remainingMs その時点の残り予算（先頭の候補と、候補が 1 つのときは使わない）
 * @param budgetMs 全体の予算。四で止める受けの続きの候補では、その時点の残り
 */
export function defenseShareMs(
  index: number,
  candidateCount: number,
  remainingMs: number,
  budgetMs = COACH_DEFENSE_BUDGET_MS,
): number {
  if (candidateCount <= 1) {
    return budgetMs;
  }
  if (index === 0) {
    return budgetMs / 2;
  }
  return Math.max(0, remainingMs) / (candidateCount - index);
}

/**
 * 評価 1 回の最悪の所要時間（ms）。
 *
 * 「自分の詰みがあった」経路（手順 1＋2＋詰み木＋3）と「無かった」経路（手順 1＋2＋4＋5。
 * 手順 2 で詰みが取り消されて 4 へ進む場合を含む）の大きい方。
 */
export function worstCaseMs(): number {
  const { vcf, miseVcf, vct, vctTotalBudgetMs } = COACH_OWN_WIN_LIMITS;
  const step1 =
    (vcf.timeLimit ?? Infinity) +
    (miseVcf.timeLimit ?? Infinity) +
    (vctTotalBudgetMs ?? vct.timeLimit ?? Infinity);
  const step2 = COACH_FIRST_MOVE_CHECK_MS * FORCED_LOSS_SEARCHES;
  const step3 =
    (COACH_PLAYED_WIN_LIMITS.vcf.timeLimit ?? Infinity) +
    (COACH_PLAYED_WIN_LIMITS.vct.timeLimit ?? Infinity) +
    (COACH_PLAYED_WIN_LIMITS.vctFirstMoveCheck.timeLimit ?? Infinity);
  // ノリ手の検査は実手が四のときだけ走り、そのとき手順 4 の探索は走らない
  // （どちらも `hasOwnFour` で分かれる）ので、大きい方だけを数える。探索の前の
  // 盤の走査（数十 ms）は数えていない。
  // 相手の追い詰めの詰み木は、手順 4 の探索で追い詰めが見つかったときだけ集める。
  const step4 = Math.max(
    COACH_OPPONENT_SEARCH_MS + COACH_OPPONENT_TREE_MS,
    COACH_NORI_BUDGET_MS,
  );
  const step5 = COACH_DEFENSE_BUDGET_MS;
  const tree = COACH_WIN_TREE_LIMITS.timeLimit ?? Infinity;
  // 反撃の四の検査は、最後の 1 探索が上限いっぱいまで走りうる。
  const counterFour = COACH_COUNTER_FOUR_BUDGET_MS + counterFourOverrunMs();
  // 相手が打った手の確認（先読みの最初に走る）。反撃の四の検査は、ここでも最後の
  // 1 探索が上限いっぱいまで走りうる（予算だけ `counterFourMs` に替わる）。
  const reply = COACH_REPLY_LINE_LIMITS;
  const replySearch =
    (reply.vcf.timeLimit ?? Infinity) +
    (reply.vct.timeLimit ?? Infinity) +
    (counterFour - COACH_COUNTER_FOUR_BUDGET_MS + reply.counterFourMs);
  // 確認で詰みが見つからなければ（追い詰めが反撃の四で崩れた場合を含む）、続けて
  // 手順 1 以降が走る。見つかれば詰み木を取り、自分の詰みは探さない。
  const replyHit = replySearch + (reply.tree.timeLimit ?? Infinity);
  return Math.max(
    replySearch + step1 + step2 + counterFour + tree + step3,
    replySearch + step1 + step2 + counterFour + step4 + step5,
    replyHit + step4 + step5,
  );
}
