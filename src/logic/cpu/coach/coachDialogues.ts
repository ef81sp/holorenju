/**
 * 指導対局モードの解説セリフテンプレート（カテゴリ × キャラ）
 *
 * docs/coach-mode/08-forced-win-only.md §4。
 *
 * セリフはコンポーネントに埋め込まず、ここに集約する。座標・詰み種別は
 * `CoachDialogueContext` として差し込む。用語は確立した連珠用語のみ
 * （四追い・追い詰め・ミセ手・四三…）。VCF/VCT 等の内部名や造語は出さない。
 *
 * 介入は詰みの見逃しだけなので、言うのは「どこに詰みがあったか」「どこで受ければ
 * 消せたか」まで。実手の良し悪しや、提示手が最善かどうかは語らない（評価は
 * 詰み探索だけで、それを言う根拠を持たない）。
 */

import type { EmotionId } from "@/types/character";
import type {
  CoachExplanationMessage,
  CoachInterventionCategory,
  CoachNori,
} from "@/types/coach";

/**
 * 解説対象のキャラクター。
 *
 * ボス指示（2026-08-02）: コーチはフブキ専用。みこは不要なので、みこ分岐は
 * すべて削除した（narration も指導役にはならないため対象外）。
 */
export type CoachCharacter = "fubuki";

/**
 * 指導のセリフの話し手。対局相手が誰でも、口調も、吹き出しの顔と名前もフブキにする
 * （ボス指示 2026-11-29。★・★★の相手はみこだが、指導のセリフだけフブキが話す）。
 */
export const COACH_SPEAKER: CoachCharacter = "fubuki";

interface CoachEmotionSet {
  think: EmotionId;
  present: EmotionId;
  approve: EmotionId;
}

/**
 * 感情 ID（`useCpuDialogue` の表情マップに合わせる）。
 * 指摘=思案系 / 提示=明るい系 / 承認=喜び系。
 */
const EMOTION: Record<CoachCharacter, CoachEmotionSet> = {
  fubuki: { think: 1, present: 19, approve: 26 },
};

/** 「詰みの流れ」ビューのボタン文言（セリフの案内と揃える）。 */
export const FLOW_VIEW_LABEL = "詰みの流れ";

/**
 * テンプレートに差し込む文脈（座標・種別はすべて整形済み文字列）。
 */
/** ノリ手のセリフに出す座標と形。 */
export interface CoachNoriCoords {
  blockCoord: string;
  replyCoord: string;
  shape: CoachNori["shape"];
}

export interface CoachDialogueContext {
  /** 提示手のユーザー向け座標（例: "H8"） */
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
   * 学べない。既定の表示では盤に手順を出さないので、セリフで示す。
   */
  threatCoords: string[];
  /** 両ミセの2標的座標（missedDoubleMise） */
  targetCoords: string[];
  /** 「詰みの流れ」ビューがあるか（ボタンの案内を言うか） */
  hasFlowView: boolean;
  /**
   * 相手が次の 1 手で五を作れるか（allowedLoss）。探索上は四追いの一種だが、
   * 「四追いを許す」では通じない（五の点が空いているだけ）ので言い分ける。
   */
  opponentFive: boolean;
  /**
   * 相手が次の 1 手で達四を作れるか（allowedLoss。相手の活三を止めていない）。
   * 初学者の一番多い失着なので、「活三が止まっていない」と形の名前で言う。
   */
  opponentOpenFour: boolean;
  /** 見逃した詰みが、自分の活三を伸ばす達四 1 手か（missedWin） */
  ownOpenFour: boolean;
  /**
   * 実手の四を止めた石が相手の四・活三になる（ノリ手）ときの座標（allowedLoss）。
   * このとき `CoachDialogueContext.threatLabel` は、受けた後に残る詰みの呼び方。
   */
  nori?: CoachNoriCoords;
}

/**
 * 相手の攻め手を示す一文（allowedLoss）。手が1つだけなら「追われる」は
 * 大げさなので、その1点を打たれる形で言う。
 */
function threatLine(threatCoords: string[], bestCoord: string): string {
  const [first, ...rest] = threatCoords;
  if (!first) {
    return "";
  }
  // 相手の攻め手が提示手と同じ1点だけなら、直後の「◯◯に受けておけば」と
  // 同じ座標を繰り返すだけになるので出さない。
  if (rest.length === 0 && first === bestCoord) {
    return "";
  }
  if (rest.length === 0) {
    return `このままだと${first}を打たれて受けが無いんだ。`;
  }
  const line = [first, ...rest].join("→");
  return `このままだと${line}と攻められて受けが無いんだ。`;
}

/** 両ミセの狙いを示す一文。標的点が 2 つ取れなければ座標を言わない。 */
function doubleMiseAim(targetCoords: string[]): string {
  const [first, second] = targetCoords;
  return first !== undefined && second !== undefined
    ? `${first}と${second}の両方を狙う手なんだ。`
    : "四三を 2 か所で狙う手なんだ。";
}

