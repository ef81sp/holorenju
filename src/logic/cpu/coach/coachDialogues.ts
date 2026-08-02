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
import type { ForcedWinType } from "@/types/review";

import type { CoachPraise } from "./coachPraise";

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

/** 詰み種別 → 連珠用語（称賛セリフ用。coachExplanation の WIN_TYPE_LABEL と対） */
const WIN_TYPE_TERM: Record<ForcedWinType, string> = {
  vcf: "四追い",
  vct: "追い詰め",
  "mise-vcf": "ミセ手からの四追い",
  "forbidden-trap": "禁手を突く筋",
  "double-mise": "両ミセ",
};

/** scoreDiff がこの値以上なら「ぐっと良い」強めの語調にする（mistake 級） */
const STRONG_DIFF = 400;

/**
 * prospect 空点カテゴリの正準名 → 連珠用語（docs/coach-mode/04 §3.2）。
 *
 * **確信を持って言語化できるカテゴリだけ**を載せる。ここに無いカテゴリは
 * 解説で沈黙する（無理な言語化をしない。00 §4.4 の用語規約）。正準名の SSoT は
 * `prospect.zig` の `categoryNameSlice`。
 *
 * 攻め（自分が育てる点）と受け（相手に許さない点）で語れる範囲が違う。
 * 相手に止められて終わる形は「狙える」と言ってはいけない一方、相手がそれを
 * 打ってくる筋は止める価値があるため、2つのテーブルに分ける。
 */

/**
 * 受け（相手の点を消す）として語れるカテゴリ。相手が打ってきたら受けを
 * 強いられる形・負ける形をすべて含む。
 */
const DEFENSIVE_CATEGORY_TERM: Record<string, string> = {
  WIN: "五", // 打たれたら五連（負け）
  FOUR_THREE: "四三", // 四と活三の複合（勝ちに直結）
  SOLO_F4: "達四", // 止められない四
  DOUBLE_FOUR_WHITE: "四四", // 白の四四（白に禁手はない）
  DOUBLE_THREE_WHITE: "三三", // 白の三三（白に禁手はない）
  SOLO_B4: "四", // 止め四。受けを強要される
  B4_F2: "四", // 止め四（＋活二）
  SOLO_F3: "活三", // 両端の開いた三
  F3_F2: "活三", // 活三（＋活二）
  F3_B3: "活三", // 活三（＋止め三）
};

/**
 * 攻め（自分が育てる点）として語れるカテゴリ。
 *
 * **単独の四・五は攻めとして語らない**。連珠では単独の四は相手が受けて終わり
 * （引き分けの四を引いて相手の見逃しを待つのは初心者の手）で、攻めが続くのは
 * 四三・達四・四四か、その布石になる活三だから。受け側のテーブルには残す
 * （相手に四を打たれれば受けを強いられるのは事実）。
 */
