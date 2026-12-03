/**
 * 序盤即詰み問題の選別（docs/plans/early-mate-problems-2026-12-02.md）
 *
 * 候補（scripts/data/early-mate-candidates.json）から、出題する問題
 * （src/assets/early-mate-problems.json）を作る。
 *
 * 採用条件:
 *   1. 誤着が即詰み: 誤着の詰み手数 <= SOKU_MAX
 *   2. 正着が即詰みでない: 詰みなし、または
 *      正着の詰み手数 > SOKU_MAX かつ 正着の詰み手数 - 誤着の詰み手数 >= DIFF_MIN
 *   （SOKU_MAX = 11 は、五ができるまでで数えた 13 手と同じ線引き）
 *   3. 出題局面までの棋譜に、実戦では打たない手（遠い手、連と関係の無い手）を含まない
 *      （unnaturalMove.ts）
 *   4. 出題局面までの棋譜に、即詰みがあるのに打たなかった手（舐めプ）と、
 *      相手に即詰みを許した手（ぬるい受け）を含まない（Rapfi の各手の測定 rapfiLine）
 *
 * 詰み手数 = その手を打った後、相手が止められない四（棒四・四四）を作るまでの手数
 * （両者の手を数える。ボス指示 2026-12-03。Rapfi の値は五ができるまでなので 2 を引く）。
 * 誤着も正着も、Rapfi の各測定のうち最短を採る（正着は、どの測定でも詰みが
 * 出なければ「詰みなし」）。Rapfi の値は「受けが最善を尽くしても、この手数以内に
 * 詰む」という上限。
 *
 * 自前の探索の手順（候補の seq）の長さは採否に使わない。あれは 1 本の筋の長さで、
 * 受けが最も粘った場合の手数ではない（Rapfi より短く出る誤着が 4 割ある）。
 *
 * 使い方: pnpm gen:early-mate（その後 pnpm check-fix で JSON を整形する）。
 * 採用する問題が変わったら、先に pnpm gen:early-mate-lines で勝ち手順を焼き込む。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { EarlyMateLosingMove } from "@/types/earlyMate";

import { shortestMateOf } from "@/logic/earlyMate/earlyMateProblem";

import type {
  EarlyMateCandidate,
  UnbakedMistake,
  UnbakedProblem,
} from "../types/earlyMate.ts";

import { attachLines, type BakedLines } from "./bakedLines.ts";
import { orientProblem } from "./orientProblem.ts";
import { type PickLimits, pickProblems } from "./pickProblems.ts";
import { type LineEntry, winRateLoss } from "./rapfiMeasure.ts";
import { unnaturalMoves } from "./unnaturalMove.ts";

/** 焼き込んだ勝ち手順（bakeLines.ts が書き、ここで問題に付ける）。 */
export const LINES_PATH = fileURLToPath(
  new URL("../data/early-mate-lines.json", import.meta.url),
);

/**
 * Rapfi の詰み手数（五ができるまで）から、止められない四（棒四・四四）ができるまでの
 * 手数への差。止められない四の後に、相手の 1 手と五の 1 手が続く。
 */
const MOVES_AFTER_UNSTOPPABLE_FOUR = 2;

/** 即詰みと呼ぶ詰み手数の上限（11 = 相手の 6 手目までに止められない四ができる）。 */
export const SOKU_MAX = 11;
/** 正着に詰みがあっても採用する、誤着との詰み手数の差の下限。 */
export const DIFF_MIN = 6;

/**
 * 採用条件は満たすが、出題しない局面（候補データの棋譜で指す）。
 *
 * - 第 2 段（誤着の局面を詰ませる）では、アプリ内の探索が、反撃の四で崩れないと
 *   確かめた勝ち手順を出せなければならない（src/logic/cpu/earlyMate/findWin.ts）。
 *   出せるかどうかは src/logic/cpu/earlyMate/allProblems.perf.test.ts が全問で確かめる。
 * - ほかの問題とほぼ同じ形の局面（ボスが盤面を見て決める）。
 * - 第 2 段で、探索が負ける手を勝ちと認めてしまう局面（探索が直るまで）。
 */
