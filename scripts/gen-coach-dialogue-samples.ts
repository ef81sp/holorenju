/**
 * 全カテゴリ × 全キャラの coach 解説セリフ一覧を Markdown で出力する。
 *
 * 再生成:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/gen-coach-dialogue-samples.ts >| docs/coach-mode/dialogue-samples.md
 *
 * 文言の調整は `src/logic/cpu/coach/coachDialogues.ts` を編集してから再実行する。
 */

import type { CoachExplanationOptions, CoachIntervention } from "@/types/coach";
import type { ForcedWinNode, ProspectDiff } from "@/types/review";

import {
  buildApprovalMessage,
  buildPraiseMessage,
  buildRedoGuideMessage,
} from "@/logic/cpu/coach/coachDialogues";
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

// betterMove の prospect 深掘りサンプル（最善手後に四三点が育ち、相手の活三点も消える）。
const prospectDiff: ProspectDiff = {
  best: {
    perspective: "black",
    points: [
      {
        position: { row: 9, col: 10 },
        selfCategory: "FOUR_THREE",
        opponentCategory: "WEAK",
        score: 5200,
      },
      {
        position: { row: 2, col: 11 },
        selfCategory: "WEAK",
        opponentCategory: "WEAK",
        score: 120,
      },
    ],
  },
  played: {
    perspective: "black",
    points: [
      {
        position: { row: 9, col: 10 },
        selfCategory: "WEAK",
        opponentCategory: "WEAK",
        score: 80,
      },
      {
        position: { row: 2, col: 11 },
        selfCategory: "WEAK",
        opponentCategory: "SOLO_F3",
        score: 1800,
      },
    ],
  },
};

// 相手の五を止める必須の受けが最善手になるサンプル（受けを先に語るケース）。
const defensiveProspectDiff: ProspectDiff = {
  best: {
    perspective: "black",
    points: [
      {
        position: { row: 9, col: 10 },
        selfCategory: "SOLO_F3",
        opponentCategory: "WEAK",
        score: 900,
      },
      {
        position: best,
        selfCategory: "WEAK",
        opponentCategory: "WEAK",
        score: 100,
      },
    ],
  },
  played: {
    perspective: "black",
    points: [
      {
        position: best,
        selfCategory: "WEAK",
        opponentCategory: "WIN",
        score: 100000,
      },
    ],
  },
};