const OFFENSIVE_CATEGORY_TERM: Record<string, string> = {
  FOUR_THREE: "四三", // 四と活三の複合（受けきれない＝勝ち）
  // SOLO_F4（達四点）は載せない: 達四点は自分の活三が立っている間だけ存在し、
  // 相手は当然その活三を受けるので「達四を狙える」は相手の見逃し頼み
  // （単独の四と同じ構図。2026-08-02 ボス指摘: G8 の説明が「F8とJ8の達四を
  // 狙える」になっていた。語るべきは活三そのもの＝attackFlow/PV 側が担う）。
  DOUBLE_FOUR_WHITE: "四四", // 片方を止めてももう片方で五
  DOUBLE_THREE_WHITE: "三三", // 白の三三（攻めが続く）
  SOLO_F3: "活三", // 受けさせながら四三を狙える
  F3_F2: "活三",
  F3_B3: "活三",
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

/**
 * prospect カテゴリ正準名を連珠用語へ。語れないカテゴリは undefined。
 *
 * @param role 攻め（自分が育てる点）か受け（相手に許さない点）か。
 */
export function prospectCategoryTerm(
  category: string,
  role: "offense" | "defense",
): string | undefined {
  const table =
    role === "offense" ? OFFENSIVE_CATEGORY_TERM : DEFENSIVE_CATEGORY_TERM;
  return table[category];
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
  /** 最善手からの攻めの流れ（座標 + 作る形。betterMove） */
  attackFlow: { coord: string; shape: string | null }[];
  /** スコア差（語調の強弱に使う） */
  scoreDiff: number;
  /** 詰み手順を盤に出したか（missedWin） */
  hasSequence: boolean;
  /** 敗着の手番を特定できたか（lostPosition。false なら断定なしの告知だけ） */
  hasLosingMove: boolean;
  /** 敗着の手数表示（lostPosition。1始まりの「N手目」） */
  losingMoveNumber: number;
  /** 敗着の実手が最善手とほぼ同等だったか（lostPosition。断定を避ける） */
  losingMoveNearBest: boolean;
  /** 敗着がコーチの挙げた狙い点だったか（lostPosition。狙いを認めつつ順番を正す） */
  losingMoveWasSuggested: boolean;
  /** 実手が直前の解説で「狙える」と名指しした点か（betterMove の導入に一言添える） */
  playedWasSuggested: boolean;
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

/**
 * 言及点の文字列化。
 *
 * 吹き出しは 3 行しか入らないので詰める。同じ用語が並ぶときは
 * 「F11とJ7の活三」とまとめる（「活三（F11）と活三（J7）」より 7 文字短い）。
 */
function mentionsText(mentions: ProspectMention[]): string {
  const [first, ...rest] = mentions;
  if (!first) {
    return "";
  }
  if (rest.every((m) => m.term === first.term)) {
    return `${mentions.map((m) => m.coord).join("と")}の${first.term}`;
  }
  return mentions.map((m) => `${m.coord}の${m.term}`).join("と");
}

/**
 * 受けの言い回し。消す点が提示手そのものなら座標の重複を避ける。
 */
function removalText(m: ProspectMention, bestCoord: string): string {
  return m.coord === bestCoord
    ? `相手の${m.term}`
    : `相手の${m.coord}の${m.term}`;
}

/** 攻めの流れビューの書き出し（受け想定が無い場合）。 */
function startingLeadText(character: CoachCharacter): string {
  return character === "fubuki"
    ? "この番号の順に打つと、"
    : "この番号の順に打てば";
}

/**
 * 攻めの流れを示す一文（betterMove）。
 *
 * 「G11で活三、そこからF8→H9と攻めが続くんだ」のように、最初の1手は形を
 * 名指しし、以降は座標だけ連ねる（吹き出しに 2〜3 行しか入らないため）。
 */
export function attackFlowText(
  flow: { coord: string; shape: string | null }[],
  character: CoachCharacter,
  hasReplies = false,
): string {
  // 座標は盤の番号で追ってもらい、セリフでは形の並びだけを語る。
  const shapes = flow
    .map((step) => step.shape)
    .filter((shape): shape is string => shape !== null);
  if (shapes.length === 0) {
    return "";
  }
  // 連続する同じ形だけ畳む（全体の Set だと 活三→四→活三 が「活三→四」に
  // なり、流れの終着が変わって見える。2026-08-02 の実プレイ）。
  const collapsed = shapes.filter((s, i) => i === 0 || s !== shapes[i - 1]);
  const chain = collapsed.join("→");
  // 仮石表示（相手の受けも番号に含む）のときは「番号の順に打つと」が
  // 相手の番号まで自分が打つように読めるため「この流れで」に変える。
  const lead = hasReplies ? "この流れで" : startingLeadText(character);
  if (shapes.length === 1) {
    return character === "fubuki"
      ? `${lead}${chain}が作れるんだ。`
      : `${lead}${chain}が作れるのだ！`;
  }
  // 形が1種類しか出ないのに「活三と攻めが続く」では日本語が繋がらないので、
  // 作りながら続ける言い回しにする（2026-08-02 の実プレイ）。
  if (collapsed.length === 1) {
    return character === "fubuki"
      ? `${lead}${chain}を作りながら攻めが続くんだ。`
      : `${lead}${chain}を作りながら攻め続けられるのだ！`;
  }
  return character === "fubuki"
    ? `${lead}${chain}と攻めが続くんだ。`
    : `${lead}${chain}って攻め続けられるのだ！`;
}

/**
 * 相手の攻め手を示す一文（allowedLoss）。手が1つだけなら「追われる」は
 * 大げさなので、その1点を打たれる形で言う。
 */
function threatLine(
  threatCoords: string[],
  character: CoachCharacter,
  bestCoord: string,
): string {
  const [first, ...rest] = threatCoords;
  if (!first) {
    return "";
  }
  // 相手の攻め手が提示手と同じ1点だけなら、直前の「◯◯に受けておけば」と
  // 同じ座標を繰り返すだけになるので出さない。
  if (rest.length === 0 && first === bestCoord) {
    return "";
  }
  if (rest.length === 0) {
    return character === "fubuki"
      ? `このままだと${first}を打たれて受けが無いんだ。`
      : `このままだと${first}を打たれて止まらないよ！`;
  }
  const line = [first, ...rest].join("→");
  return character === "fubuki"
    ? `このままだと${line}と攻められて受けが無いんだ。`
    : `このままだと${line}って攻められたら止まらないよ！`;
}

/** lostPosition の本文を選ぶ。優先順: 敗着不明 → 最善同等 → 挙げた狙い点 → 断定。 */
function lostPositionDetail(
  ctx: CoachDialogueContext,
  variants: {
    unknown: string;
    nearBest: string;
    suggested: string;
    blame: string;
  },
): string {
  if (!ctx.hasLosingMove) {
    return variants.unknown;
  }
  if (ctx.losingMoveNearBest) {
    return variants.nearBest;
  }
  return ctx.losingMoveWasSuggested ? variants.suggested : variants.blame;
}

/**
 * betterMove の導入文を選ぶ。優先順: 直前に狙いとして挙げた点への一言 →
 * 点差バンド（強/弱）。
 */
function betterMoveLead(
  ctx: CoachDialogueContext,
  variants: { suggested: string; strong: string; weak: string },
): string {
  if (ctx.playedWasSuggested) {
    return variants.suggested;
  }
  return ctx.scoreDiff >= STRONG_DIFF ? variants.strong : variants.weak;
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
        text: "打つ前に、自分の石が4つ並んでいないか見てみてね。",
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `${ctx.bestCoord}！そこに打ってれば五で勝ちだったのに〜！`,
        emotion: e.think,
      },
      {
        text: "打つ前に自分の4つ並びを探すのだ！",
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
          "盤の番号が手順だよ。",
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
          "盤の番号どおりに打てば受けられないよ！",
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
        text: `あっ、${ctx.playedCoord}だと相手に${ctx.threatLabel}を許しちゃうよ。`,
        emotion: e.think,
      },
      {
        // 脅威（このままだとどう負けるか）→ 受け（どこで消せたか）の順で語る。
        // 逆順だと「J9に受けておけば消せた。F9を打たれると受けが無い」のように
        // 受けた後でも負けると読めてしまう（2026-08-02 の実プレイ）。
        text: `${threatLine(ctx.threatCoords, "fubuki", ctx.bestCoord)}${ctx.bestCoord}に受けておけば消せたんだ。`,
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: `まって！${ctx.playedCoord}は相手の${ctx.threatLabel}が決まっちゃう！`,
        emotion: e.think,
      },
      {
        text: `${threatLine(ctx.threatCoords, "miko", ctx.bestCoord)}${ctx.bestCoord}で受けとけば大丈夫だったのに〜。`,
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
        text: `${ctx.targetCoords[0] ?? ""}と${ctx.targetCoords[1] ?? ""}の両方を狙う手なんだ。片方受けられても、もう片方で四三が作れるよ。`,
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
      // 直前の解説で「狙える」と挙げた点なら、黙って否定せず一言添える
      // （相手の応手で事情が変わったことを伝える）。
      const lead = betterMoveLead(ctx, {
        suggested: `さっき狙いに挙げた${ctx.playedCoord}だけど、この形では${ctx.bestCoord}が先だったんだ。`,
        strong: `ここは${ctx.playedCoord}より${ctx.bestCoord}がぐっと良かったねぇ。`,
        weak: `${ctx.playedCoord}も悪くないけど、${ctx.bestCoord}のほうが形が良いよ。`,
      });
      const messages: CoachExplanationMessage[] = [
        { text: lead, emotion: e.think },
      ];
      // 優先: prospect 内訳の深掘り → PV → lead のみ。
      const gains = ctx.prospectGains ?? [];
      const removals = ctx.prospectRemovals ?? [];
      if (gains.length > 0 || removals.length > 0) {
        let detail = "";
        if (removals[0] && (ctx.prospectDefenseFirst || gains.length === 0)) {
          detail += `${ctx.bestCoord}なら${removalText(removals[0], ctx.bestCoord)}を止められるんだ。`;
          if (gains.length > 0) {
            detail += `そのうえで${mentionsText(gains)}も狙えるよ。`;
          }
        } else {
          detail += `${ctx.bestCoord}なら${mentionsText(gains)}を狙えるんだ。`;
          if (removals[0]) {
            detail += `${removalText(removals[0], ctx.bestCoord)}も消せるよ。`;
          }
        }
        messages.push({ text: detail, emotion: e.present });
      } else if (ctx.pvCoords.length > 0) {
        // 結びの強さは導入（ぐっと良かった/形が良い）のバンドと揃える。
        // pvCoords は自分の手だけ（相手の受けは含まない）。
        messages.push({
          text:
            ctx.scoreDiff >= STRONG_DIFF
              ? `この後 ${ctx.pvCoords.join("→")} と打っていくと、はっきり打ちやすくなるんだ。`
              : `この後 ${ctx.pvCoords.join("→")} と打っていくと、少し打ちやすくなるんだ。`,
          emotion: e.present,
        });
      }
      return messages;
    },
    miko: (ctx, e) => {
      const lead = betterMoveLead(ctx, {
        suggested: `${ctx.playedCoord}はさっき言ったけど、この形だと${ctx.bestCoord}が先なのだ！`,
        strong: `${ctx.bestCoord}のほうがずーっと良かったよ！`,
        weak: `${ctx.bestCoord}のほうがちょっと形がいいかな〜。`,
      });
      const messages: CoachExplanationMessage[] = [
        { text: lead, emotion: e.think },
      ];
      const gains = ctx.prospectGains ?? [];
      const removals = ctx.prospectRemovals ?? [];
      if (gains.length > 0 || removals.length > 0) {
        let detail = "";
        if (removals[0] && (ctx.prospectDefenseFirst || gains.length === 0)) {
          detail += `${ctx.bestCoord}なら${removalText(removals[0], ctx.bestCoord)}を止められるんだよ！`;
          if (gains.length > 0) {
            detail += `そのうえ${mentionsText(gains)}まで狙えちゃう！`;
          }
        } else {
          detail += `${ctx.bestCoord}なら${mentionsText(gains)}が作れるんだよ！`;
          if (removals[0]) {
            detail += `しかも${removalText(removals[0], ctx.bestCoord)}まで消せちゃう！`;
          }
        }
        messages.push({ text: detail, emotion: e.present });
      } else if (ctx.pvCoords.length > 0) {
        messages.push({
          text:
            ctx.scoreDiff >= STRONG_DIFF
              ? `${ctx.pvCoords.join("→")} って続けば、ぐーんと良くなるのだ！`
              : `${ctx.pvCoords.join("→")} って続けば、みこ的にはいい感じ！`,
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
        // 実手が最善とほぼ同等（着手時は指摘していない）なら「分かれ目」と
        // 断定せず、戻って別の手を試す提案にする（コーチ自身が同等と扱った手を
        // 後から敗着扱いすると矛盾する。2026-08-02 の実プレイ）。
        // 敗着を特定できないとき（全手番で最善どおり等）は断定なしの告知だけ。
        text: lostPositionDetail(ctx, {
          unknown:
            "どこか一手のせいというより、少しずつ差が開いちゃったんだ。ここからは最後までやってみよう。",
          nearBest: `${ctx.losingMoveNumber}手目の頃はまだ戦えたんだ。そこまで戻って、今度は${ctx.bestCoord}を試してみる？`,
          suggested: `${ctx.losingMoveNumber}手目の${ctx.playedCoord}、狙いは悪くないんだけど${ctx.bestCoord}が先だったんだ。そこまで戻ってみる？`,
          blame: `${ctx.losingMoveNumber}手目の${ctx.playedCoord}が分かれ目。${ctx.bestCoord}に打っていれば戦えたんだ。そこまで戻ってみる？`,
        }),
        emotion: e.present,
      },
    ],
    miko: (ctx, e) => [
      {
        text: "あー…これ、もう受けが無いのだ…",
        emotion: e.think,
      },
      {
        text: lostPositionDetail(ctx, {
          unknown:
            "一手のミスっていうより、じわじわ差が付いちゃったのだ…最後までやるのだ！",
          nearBest: `${ctx.losingMoveNumber}手目まで戻って、今度は${ctx.bestCoord}を試してみるのだ！`,
          suggested: `${ctx.losingMoveNumber}手目の${ctx.playedCoord}、狙いは良かったけど${ctx.bestCoord}が先だったのだ！そこまで戻る？`,
          blame: `${ctx.losingMoveNumber}手目の${ctx.playedCoord}が分かれ目！${ctx.bestCoord}なら違ったのに〜。そこまで戻る？`,
        }),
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
 * 「相手の攻め」ビューのセリフ（allowedLoss。盤の番号と対で読む）。
 */
export function buildThreatViewMessage(
  character: CoachCharacter,
  threatLabel: string,
  threatCoords: string[],
): CoachExplanationMessage {
  // 攻め手が1つだけなら「この番号の順に」は大げさ（番号が①しか無い）。
  // その1点を名指しで言う（2026-08-02 の実プレイ）。
  const [first] = threatCoords;
  if (threatCoords.length === 1 && first !== undefined) {
    const text =
      character === "fubuki"
        ? `相手は${first}に打てば${threatLabel}が決まっちゃうんだ。`
        : `相手は${first}で${threatLabel}が決まっちゃうのだ！`;
    return { text, emotion: EMOTION[character].think };
  }
  const text =
    character === "fubuki"
      ? `相手はこの番号の順に${threatLabel}で攻めてくるんだ。`
      : `相手はこの番号どおりに${threatLabel}で攻めてくるのだ！`;
  return { text, emotion: EMOTION[character].think };
}

/**
 * 「攻めの流れ」ビューのセリフ（betterMove。盤の番号と対で読む）。
 */
export function buildFlowViewMessages(
  character: CoachCharacter,
  flow: { coord: string; shape: string | null }[],
  hasReplies = false,
): CoachExplanationMessage[] {
  const body = attackFlowText(flow, character, hasReplies);
  // 盤の仮石（相手の受けの想定を相手色の石で表示）の説明。自分の手だけだと
  // 白の応手を無視した計画に見える（2026-08-02 ボス指摘）。
  const noteByCharacter =
    character === "fubuki"
      ? "盤の番号の順に進む想定だよ。相手の石は受けだね。"
      : "盤の番号の順に進む想定なのだ！相手の石は受けだよ！";
  const note = hasReplies ? noteByCharacter : "";
  const messages: CoachExplanationMessage[] = [
    { text: `${note}${body}`, emotion: EMOTION[character].present },
  ];
  // 途中に四を含む流れは、四の意味（先手を取って次の形につなぐ）を補足する
  // （「この四の意味が見いだせない」2026-08-02 ボス指摘）。
  if (flow.some((step) => step.shape === "四")) {
    messages.push({
      text:
        character === "fubuki"
          ? "途中の四は、受けさせて先手を取る手だよ。"
          : "途中の四は先手を取る手なのだ！",
      emotion: EMOTION[character].present,
    });
  }
  return messages;
}

/**
 * 好手を打てたときの称賛セリフ（`coachPraise.decidePraise` の結果に対応）。
 *
 * 指摘と違って選択肢は出さず、CPU が応手するまでの短い間に見せるだけなので
 * 1文で切る。
 */
export function buildPraiseMessage(
  character: CoachCharacter,
  praise: CoachPraise,
): CoachExplanationMessage {
  if (praise.kind === "forcedWin") {
    const label = WIN_TYPE_TERM[praise.winType];
    const text =
      character === "fubuki"
        ? `いいねぇ、${label}に入ったよ！`
        : `それ！${label}が決まるのだ！`;
    return { text, emotion: EMOTION[character].praise };
  }
  const text =
    character === "fubuki" ? "うん、いい手だねぇ。" : "おお、ナイスなのだ！";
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