export const EXCLUDED: { moves: string; reason: string }[] = [
  {
    moves: "H8 I9 J7 G9 H5 H9 J9 I6 J8",
    reason:
      "誤着 J10 の後、探索が出す手順（I8 から）が反撃の四で崩れる。Rapfi は 13 手以内の詰みありとするが、その筋を探索が見つけられない",
  },
  {
    moves: "H8 H7 I8 J7 I7 I6 G5 K4 G8",
    reason:
      "雨月の H8 H9 I8 J9 I9 I10 G11 F7 G8 とほぼ同じ形（8 手目だけが違い、正着・誤着も同じ）。2026-12-03 ボス指示で省く",
  },
  {
    moves: "H8 I9 I8 H7 G7 I6 E5 F9 G8",
    reason:
      "誤着 J8 の後、黒 E8 F8 E6 E9 の次の G6 を探索が勝ちと認めるが、白 G9（止めて四）→ 黒 H9 の後に白の詰みがある（Rapfi: 白の 13 手）。探索が直るまで省く（2026-12-03 ボス指示）",
  },
  {
    moves: "H8 I9 J7 G9 H7 H9 J9 K7 J8",
    reason:
      "誤着 J10 の後、探索が検査を通る勝ち手順を出せない（焼き込めない。2026-12-03）",
  },
  {
    moves: "H8 I9 I7 I8 G8 I11 G9 F10 G10",
    reason:
      "誤着 G11 の後、探索が検査を通る勝ち手順を出せない（焼き込めない。2026-12-03）",
  },
  {
    moves: "H8 H9 I9 K11 I8 G8 J11 I11 I7",
    reason:
      "誤着 I10 の後、探索が検査を通る勝ち手順を出せない（焼き込めない。2026-12-03）",
  },
  {
    moves: "H8 H9 I10 I11 J9 J8 K10 I8 J10",
    reason:
      "誤着 H10 の後、探索が検査を通る勝ち手順を出せない（焼き込めない。2026-12-03）",
  },
  {
    moves: "H8 H9 I6 I8 J7 J9 G9 K7 F10",
    reason:
      "誤着 E11 の後、探索が検査を通る勝ち手順を出せない（焼き込めない。2026-12-03）",
  },
  {
    moves: "H8 I9 I7 I8 G8 I11 H7 G10 G7",
    reason:
      "誤着 F7 の後、焼き込んだ手順が画面の時間上限（verifyMs）の内側では検査を通らない（2026-12-03）",
  },
  {
    moves: "H8 I9 I7 G9 J7 H9 J9 G8 H7",
    reason:
      "誤着 K7 の後、焼き込んだ手順が画面の時間上限（verifyMs）の内側では検査を通らない（2026-12-03）",
  },
];

/**
 * 実戦的か（条件 4）の幅: 出題局面までの各手の評価の損（勝率の差、rapfiMeasure.ts の
 * winRateLoss）がこの値を超えたら出題しない。null の間は判定しない
 * （docs/plans/early-mate-more-problems-2026-12-03.md。幅は試行で決める）。
 */
export const REALISTIC_MARGIN: number | null = 0.15;

/**
 * 出題する問題の選び方（pickProblems.ts）。3 手詰めは 14 問まで、珠形ごとに 15 問まで
 * （2026-12-03 ボス指示。合わせて 200 問。焼き込めない 5 局面と、画面の時間上限で検査を通らない 2 局面を省いた分、3 手詰めの上限を 11 から 14 にした。珠形の上限でさらに 1 問落ちて、3 手詰めは 13 問）。
 */
export const PICK_LIMITS: PickLimits = { perJushu: 15, perMate: { 3: 14 } };

/** Rapfi の詰み手数（五まで）が、即詰み（止められない四まで SOKU_MAX 手以内）か。 */
export function isSoku(rapfiMate: number): boolean {
  return rapfiMate - MOVES_AFTER_UNSTOPPABLE_FOUR <= SOKU_MAX;
}

/**
 * 即詰みがあるのに打たなかった手（舐めプ）。打った後に勝ちが無くなるか、
 * 最善より遅い勝ちになる（最善なら打った後は before - 1 手。勝ち側の手数は偶奇が
 * 決まっているので、遅れは 2 手単位）。
 */
export function isSlack({ before, after }: LineEntry): boolean {
  return (
    before !== null &&
    before > 0 &&
    isSoku(before) &&
    (after === null || after < 0 || after > before)
  );
}

/**
 * 相手に即詰みを許した手（ぬるい受け）。打つ前は勝ちか、詰みなしか、
 * 打った後より 2 手以上遅い負けだった。
 */
export function isLoose({ before, after }: LineEntry): boolean {
  return (
    after !== null &&
    after < 0 &&
    isSoku(-after) &&
    (before === null || before > 0 || -before > -after + 1)
  );
}