type DialogueBuilder = (
  ctx: CoachDialogueContext,
  emotion: CoachEmotionSet,
) => CoachExplanationMessage[];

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
  },
  // 「ここに詰みがあった」とだけ言う。実手も別の勝ち筋だった可能性を探索の
  // 上限で取りこぼしうるので、実手を悪いとは言わない（08 §3.1）。
  missedWin: {
    fubuki: (ctx, e) => [
      {
        text: ctx.ownOpenFour
          ? `ここは${ctx.bestCoord}に打てば、活三が達四になって勝ちだったんだ。`
          : `ここは${ctx.bestCoord}に打てば、${ctx.winTypeLabel}で勝ちがあったんだ。`,
        emotion: e.think,
      },
      {
        text: ctx.hasFlowView
          ? `相手はもう受けきれないよ。手順は「${FLOW_VIEW_LABEL}」で見られるからね。`
          : "相手はもう受けきれない形だよ。",
        emotion: e.present,
      },
    ],
  },
  allowedLoss: {
    fubuki: (ctx, e) => {
      if (ctx.nori) {
        const { blockCoord, replyCoord, shape } = ctx.nori;
        // 受けておく脅威が着手前にあったとは限らない（四を打たなければ済んだ）ので、
        // 「受けておけば」ではなく「〜なら避けられた」と言う。言い切るのは、検査で
        // 確かめた範囲（このノリ手が消えること）まで。
        const why: Record<CoachNori["shape"], string> = {
          four: `止めた石が相手の四になって、${replyCoord}で受けても${ctx.threatLabel}が残るんだ。`,
          "open-four": "止めた石が相手の止められない四になるんだ。",
          forbidden: `止めた石が相手の四になるけど、止める${replyCoord}は禁手で打てないんだ。`,
          three: `止めた石が相手の活三になって、どこで止めても${ctx.threatLabel}が残るんだ。`,
          "double-four": `止めた石で相手に四四の狙いができて、どう受けても${ctx.threatLabel}が残るんだ。`,
        };
        return [
          {
            text: `あっ、${ctx.playedCoord}の四は、${blockCoord}で止められるとノリ手になるよ。`,
            emotion: e.think,
          },
          {
            text: `${why[shape]}${ctx.bestCoord}なら、このノリ手は避けられたよ。`,
            emotion: e.present,
          },
        ];
      }
      if (ctx.opponentFive) {
        return [
          {
            text: `あっ、${ctx.playedCoord}だと相手の四が止まっていないよ。`,
            emotion: e.think,
          },
          {
            text: `${ctx.bestCoord}に打たれると五が並んで負けちゃうんだ。先にそこを止めよう。`,
            emotion: e.present,
          },
        ];
      }
      if (ctx.opponentOpenFour) {
        const [threat] = ctx.threatCoords;
        const where =
          threat === undefined || threat === ctx.bestCoord
            ? `${ctx.bestCoord}に打たれると達四になって、もう受けが無いんだ。先にそこを止めよう。`
            : `${threat}に打たれると達四になって、もう受けが無いんだ。${ctx.bestCoord}で止めておこう。`;
        return [
          {
            text: `あっ、${ctx.playedCoord}だと相手の活三が止まっていないよ。`,
            emotion: e.think,
          },
          { text: where, emotion: e.present },
        ];
      }
      return [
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
          // 言い切るのは、検査で確かめた範囲（この詰みが消えること）まで。その先の
          // 長い勝ちまでは読めないので、「消せた」「大丈夫」とは言わない（08 §6.8）。
          text: `${threatLine(ctx.threatCoords, ctx.bestCoord)}${ctx.bestCoord}に受けておけば、この${ctx.threatLabel}は防げたんだ。`,
          emotion: e.present,
        },
      ];
    },
  },
  missedDoubleMise: {
    fubuki: (ctx, e) => [
      {
        text: `${ctx.bestCoord}、見えてたかなぁ？`,
        emotion: e.think,
      },
      {
        text: `${doubleMiseAim(ctx.targetCoords)}片方受けられても、もう片方で四三が作れるよ。`,
        emotion: e.present,
      },
    ],
  },
};

/**
 * カテゴリ × キャラのセリフ列を生成する。先頭が導入、残りが既定ビューの本文。
 */
export function buildDialogueMessages(
  category: CoachInterventionCategory,
  character: CoachCharacter,
  ctx: CoachDialogueContext,
): CoachExplanationMessage[] {
  return BUILDERS[category][character](ctx, EMOTION[character]);
}

/**
 * 打ち直しで提示手を打ったときの承認セリフ（評価はスキップ。02 §2.4）。
 *
 * 手の良し悪しの称賛ではなく、打ち直しへの応答（称賛は廃止したが、これは残す。
 * ボス確定 2026-11-28）。
 */
export function buildApprovalMessage(
  character: CoachCharacter,
): CoachExplanationMessage {
  return {
    text: "そうそう、その手だよ！ばっちりだねぇ。",
    emotion: EMOTION[character].approve,
  };
}

/**
 * 「詰みの流れ」ビューのセリフ（missedWin / missedDoubleMise。盤の番号と対で読む）。
 */
