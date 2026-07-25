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
  WIN: "五", // 打てば五連（勝ち）
  FOUR_THREE: "四三", // 四と活三の複合（勝ちに直結）
  SOLO_F4: "達四", // 止められない四
  DOUBLE_FOUR_WHITE: "四四", // 白の四四（白に禁手はない）
  DOUBLE_THREE_WHITE: "三三", // 白の三三（白に禁手はない）
  SOLO_B4: "四", // 止め四。受けを強要する点であることは確実
  B4_F2: "四", // 止め四（＋活二）。四を作る点であることは確実
  SOLO_F3: "活三", // 両端の開いた三
  F3_F2: "活三", // 活三（＋活二）。活三を作る点であることは確実
  F3_B3: "活三", // 活三（＋止め三）。活三を作る点であることは確実
};
// DOUBLE_THREE_BLACK_RISK は黒の三三（禁手）で「作れる点」と言うと誤解を招くため
// 意図的に載せない。

/**
 * 用語のおおまかな強さ。同座標での「より強い/弱い」比較と、
 * 攻め（育つ点）と受け（消せる点）のどちらを主文にするかの判断に使う。
 */
const TERM_RANK: Record<string, number> = {
  五: 5,
  四三: 4,
  達四: 4,
  四四: 4,
  三三: 3,
  活三: 2,
  四: 2,
};

/** prospect カテゴリ正準名を連珠用語へ。語れないカテゴリは undefined。 */
export function prospectCategoryTerm(category: string): string | undefined {
  return PROSPECT_CATEGORY_TERM[category];
}

/** 連珠用語のおおまかな強さ（未知の用語は最弱扱い）。 */
export function prospectTermRank(term: string): number {
  return TERM_RANK[term] ?? 1;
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
  /**
   * 相手の攻め手の座標列（allowedLoss。受け手は含まない）。
   *
   * 「四追いを許す」とだけ言われても、どこから追われるのかが分からないと
   * 学べない。盤に番号を振ると「自分が打つ手」と混同するためセリフで示す。
   */
  threatCoords: string[];
  /** 両ミセの2標的座標（missedDoubleMise） */
  targetCoords: string[];
  /** 最善手からの予想手順の座標列（betterMove） */
  pvCoords: string[];
  /** スコア差（語調の強弱に使う） */
  scoreDiff: number;
  /** 詰み手順を盤に出したか（missedWin） */
  hasSequence: boolean;
  /** 敗着の手数表示（lostPosition。1始まりの「N手目」） */
  losingMoveNumber: number;
  /** 最善手で育つ自色の高カテゴリ点（betterMove の prospect 深掘り） */
  prospectGains?: ProspectMention[];
  /** 最善手が消せる相手の高カテゴリ点（betterMove の prospect 深掘り） */
  prospectRemovals?: ProspectMention[];
  /**
   * 受け（相手の点を消す）を主文にするか。
   *
   * 相手の五・四を止める必須の受けを「自分の活三が育つ」と攻めの言葉で説明すると
   * 手の意味を取り違えさせるため、消せる点のほうが強いときは受けを先に語る。
   */
  prospectDefenseFirst?: boolean;
}

/** 「四三（K10）」のような用語+座標の連結。 */
function mentionText(m: ProspectMention): string {
  return `${m.term}（${m.coord}）`;
}

/**
 * 受けの言い回し。消す点が提示手そのものなら座標の重複を避ける。
 */
function removalText(m: ProspectMention, bestCoord: string): string {
  return m.coord === bestCoord ? `相手の${m.term}` : `相手の${mentionText(m)}`;
}

/**
 * 相手の攻め手を示す一文（allowedLoss）。手が1つだけなら「追われる」は
 * 大げさなので、その1点を打たれる形で言う。
 */