type Verdict =
  | {
      kind: "adopted";
      problem: Omit<UnbakedProblem, "id">;
      noMate: boolean;
      /** 出題局面までの各手の評価の損のうち最大（評価の無い手は数えない） */
      loss: number;
    }
  | { kind: "rightNotSlower" }
  | { kind: "mistakeTooSlow" }
  | { kind: "rightAlsoSoku" }
  | { kind: "diffTooSmall" }
  | { kind: "unnatural" }
  | { kind: "slack" }
  | { kind: "loose" }
  | { kind: "unrealistic" }
  | { kind: "excluded" };

/**
 * 測定のうち最短の詰み手数（どれも詰みなしなら null）。Rapfi の値（五ができるまで）を、
 * 止められない四ができるまでの手数に直して返す。
 */
function shortest(mates: (number | null)[]): number | null {
  const found = mates.filter((m): m is number => m !== null);
  return found.length > 0
    ? Math.min(...found) - MOVES_AFTER_UNSTOPPABLE_FOUR
    : null;
}

function judge(c: EarlyMateCandidate, margin: number | null): Verdict {
  if (c.right.length === 0 || c.mistakes.length === 0) {
    throw new Error(`正着と誤着が 1 手ずつ以上要る: ${c.moves}`);
  }
  const mistakes: UnbakedMistake[] = c.mistakes
    .map((m) => {
      const mate = shortest(m.rapfiMates);
      if (mate === null) {
        throw new Error(`誤着に詰みの測定が無い: ${c.moves} ${m.move}`);
      }
      return { move: m.move, kind: m.kind, mate, seq: m.seq };
    })
    .toSorted((a, b) => a.mate - b.mate);
  const mistakeMate = Math.min(...mistakes.map((m) => m.mate));
  const rights = c.right.map((r) => ({ ...r, mate: shortest(r.rapfiMates) }));
  // 正着が複数あれば、最も長く粘れる手を基準にする（詰みなしが 1 つでもあれば詰みなし）
  const best = rights.some((r) => r.mate === null)
    ? null
    : Math.max(...rights.map((r) => r.mate ?? 0));

  if (best !== null && best <= mistakeMate) {
    return { kind: "rightNotSlower" };
  }
  if (mistakeMate > SOKU_MAX) {
    return { kind: "mistakeTooSlow" };
  }
  if (best !== null && best <= SOKU_MAX) {
    return { kind: "rightAlsoSoku" };
  }
  if (best !== null && best - mistakeMate < DIFF_MIN) {
    return { kind: "diffTooSmall" };
  }

  if (unnaturalMoves(c.moves).length > 0) {
    return { kind: "unnatural" };
  }
  if (EXCLUDED.some((x) => x.moves === c.moves)) {
    return { kind: "excluded" };
  }
  if (c.rapfiLine === undefined) {
    throw new Error(`Rapfi の各手の測定が無い: ${c.moves}`);
  }
  if (c.rapfiLine.some(isSlack)) {
    return { kind: "slack" };
  }
  if (c.rapfiLine.some(isLoose)) {
    return { kind: "loose" };
  }
  if (
    margin !== null &&
    c.rapfiLine.some((entry) => winRateLoss(entry) > margin)
  ) {
    return { kind: "unrealistic" };
  }

  const okRights = rights.filter(
    (r) =>
      r.mate === null ||
      (r.mate > SOKU_MAX && r.mate - mistakeMate >= DIFF_MIN),
  );
  const losing: EarlyMateLosingMove[] = [
    ...c.otherLosing.map((move) => ({ move, mate: null })),
    // 即詰みではない誤着と、基準に届かない正着は、出題しない負ける止め手に回す
    ...mistakes
      .filter((m) => m.mate > SOKU_MAX)
      .map((m) => ({ move: m.move, mate: m.mate })),
    ...rights
      .filter((r) => !okRights.includes(r))
      .map((r) => ({ move: r.move, mate: r.mate })),
  ];
  return {
    kind: "adopted",
    noMate: best === null,
    loss: Math.max(
      0,
      ...c.rapfiLine
        .filter((e) => e.beforeEval !== undefined && e.afterEval !== undefined)
        .map(winRateLoss),
    ),
    problem: {
      moves: c.moves,
      jushu: c.jushu,
      shape: c.shape,
      right: okRights.map((r) => r.move),
      rightNatsu: okRights.filter((r) => r.natsu).map((r) => r.move),
      rightMate: Object.fromEntries(okRights.map((r) => [r.move, r.mate])),
      mistakes: mistakes.filter((m) => m.mate <= SOKU_MAX),
      losing,
    },
  };
}

