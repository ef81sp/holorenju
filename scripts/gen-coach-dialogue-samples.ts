/**
 * 全カテゴリ × 全キャラの coach 解説セリフ一覧を Markdown で出力する。
 *
 * 再生成:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/gen-coach-dialogue-samples.ts >| docs/coach-mode/dialogue-samples.md
 *
 * 文言の調整は `src/logic/cpu/coach/coachDialogues.ts` を編集してから再実行する。
 */

import type { CoachIntervention } from "@/types/coach";
import type { ForcedWinNode } from "@/types/review";

import { buildExplanation } from "@/logic/cpu/coach/coachExplanation";

const best = { row: 7, col: 7 }; // H8
const played = { row: 3, col: 3 }; // D4

const winTree: ForcedWinNode = {
  attackerMove: best,
  defenses: [
    {
      defenderMove: { row: 8, col: 8 },
      next: {
        attackerMove: { row: 9, col: 6 },
        defenses: [
          {
            defenderMove: { row: 6, col: 9 },
            next: { attackerMove: { row: 10, col: 10 }, defenses: [] },
          },
        ],
      },
    },
  ],
};

const samples: { title: string; intervention: CoachIntervention }[] = [
  {
    title: "missedWin（四追い / vcf・手順あり）",
    intervention: {
      category: "missedWin",
      bestMove: best,
      playedMove: played,
      scoreDiff: 100000,
      forcedWinType: "vcf",
      forcedWinTree: winTree,
    },
  },
  {
    title: "missedWin（追い詰め / vct）",
    intervention: {
      category: "missedWin",
      bestMove: best,
      playedMove: played,
      scoreDiff: 100000,
      forcedWinType: "vct",
      forcedWinTree: winTree,
    },
  },
  {
    title: "allowedLoss（相手の四追いを許した / vcf）",
    intervention: {
      category: "allowedLoss",
      bestMove: best,
      playedMove: played,
      scoreDiff: -100000,
      opponentThreat: "vcf",
      opponentThreatSequence: [{ row: 4, col: 4 }],
    },
  },
  {
    title: "missedDoubleMise（両ミセ見逃し）",
    intervention: {
      category: "missedDoubleMise",
      bestMove: best,
      playedMove: played,
      scoreDiff: 3000,
      doubleMiseTargets: [
        { row: 5, col: 5 },
        { row: 6, col: 10 },
      ],
    },
  },
  {
    title: "betterMove（差が大きい / PV あり）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 600,
      principalVariation: [best, { row: 8, col: 8 }, { row: 9, col: 6 }],
    },
  },
  {
    title: "betterMove（差が小さい / PV なし）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 180,
    },
  },
];

const lines: string[] = [];
lines.push("# 指導対局モード セリフ一覧（Phase 3）");
lines.push("");
lines.push(
  "`buildExplanation`（`src/logic/cpu/coach/coachExplanation.ts`）+ `coachDialogues.ts` が生成する解説セリフの全パターン。",
);
lines.push(
  "座標はサンプル局面の例（最善手 H8・実手 D12 など）。実際の対局では該当局面の座標に差し替わる。",
);
lines.push("");
lines.push(
  "> このファイルは `scripts/gen-coach-dialogue-samples.ts` の生成物です（手編集しないでください）。文言の調整は `src/logic/cpu/coach/coachDialogues.ts` を編集して再生成します。",
);
lines.push("");

for (const { title, intervention } of samples) {
  lines.push(`## ${title}`);
  lines.push("");
  for (const character of ["fubuki", "miko"] as const) {
    const exp = buildExplanation(intervention, character);
    const name = character === "fubuki" ? "フブキ" : "みこ";
    lines.push(`### ${name}`);
    lines.push("");
    for (const m of exp.messages) {
      lines.push(`- （表情${m.emotion}）${m.text.replace(/\n/g, " / ")}`);
    }
    const markSummary = exp.marks
      .map((mk) => `${mk.markType}${mk.label ? `「${mk.label}」` : ""}`)
      .join(", ");
    lines.push(`- 盤面マーク: ${markSummary}`);
    if (exp.sequence) {
      lines.push(`- 盤上手順: ${exp.sequence.length}手（先頭=最善手）`);
    }
    lines.push("");
  }
}

process.stdout.write(lines.join("\n"));
