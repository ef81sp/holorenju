/**
 * 指導対局モードの解説セリフテンプレート（カテゴリ × キャラ）
 *
 * docs/coach-mode/03-phase3-explanation.md §2.3, §2.4。
 *
 * セリフはコンポーネントに埋め込まず、ここに集約する。座標・詰み種別は
 * `CoachDialogueContext` として差し込む。用語は確立した連珠用語のみ
 * （四追い・追い詰め・ミセ手・四三・活三…）。VCF/VCT 等の内部名や造語は出さない。
 */

import type { EmotionId } from "@/types/character";
import type {
  CoachExplanationMessage,
  CoachInterventionCategory,
} from "@/types/coach";

/** 解説対象のキャラクター（narration は対象外） */
export type CoachCharacter = "fubuki" | "miko";

interface CoachEmotionSet {
  think: EmotionId;
  present: EmotionId;
  praise: EmotionId;
}

/**
 * 感情 ID（`useCpuDialogue` の表情マップに合わせる）。
 * 指摘=思案系 / 提示=明るい系 / 称賛=喜び系。
 */
const EMOTION: Record<CoachCharacter, CoachEmotionSet> = {
  fubuki: { think: 1, present: 19, praise: 26 },
  miko: { think: 15, present: 35, praise: 29 },
};

/** scoreDiff がこの値以上なら「ぐっと良い」強めの語調にする（mistake 級） */
const STRONG_DIFF = 400;

/**
 * prospect 空点カテゴリの正準名 → 連珠用語（docs/coach-mode/04 §3.2）。
 *
 * **確信を持って言語化できるカテゴリだけ**を載せる。ここに無いカテゴリは
 * 解説で沈黙する（無理な言語化をしない。00 §4.4 の用語規約）。正準名の SSoT は
 * `prospect.zig` の `categoryNameSlice`。
 */
const PROSPECT_CATEGORY_TERM: Record<string, string> = {
  FOUR_THREE: "四三", // 四と活三の複合（勝ちに直結）
  SOLO_F4: "達四", // 止められない四
  SOLO_F3: "活三", // 両端の開いた三
  F3_F2: "活三", // 活三（＋活二）。活三を作る点であることは確実
  F3_B3: "活三", // 活三（＋止め三）。活三を作る点であることは確実
};

/** prospect カテゴリ正準名を連珠用語へ。語れないカテゴリは undefined。 */
export function prospectCategoryTerm(category: string): string | undefined {
  return PROSPECT_CATEGORY_TERM[category];
}

/** 差分解説で言及する空点（用語 + 座標）。 */
export interface ProspectMention {
  term: string;
  coord: string;
}

/**
 * テンプレートに差し込む文脈（座標・種別はすべて整形済み文字列）。
 */
export interface CoachDialogueContext {
  /** 最善手のユーザー向け座標（例: "H8"） */
  bestCoord: string;
  /** 実手のユーザー向け座標 */
  playedCoord: string;
  /** 詰み種別の連珠用語（missedWin: 四追い/追い詰め など） */
  winTypeLabel: string;
  /** 相手の詰み筋の連珠用語（allowedLoss） */
  threatLabel: string;
  /** 両ミセの2標的座標（missedDoubleMise） */
  targetCoords: string[];
  /** 最善手からの予想手順の座標列（betterMove） */
  pvCoords: string[];
  /** スコア差（語調の強弱に使う） */
  scoreDiff: number;
  /** 詰み手順を盤に出したか（missedWin） */
  hasSequence: boolean;
  /** 最善手で育つ自色の高カテゴリ点（betterMove の prospect 深掘り） */
  prospectGains?: ProspectMention[];
  /** 最善手が消せる相手の高カテゴリ点（betterMove の prospect 深掘り） */
  prospectRemovals?: ProspectMention[];
}

/** 「四三（K10）」のような用語+座標の連結。 */
function mentionText(m: ProspectMention): string {
  return `${m.term}（${m.coord}）`;
}

type DialogueBuilder = (
  ctx: CoachDialogueContext,
  emotion: CoachEmotionSet,
) => CoachExplanationMessage[];

/** 手順を盤に出したときの案内文（missedWin 用の共通末尾）。 */
function sequenceHint(hasSequence: boolean, tail: string): string {
  return hasSequence ? tail : "";
}

const BUILDERS: Record<
  CoachInterventionCategory,
  Record<CoachCharacter, DialogueBuilder>