/**
 * 候補から問題を作る。盤の向きを珠形図の標準に揃え（orientProblem.ts）、
 * 誤着の詰みの短い順（同じなら珠形名、棋譜の順）に並べ、1 から問番号を振る。
 * 画面は問番号の順に出題する。誤着の勝ち手順（line）は付けない
 * （bakedLines.ts の attachLines で付ける）。
 */
export function selectProblems(
  candidates: EarlyMateCandidate[],
  margin: number | null = REALISTIC_MARGIN,
  limits: PickLimits = PICK_LIMITS,
): UnbakedProblem[] {
  const adopted = candidates
    .map((c) => judge(c, margin))
    .flatMap((v) =>
      v.kind === "adopted"
        ? [{ problem: orientProblem(v.problem), loss: v.loss }]
        : [],
    );
  return pickProblems(adopted, limits)
    .toSorted(
      (a, b) =>
        shortestMateOf(a) - shortestMateOf(b) ||
        a.jushu.localeCompare(b.jushu, "ja") ||
        a.moves.localeCompare(b.moves),
    )
    .map((p, i) => ({ id: i + 1, ...p }));
}

export interface SelectionSummary {
  candidates: number;
  /** 出題する問題（採用のうち、pickProblems で選んだもの） */
  picked: number;
  adopted: number;
  /** 採用: 正着に詰みなし */
  adoptedNoMate: number;
  /** 採用: 正着の詰みが誤着より DIFF_MIN 手以上長い */
  adoptedByDiff: number;
  /** 除外: 正着のほうが早いか同じ手数で詰む */
  rejectedRightNotSlower: number;
  /** 除外: 誤着が即詰みでない */
  rejectedMistakeTooSlow: number;
  /** 除外: 正着も即詰み（SOKU_MAX 手以内） */
  rejectedRightAlsoSoku: number;
  /** 除外: 差が DIFF_MIN 手に満たない */
  rejectedDiffTooSmall: number;
  /** 除外: 棋譜に実戦では打たない手を含む */
  rejectedUnnatural: number;
  /** 除外: 棋譜に、即詰みがあるのに打たなかった手（舐めプ）を含む */
  rejectedSlack: number;
  /** 除外: 棋譜に、相手に即詰みを許した手（ぬるい受け）を含む */
  rejectedLoose: number;
  /** 除外: 棋譜に、最善から評価の損が大きい手を含む（実戦的でない） */
  rejectedUnrealistic: number;
  /** 除外: 採用条件は満たすが出題できない（EXCLUDED） */
  rejectedExcluded: number;
}

/** 採否の内訳。 */
export function summarizeSelection(
  candidates: EarlyMateCandidate[],
  margin: number | null = REALISTIC_MARGIN,
  limits: PickLimits = PICK_LIMITS,
): SelectionSummary {
  const verdicts = candidates.map((c) => judge(c, margin));
  const count = (f: (v: Verdict) => boolean): number =>
    verdicts.filter(f).length;
  return {
    candidates: candidates.length,
    picked: selectProblems(candidates, margin, limits).length,
    adopted: count((v) => v.kind === "adopted"),
    adoptedNoMate: count((v) => v.kind === "adopted" && v.noMate),
    adoptedByDiff: count((v) => v.kind === "adopted" && !v.noMate),
    rejectedRightNotSlower: count((v) => v.kind === "rightNotSlower"),
    rejectedMistakeTooSlow: count((v) => v.kind === "mistakeTooSlow"),
    rejectedRightAlsoSoku: count((v) => v.kind === "rightAlsoSoku"),
    rejectedDiffTooSmall: count((v) => v.kind === "diffTooSmall"),
    rejectedUnnatural: count((v) => v.kind === "unnatural"),
    rejectedSlack: count((v) => v.kind === "slack"),
    rejectedLoose: count((v) => v.kind === "loose"),
    rejectedUnrealistic: count((v) => v.kind === "unrealistic"),
    rejectedExcluded: count((v) => v.kind === "excluded"),
  };
}

function main(): void {
  const inPath = fileURLToPath(
    new URL("../data/early-mate-candidates.json", import.meta.url),
  );
  const outPath = fileURLToPath(
    new URL("../../src/assets/early-mate-problems.json", import.meta.url),
  );
  const candidates = JSON.parse(
    readFileSync(inPath, "utf8"),
  ) as EarlyMateCandidate[];
  const lines = JSON.parse(readFileSync(LINES_PATH, "utf8")) as BakedLines;
  writeFileSync(
    outPath,
    `${JSON.stringify(attachLines(selectProblems(candidates), lines))}\n`,
  );
  console.log(summarizeSelection(candidates));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