function threatLine(threatCoords: string[], character: CoachCharacter): string {
  const [first, ...rest] = threatCoords;
  if (!first) {
    return "";
  }
  if (rest.length === 0) {
    return character === "fubuki"
      ? `${first}に打たれると受けが無くなるんだよ。`
      : `${first}を打たれたらもう止まらないよ！`;
  }
  const line = [first, ...rest].join("→");
  return character === "fubuki"
    ? `このあと ${line} と攻められると受けが無くなるんだよ。`
    : `${line} って攻められたらもう止まらないんだよ！`;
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
  // 探索を待たずに判定する「五の見逃し」。一番わかりやすい勝ち逃しなので
  // 理屈をこねず、そこに打てば勝ちだったことだけを伝える。
  missedFive: {
    fubuki: (ctx, e) => [
      {
        text: `あっ、${ctx.bestCoord}だよ！そこに打てば五が並んで勝ちだったんだ。`,
        emotion: e.think,
      },
      {
        text: `${ctx.playedCoord}に打つ前に、自分の石が4つ並んでいないか見てみてね。`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `${ctx.bestCoord}！そこに打ってれば五で勝ちだったのに〜！`,
        emotion: e.think,
      },
      {
        text: `${ctx.playedCoord}の前に、自分の4つ並びを探すのだ！`,
        emotion: e.present,
      },
    ],
  },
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
        // 「の筋」を足さない: threatLabel 側が既に「禁手を突く筋」のような
        // 筋を含む語を持つため（"…筋の筋" になる）。
        text: `あっ、その${ctx.playedCoord}だと、相手に${ctx.threatLabel}を許しちゃうよ。`,
        emotion: e.think,
      },
      {
        text: `${threatLine(ctx.threatCoords, "fubuki")}${ctx.bestCoord}に受けておけば、その筋をちゃんと消せたんだ。`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `まって！${ctx.playedCoord}は危ないよ、相手の${ctx.threatLabel}が決まっちゃう！`,
        emotion: e.think,
      },
      {
        text: `${threatLine(ctx.threatCoords, "miko")}${ctx.bestCoord}で受けとけば大丈夫だったのに〜。`,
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
        if (removals[0] && (ctx.prospectDefenseFirst || gains.length === 0)) {
          detail += `${ctx.bestCoord}なら、${removalText(removals[0], ctx.bestCoord)}を止められるんだ。今の手だとそこを許しちゃうよ。`;
          if (gains.length > 0) {
            detail += `そのうえで${gains.map(mentionText).join("と")}も狙えるんだよ。`;
          }
        } else {
          detail += `${ctx.bestCoord}なら${gains.map(mentionText).join("と")}を狙える点が育つんだ。今の手だとそこまで作れていないよ。`;
          if (removals[0]) {
            detail += `それに、${removalText(removals[0], ctx.bestCoord)}も消せるんだ。`;
          }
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
        if (removals[0] && (ctx.prospectDefenseFirst || gains.length === 0)) {
          detail += `${ctx.bestCoord}なら${removalText(removals[0], ctx.bestCoord)}を止められるんだよ！今の手だと許しちゃうんだ。`;
          if (gains.length > 0) {
            detail += `そのうえ${gains.map(mentionText).join("と")}まで狙えちゃう！`;
          }
        } else {
          detail += `${ctx.bestCoord}なら${gains.map(mentionText).join("と")}が作れる点が伸びるんだよ！今の手だとそこがまだなんだ。`;
          if (removals[0]) {
            detail += `しかも${removalText(removals[0], ctx.bestCoord)}まで消せちゃう！`;
          }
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
  // 着手前から敗勢が確定した局面（05）。負けを告げるだけで終わらせず、
  // どこが分かれ目だったかと、そこで打つべきだった手をセットで示す。
  lostPosition: {
    fubuki: (ctx, e) => [
      {
        text: "うーん、この形はもう受けが無いんだ…。",
        emotion: e.think,
      },
      {
        text: `${ctx.losingMoveNumber}手目の${ctx.playedCoord}が分かれ目だったよ。あそこで${ctx.bestCoord}に打っていればまだ戦えたんだ。そこまで戻ってみる？`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: "あー…これ、もう受けが無いのだ…",
        emotion: e.think,
      },
      {
        text: `${ctx.losingMoveNumber}手目の${ctx.playedCoord}が分かれ目だったよ！${ctx.bestCoord}に打ってれば違ったのに〜。そこまで戻る？`,
        emotion: e.present,
      },
    ],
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

/**
 * 「打ち直す」を選んだ直後のガイドセリフ（02 §2.5）。
 *
 * 打ち直しで盤が戻ると解説の吹き出しもマークも消えるため、提示手を覚えて
 * いないと打ち直せない。提示手の座標を再掲して盤上マークと対にする。
 */
export function buildRedoGuideMessage(
  character: CoachCharacter,
  bestCoord: string,
): CoachExplanationMessage {
  const text =
    character === "fubuki"
      ? `じゃあ${bestCoord}に打ってみようか。`
      : `それじゃ${bestCoord}にどうぞ！`;
  return { text, emotion: EMOTION[character].present };
}