> = {
  missedWin: {
    fubuki: (ctx, e) => [
      {
        text: `うーん、今の${ctx.playedCoord}よりも、${ctx.bestCoord}のほうが良かったねぇ。`,
        emotion: e.think,
      },
      {
        text: `そこからは${ctx.winTypeLabel}で、相手に受けが無いんだ。${sequenceHint(
          ctx.hasSequence,
          "盤に手順を出したから、なぞって確かめてみてね。",
        )}`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `あー！${ctx.bestCoord}に打てば${ctx.winTypeLabel}で決まってたのに！`,
        emotion: e.think,
      },
      {
        text: `${ctx.playedCoord}じゃもったいないよ〜。${sequenceHint(
          ctx.hasSequence,
          "ほら、この手順ならぜったい受けられないんだから！",
        )}`,
        emotion: e.present,
      },
    ],
  },
  allowedLoss: {
    fubuki: (ctx, e) => [
      {
        text: `あっ、その${ctx.playedCoord}だと、相手に${ctx.threatLabel}の筋を許しちゃうよ。`,
        emotion: e.think,
      },
      {
        text: `${ctx.bestCoord}に受けておけば、その筋をちゃんと消せたんだ。`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `まって！${ctx.playedCoord}は危ないよ、相手の${ctx.threatLabel}が決まっちゃう！`,
        emotion: e.think,
      },
      {
        text: `${ctx.bestCoord}で受けとけば大丈夫だったのに〜。`,
        emotion: e.present,
      },
    ],
  },
  missedDoubleMise: {
    fubuki: (ctx, e) => [
      {
        text: `${ctx.bestCoord}、見えてたかなぁ？`,
        emotion: e.think,
      },
      {
        text: `${ctx.targetCoords[0] ?? ""}と${ctx.targetCoords[1] ?? ""}、両方のミセ手を同時に狙える一石二鳥の手だったんだよ。片方受けられても、もう片方で四三が作れるんだ。`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `${ctx.bestCoord}、すっごく良い手だったんだよ！`,
        emotion: e.think,
      },
      {
        text: `${ctx.targetCoords[0] ?? ""}と${ctx.targetCoords[1] ?? ""}の両ミセ！どっちを受けても四三ができちゃう、みこの必殺技なのだ！`,
        emotion: e.present,
      },
    ],
  },
  betterMove: {
    fubuki: (ctx, e) => {
      const lead =
        ctx.scoreDiff >= STRONG_DIFF
          ? `ここは${ctx.playedCoord}より${ctx.bestCoord}がぐっと良かったねぇ。`
          : `${ctx.playedCoord}も悪くないけど、${ctx.bestCoord}のほうが形が良いよ。`;
      const messages: CoachExplanationMessage[] = [
        { text: lead, emotion: e.think },
      ];
      // 優先: prospect 内訳の深掘り → PV → lead のみ。
      const gains = ctx.prospectGains ?? [];
      const removals = ctx.prospectRemovals ?? [];
      if (gains.length > 0 || removals.length > 0) {
        let detail = "";
        if (gains.length > 0) {
          detail += `${ctx.bestCoord}なら${gains.map(mentionText).join("と")}を狙える点が育つんだ。今の手だとそこまで作れていないよ。`;
          if (removals[0]) {
            detail += `それに、相手の${mentionText(removals[0])}も消せるんだ。`;
          }
        } else if (removals[0]) {
          detail += `${ctx.bestCoord}なら、相手の${mentionText(removals[0])}を消せるんだ。今の手はそれを許しちゃうよ。`;
        }
        messages.push({ text: detail, emotion: e.present });
      } else if (ctx.pvCoords.length > 0) {
        messages.push({
          text: `この後 ${ctx.pvCoords.join("→")} と進むと、少し打ちやすくなるんだ。`,
          emotion: e.present,
        });
      }
      return messages;
    },
    miko: (ctx, e) => {
      const lead =
        ctx.scoreDiff >= STRONG_DIFF
          ? `${ctx.bestCoord}のほうがずーっと良かったよ！`
          : `${ctx.bestCoord}のほうがちょっと形がいいかな〜。`;
      const messages: CoachExplanationMessage[] = [
        { text: lead, emotion: e.think },
      ];
      const gains = ctx.prospectGains ?? [];
      const removals = ctx.prospectRemovals ?? [];
      if (gains.length > 0 || removals.length > 0) {
        let detail = "";
        if (gains.length > 0) {
          detail += `${ctx.bestCoord}なら${gains.map(mentionText).join("と")}が作れる点が伸びるんだよ！今の手だとそこがまだなんだ。`;
          if (removals[0]) {
            detail += `しかも相手の${mentionText(removals[0])}まで消せちゃう！`;
          }
        } else if (removals[0]) {
          detail += `${ctx.bestCoord}なら相手の${mentionText(removals[0])}を消せるんだよ！今の手だと許しちゃうんだ。`;
        }
        messages.push({ text: detail, emotion: e.present });
      } else if (ctx.pvCoords.length > 0) {
        messages.push({
          text: `${ctx.pvCoords.join("→")} って続けば、みこ的にはいい感じ！`,
          emotion: e.present,
        });
      }
      return messages;
    },
  },
};

/**
 * カテゴリ × キャラのセリフ列を生成する。
 */
export function buildDialogueMessages(
  category: CoachInterventionCategory,
  character: CoachCharacter,
  ctx: CoachDialogueContext,
): CoachExplanationMessage[] {
  return BUILDERS[category][character](ctx, EMOTION[character]);
}

/**
 * 打ち直しで提示手を打ったときの承認セリフ（評価はスキップ。02 §2.4 / 03 §2.3）。
 */
export function buildApprovalMessage(
  character: CoachCharacter,
): CoachExplanationMessage {
  const text =
    character === "fubuki"
      ? "そうそう、その手だよ！ばっちりだねぇ。"
      : "そうそれ！やるじゃ〜ん！";
  return { text, emotion: EMOTION[character].praise };
}
