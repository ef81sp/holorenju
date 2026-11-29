/**
 * 指導対局の解説セリフの見本を Markdown で出力する（全カテゴリ × 全ビュー）。
 *
 * 再生成:
 *   node --experimental-strip-types --import ./scripts/register-loader.mjs \
 *     scripts/gen-coach-dialogue-samples.ts >| docs/coach-mode/dialogue-samples.md
 *
 * 文言の調整は `src/logic/cpu/coach/coachDialogues.ts` を編集してから再実行する。
 */

import type { CoachIntervention } from "@/types/coach";
import type {
  ForcedLossType,
  ForcedWinNode,
  ForcedWinType,
} from "@/types/review";

import {
  buildApprovalMessage,
  buildRedoGuideMessage,
} from "@/logic/cpu/coach/coachDialogues";
import { buildExplanation } from "@/logic/cpu/coach/coachExplanation";
import { formatMove, parseMove } from "@/logic/gameRecordParser";

const p = parseMove;
const best = p("H8");
const played = p("D4");

/** 攻め・受けが交互に並ぶ手順から線形の詰み木を作る。 */
function tree(...moves: string[]): ForcedWinNode {
  const [attack, defense, ...rest] = moves;
  return {
    attackerMove: p(attack!),
    defenses:
      defense === undefined
        ? []
        : [{ defenderMove: p(defense), next: tree(...rest) }],
  };
}

const winTree = tree("H8", "I7", "G6", "J9", "K5");
const threatSequence = ["H8", "G8", "I9", "J10", "F6"].map((m) => p(m));

const WIN_TYPES: ForcedWinType[] = ["vcf", "vct", "mise-vcf", "forbidden-trap"];
const THREAT_TYPES: ForcedLossType[] = [
  "vcf",
  "vct",
  "mise-vcf",
  "forbidden-trap",
  "double-mise",
  "double-three",
  "double-four",
];

const samples: { title: string; intervention: CoachIntervention }[] = [
  {
    title: "五の見逃し（missedFive）",
    intervention: {
      category: "missedFive",
      bestMove: best,
      playedMove: played,
    },
  },
  ...WIN_TYPES.map((forcedWinType) => ({
    title: `詰みの見逃し（missedWin / ${forcedWinType}）`,
    intervention: {
      category: "missedWin" as const,
      bestMove: best,
      playedMove: played,
      forcedWinType,
      forcedWinTree: winTree,
    },
  })),
  {
    title: "詰みの見逃し（missedWin / 手順が取れなかった場合）",
    intervention: {
      category: "missedWin",
      bestMove: best,
      playedMove: played,
      forcedWinType: "vct",
    },
  },
  {
    title: "両ミセの見逃し（missedDoubleMise）",
    intervention: {
      category: "missedDoubleMise",
      bestMove: best,
      playedMove: played,
      doubleMiseTargets: [p("K8"), p("G8")],
      forcedWinTree: tree("H8", "K8", "G8"),
    },
  },
  {
    title: "詰みの見逃し（missedWin / 決め手が四 1 つ）",
    intervention: {
      category: "missedWin",
      bestMove: best,
      playedMove: played,
      forcedWinType: "vcf",
      forcedWinTree: tree("H8"),
    },
  },
  {
    title: "相手の四を止めなかった（allowedLoss / 次の 1 手で五）",
    intervention: {
      category: "allowedLoss",
      bestMove: best,
      playedMove: played,
      opponentThreat: "vcf",
      opponentThreatSequence: [best],
      opponentImmediateFive: true,
    },
  },
  {
    title: "相手の活三を止めなかった（allowedLoss / 次の 1 手で達四）",
    intervention: {
      category: "allowedLoss",
      bestMove: best,
      playedMove: played,
      opponentThreat: "vcf",
      opponentThreatSequence: [best],
      opponentOpenFour: true,
    },
  },
  {
    title: "自分の活三を伸ばさなかった（missedWin / 達四）",
    intervention: {
      category: "missedWin",
      bestMove: best,
      playedMove: played,
      forcedWinType: "vcf",
      forcedWinTree: { attackerMove: best, defenses: [] },
      ownOpenFour: true,
    },
  },
  {
    title: "相手の詰みを許した（allowedLoss / 決め手が四 1 つ）",
    intervention: {
      category: "allowedLoss",
      bestMove: best,
      playedMove: played,
      opponentThreat: "vcf",
      opponentThreatSequence: [p("F6")],
    },
  },
  ...THREAT_TYPES.map((opponentThreat) => ({
    title: `相手の詰みを許した（allowedLoss / ${opponentThreat}）`,
    intervention: {
      category: "allowedLoss" as const,
      bestMove: best,
      playedMove: played,
      opponentThreat,
      opponentThreatSequence: opponentThreat.startsWith("double")
        ? [p("F6")]
        : threatSequence,
    },
  })),
];

const lines: string[] = [
  "# 指導対局の解説セリフ見本",
  "",
  "`scripts/gen-coach-dialogue-samples.ts` の出力。手で編集しない（文言は `src/logic/cpu/coach/coachDialogues.ts`）。",
  "",
  `提示手は ${formatMove(best)}、実手は ${formatMove(played)} で固定。「既定」は介入時に自動で出る表示、それ以外は右パネルのボタンを押したときの表示。`,
  "",
];

for (const { title, intervention } of samples) {
  const { lead, views } = buildExplanation(intervention, "fubuki");
  lines.push(`## ${title}`, "");
  lines.push(`- 導入: ${lead.text}`);
  for (const [index, view] of views.entries()) {
    const name = index === 0 ? `既定（${view.label}）` : `「${view.label}」`;
    for (const message of view.messages) {
      lines.push(`- ${name}: ${message.text}`);
    }
    if (view.stones?.length) {
      lines.push(
        `  - 仮石: ${view.stones.map((s) => `${s.label}=${formatMove(s.position)}`).join(" ")}`,
      );
    }
  }
  lines.push("");
}

lines.push("## 打ち直し", "");
lines.push(
  `- 「打ち直す」を選んだ直後: ${buildRedoGuideMessage("fubuki", formatMove(best)).text}`,
);
lines.push(
  `- 提示手どおりに打ち直したとき: ${buildApprovalMessage("fubuki").text}`,
);

console.log(lines.join("\n"));