export function buildFlowViewMessage(
  character: CoachCharacter,
  hasBranches = false,
): CoachExplanationMessage {
  return {
    // 受けが複数ある局面（追い詰め・両ミセ）は、右のパネルで受けを選べる。
    text: hasBranches
      ? "盤の番号の順に進むんだ。相手の受けは右で選べるよ。どう受けても勝ちだからね。"
      : "盤の番号の順に進むんだ。相手の色の石は受けの想定だよ。",
    emotion: EMOTION[character].present,
  };
}

function singleThreatText(
  coord: string,
  threatLabel: string,
  opponentFive: boolean,
  opponentOpenFour: boolean,
): string {
  if (opponentFive) {
    return `相手は${coord}に打てば五が並ぶんだ。`;
  }
  if (opponentOpenFour) {
    return `相手は${coord}に打てば達四になるんだ。両はしが空いた四は止められないよ。`;
  }
  return `相手は${coord}に打てば${threatLabel}が決まっちゃうんだ。`;
}

/**
 * 「相手の攻め」ビューのセリフ（allowedLoss。盤の番号と対で読む）。
 */
export function buildThreatViewMessage(
  character: CoachCharacter,
  threatLabel: string,
  threatCoords: string[],
  opponentFive = false,
  opponentOpenFour = false,
  nori?: CoachNoriCoords,
  hasBranches = false,
): CoachExplanationMessage {
  if (nori) {
    const text: Record<CoachNori["shape"], string> = {
      four: `1で四を止めた石が相手の四になるんだ。2で受けても、続けて${threatLabel}が決まるよ。`,
      "open-four":
        "1で四を止めた石が、相手の止められない四になるんだ。2で止めても3で五になるよ。",
      forbidden: `1で四を止めた石が相手の四になるんだ。止める${nori.replyCoord}は禁手だから、五を防げないよ。`,
      three: `1で四を止めた石が相手の活三になるんだ。2で止めても、続けて${threatLabel}が決まるよ。`,
      "double-four": `1で四を止めた石で、相手に四四の狙いができるんだ。2で受けても、続けて${threatLabel}が決まるよ。`,
    };
    return { text: text[nori.shape], emotion: EMOTION[character].think };
  }
  // 攻め手が1つだけなら「この番号の順に」は大げさ（番号が①しか無い）。
  // その1点を名指しで言う（2026-08-02 の実プレイ）。
  const [first] = threatCoords;
  if (threatCoords.length === 1 && first !== undefined) {
    return {
      text: singleThreatText(
        first,
        threatLabel,
        opponentFive,
        opponentOpenFour,
      ),
      emotion: EMOTION[character].think,
    };
  }
  return {
    text: hasBranches
      ? `相手は盤の番号の順に${threatLabel}で攻めてくるんだ。自分の受けは右で選べるよ。どう受けても決まっちゃうんだ。`
      : `相手は盤の番号の順に${threatLabel}で攻めてくるんだ。自分の色の石は受けの想定だよ。`,
    emotion: EMOTION[character].think,
  };
}

/**
 * 相手の詰みの手順に入ったときの知らせ（`coachMateNotice`）。対局は止めない。
 *
 * @param viewLabel 手順を見せるビューのボタン文言（見せる手順が無ければ null）
 * @param continued 前の手番でも知らせていたか（続きは短く言う。詰みの種類は
 *   手順の途中で変わる（追い詰め → 四追いなど）ので、続きでは言わない）
 */
export function buildMateNoticeLead(
  character: CoachCharacter,
  threatLabel: string,
  viewLabel: string | null,
  continued: boolean,
): CoachExplanationMessage {
  const where =
    viewLabel === null ? "" : `手順は「${viewLabel}」で見られるからね。`;
  return {
    text: continued
      ? `まだ相手の攻めが続いているよ。${where}`
      : `相手の${threatLabel}が決まる形に入っちゃったよ。もう受けが無いんだ。${where}`,
    emotion: EMOTION[character].think,
  };
}

/** 知らせの「相手の攻め」ビューのセリフ（盤の番号と対で読む）。 */
export function buildMateNoticeViewMessage(
  character: CoachCharacter,
  hasBranches: boolean,
): CoachExplanationMessage {
  const lead = "盤の番号の順に進むんだ。1は相手がいま打った手だよ。";
  return {
    text: hasBranches
      ? `${lead}自分の受けは右で選べるよ。どう受けても決まっちゃうんだ。`
      : `${lead}自分の色の石は受けの想定だよ。`,
    emotion: EMOTION[character].think,
  };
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
  return {
    text: `じゃあ${bestCoord}に打ってみようか。`,
    emotion: EMOTION[character].present,
  };
}

/**
 * 着手前のヒント（先読みが着手より先に終わり、自分の詰みが見つかったとき）。
 *
 * 「ある」とだけ言い、場所も手順も言わない（探すのはプレイヤー。ボス指示
 * 2026-11-29）。両ミセは詰みではないので言い分ける。
 */
export function buildWinHintMessage(
  character: CoachCharacter,
  isDoubleMise = false,
): CoachExplanationMessage {
  return {
    text: isDoubleMise ? "ここは両ミセがあるよ。" : "ここは詰みがあるよ。",
    emotion: EMOTION[character].present,
  };
}