const samples: {
  title: string;
  intervention: CoachIntervention;
  opts?: CoachExplanationOptions;
}[] = [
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
    title: "missedFive（五の見逃し。探索前の即時判定）",
    intervention: {
      category: "missedFive",
      bestMove: best,
      playedMove: played,
      scoreDiff: 100000,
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
      // [攻撃1, 防御1, 攻撃2, …] の交互列。セリフに出るのは攻め手だけ。
      opponentThreatSequence: [
        { row: 4, col: 4 },
        { row: 5, col: 5 },
        { row: 3, col: 6 },
      ],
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
  {
    title: "betterMove（prospect 深掘り: 四三点が育つ + 相手の活三を消す）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 500,
      principalVariation: [best, { row: 8, col: 8 }],
    },
    opts: { prospectDiff },
  },
  {
    title: "betterMove（prospect 深掘り: 相手の五を止める受け → 攻めは後）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 2600,
      principalVariation: [best, { row: 8, col: 8 }],
    },
    opts: { prospectDiff: defensiveProspectDiff },
  },
  {
    title: "betterMove（攻めの流れ: 予想手順をなぞって形を語る）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 450,
      principalVariation: [best, { row: 8, col: 8 }],
    },
    opts: {
      attackFlow: [
        { position: best, shape: null },
        { position: { row: 4, col: 6 }, shape: "活三" },
        { position: { row: 6, col: 5 }, shape: "四三" },
      ],
    },
  },
  {
    title: "betterMove（攻めの流れ: 1手だけ語れる場合）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 300,
    },
    opts: {
      attackFlow: [
        { position: best, shape: "活三" },
        { position: { row: 4, col: 6 }, shape: "四三" },
      ],
    },
  },
  {
    title: "betterMove（実手の対比: 浮いた手 = 攻めにも受けにもつながらない）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 450,
      principalVariation: [best, { row: 8, col: 8 }],
    },
    opts: { playedAssessment: { kind: "aimless" } },
  },
  {
    title:
      "betterMove（実手の対比: 形は作ったが今はそれではない。受けが主文のときだけ出す）",
    intervention: {
      category: "betterMove",
      bestMove: best,
      playedMove: played,
      scoreDiff: 2600,
      principalVariation: [best, { row: 8, col: 8 }],
    },
    opts: {
      prospectDiff: defensiveProspectDiff,
      playedAssessment: { kind: "shapeButWrongTiming", shape: "活三" },
    },
  },
  {
    title: "lostPosition（着手前から敗勢。敗着まで戻す提案）",
    intervention: {
      category: "lostPosition",
      bestMove: best,
      playedMove: played,
      scoreDiff: -100000,
      losingMoveIndex: 8,
    },
  },
  {
    title: "lostPosition（分かれ目の実手が最善とほぼ同等 → 断定せず試す提案）",
    intervention: {
      category: "lostPosition",
      bestMove: best,
      playedMove: played,
      scoreDiff: -100000,
      losingMoveIndex: 8,
      losingMoveNearBest: true,
    },
  },
  {
    title: "lostPosition（敗着を特定できない → 断定なしの告知のみ）",
    intervention: {
      category: "lostPosition",
      bestMove: best,
      playedMove: played,
      scoreDiff: -100000,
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

for (const { title, intervention, opts } of samples) {
  lines.push(`## ${title}`);
  lines.push("");
  for (const character of ["fubuki"] as const) {
    const exp = buildExplanation(intervention, character, opts);
    lines.push("### フブキ");
    lines.push("");
    lines.push(`- 導入（表情${exp.lead.emotion}）${exp.lead.text}`);
    for (const view of exp.views) {
      lines.push(`- ［${view.label}］`);
      for (const m of view.messages) {
        lines.push(`  - （表情${m.emotion}）${m.text.replace(/\n/g, " / ")}`);
      }
      const markSummary = view.marks
        .map((mk) => `${mk.markType}${mk.label ? `「${mk.label}」` : ""}`)
        .join(", ");
      lines.push(
        markSummary ? `  - 盤面マーク: ${markSummary}` : "  - 盤面マーク: なし",
      );
    }
    if (exp.sequence) {
      lines.push(`- 盤上手順: ${exp.sequence.length}手（先頭=最善手）`);
    }
    lines.push("");
  }
}

// 介入以外の短いセリフ（称賛・承認・打ち直しガイド）。
lines.push("## 介入以外のセリフ");
lines.push("");
for (const character of ["fubuki"] as const) {
  lines.push("### フブキ");
  lines.push("");
  const praiseBest = buildPraiseMessage(character, { kind: "bestMove" });
  const praiseShaped = buildPraiseMessage(character, {
    kind: "bestMove",
    shape: "活三",
  });
  const praiseWin = buildPraiseMessage(character, {
    kind: "forcedWin",
    winType: "vcf",
  });
  const praiseFourThree = buildPraiseMessage(character, {
    kind: "forcedWin",
    winType: "vcf",
    shape: "四三",
  });
  const praiseSoloF4 = buildPraiseMessage(character, {
    kind: "forcedWin",
    winType: "vcf",
    shape: "達四",
  });
  const approval = buildApprovalMessage(character);
  const guide = buildRedoGuideMessage(character, "H8");
  lines.push(`- 好手の称賛（表情${praiseBest.emotion}）${praiseBest.text}`);
  lines.push(
    `- 好手の称賛（形を名指し。表情${praiseShaped.emotion}）${praiseShaped.text}`,
  );
  lines.push(`- 詰み筋に入った（表情${praiseWin.emotion}）${praiseWin.text}`);
  lines.push(
    `- 四三を打った（表情${praiseFourThree.emotion}）${praiseFourThree.text}`,
  );
  lines.push(
    `- 達四を打った（表情${praiseSoloF4.emotion}）${praiseSoloF4.text}`,
  );
  lines.push(`- 打ち直しの承認（表情${approval.emotion}）${approval.text}`);
  lines.push(`- 打ち直しのガイド（表情${guide.emotion}）${guide.text}`);
  lines.push("");
}

process.stdout.write(lines.join("\n"));
