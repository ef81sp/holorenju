/**
 * セリフテンプレートのテスト（docs/coach-mode/08 §4）
 */

import { describe, expect, test } from "vitest";

import {
  buildApprovalMessage,
  buildDialogueMessages,
  buildFlowViewMessage,
  buildWinHintMessage,
  buildRedoGuideMessage,
  buildThreatViewMessage,
  type CoachDialogueContext,
} from "./coachDialogues";

function ctx(
  partial: Partial<CoachDialogueContext> = {},
): CoachDialogueContext {
  return {
    bestCoord: "G8",
    playedCoord: "C3",
    winTypeLabel: "四追い",
    threatLabel: "四追い",
    threatCoords: [],
    targetCoords: [],
    hasFlowView: false,
    opponentFive: false,
    opponentOpenFour: false,
    ownOpenFour: false,
    ...partial,
  };
}

/** 吹き出しに収まる長さの目安（3 行ぶん）。 */
const MAX_MESSAGE_LENGTH = 60;

describe("buildDialogueMessages", () => {
  test("五の見逃しは五の点を名指しする", () => {
    const [lead] = buildDialogueMessages("missedFive", "fubuki", ctx());
    expect(lead!.text).toContain("G8");
    expect(lead!.text).toContain("五");
  });

  test("詰みの見逃しは「どこから何で勝ちがあったか」を言う", () => {
    const [lead] = buildDialogueMessages(
      "missedWin",
      "fubuki",
      ctx({ winTypeLabel: "追い詰め" }),
    );
    expect(lead!.text).toBe("ここはG8に打てば、追い詰めで勝ちがあったんだ。");
  });

  test("相手の詰みを許した手は、実手と相手の詰みの種類を言う", () => {
    const [lead, detail] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({ threatCoords: ["G9", "K9"], bestCoord: "G9" }),
    );
    expect(lead!.text).toContain("C3");
    expect(lead!.text).toContain("四追い");
    expect(detail!.text).toBe(
      "このままだとG9→K9と攻められて受けが無いんだ。G9に受けておけば、この四追いは防げたんだ。",
    );
  });

  test("相手の攻め手が 1 つなら「打たれて」と言う", () => {
    const [, detail] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({ threatCoords: ["F3"], bestCoord: "G9" }),
    );
    expect(detail!.text).toContain("F3を打たれて受けが無い");
  });

  test("両ミセは 2 つの標的点を言う", () => {
    const [, detail] = buildDialogueMessages(
      "missedDoubleMise",
      "fubuki",
      ctx({ targetCoords: ["K8", "G8"] }),
    );
    expect(detail!.text).toContain("K8とG8");
    expect(detail!.text).toContain("四三");
  });

  test("どのセリフも吹き出しに収まる長さ", () => {
    const longest = ctx({
      bestCoord: "H10",
      playedCoord: "M12",
      winTypeLabel: "ミセ手からの四追い",
      threatLabel: "ミセ手からの四追い",
      threatCoords: ["H10", "G11", "F12"],
      targetCoords: ["K10", "G10"],
      hasFlowView: true,
    });
    for (const category of [
      "missedFive",
      "missedWin",
      "allowedLoss",
      "missedDoubleMise",
    ] as const) {
      for (const message of buildDialogueMessages(
        category,
        "fubuki",
        longest,
      )) {
        expect(message.text.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      }
    }
  });
});

describe("活三と達四（決め手 1 手の四を形の名前で言う）", () => {
  test("相手の活三を止めていないときは、活三と達四の言葉で言う", () => {
    const [lead, body] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({
        playedCoord: "O15",
        bestCoord: "G9",
        threatCoords: ["G9"],
        threatLabel: "達四",
        opponentOpenFour: true,
      }),
    );
    expect(lead?.text).toBe("あっ、O15だと相手の活三が止まっていないよ。");
    expect(body?.text).toBe(
      "G9に打たれると達四になって、もう受けが無いんだ。先にそこを止めよう。",
    );
  });

  test("相手の達四の点と受けの点が違うときは、両方を言う", () => {
    const [, body] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({ bestCoord: "K9", threatCoords: ["G9"], opponentOpenFour: true }),
    );
    expect(body?.text).toBe(
      "G9に打たれると達四になって、もう受けが無いんだ。K9で止めておこう。",
    );
  });

  test("自分の活三を伸ばさなかったときは、達四になったと言う", () => {
    const [lead] = buildDialogueMessages(
      "missedWin",
      "fubuki",
      ctx({ bestCoord: "G8", ownOpenFour: true }),
    );
    expect(lead?.text).toBe(
      "ここはG8に打てば、活三が達四になって勝ちだったんだ。",
    );
  });

  test("相手の攻めのビューも達四と言う", () => {
    expect(
      buildThreatViewMessage("fubuki", "達四", ["G9"], false, true).text,
    ).toContain("達四になるんだ");
  });
});

describe("ノリ手（自分の四を止めた石が相手の四になる）", () => {
  const nori = ctx({
    playedCoord: "F8",
    bestCoord: "H10",
    threatLabel: "四追い",
    nori: { blockCoord: "E8", replyCoord: "E4", shape: "four" },
  });

  test("導入は、実手の四と止める点を言い、ノリ手と呼ぶ", () => {
    const [lead] = buildDialogueMessages("allowedLoss", "fubuki", nori);
    expect(lead?.text).toBe("あっ、F8の四は、E8で止められるとノリ手になるよ。");
  });

  test("本文は、受けても詰みが残ることと、代わりの手を言う", () => {
    const [, body] = buildDialogueMessages("allowedLoss", "fubuki", nori);
    expect(body?.text).toBe(
      "止めた石が相手の四になって、E4で受けても四追いが残るんだ。H10なら、このノリ手は避けられたよ。",
    );
  });

  test("止めた石が止められない四（達四・四四）になるなら、そう言う", () => {
    const [, body] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({
        bestCoord: "H10",
        nori: { blockCoord: "E8", replyCoord: "E4", shape: "open-four" },
      }),
    );
    expect(body?.text).toBe(
      "止めた石が相手の止められない四になるんだ。H10なら、このノリ手は避けられたよ。",
    );
  });

  test("止めた石が活三になるなら、どこで止めても詰みが残ると言う", () => {
    const [, body] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({
        bestCoord: "H10",
        threatLabel: "四追い",
        nori: { blockCoord: "E8", replyCoord: "E4", shape: "three" },
      }),
    );
    expect(body?.text).toBe(
      "止めた石が相手の活三になって、どこで止めても四追いが残るんだ。H10なら、このノリ手は避けられたよ。",
    );
    expect(
      buildThreatViewMessage("fubuki", "四追い", ["E8", "G5"], false, false, {
        blockCoord: "E8",
        replyCoord: "E4",
        shape: "three",
      }).text,
    ).toBe(
      "1で四を止めた石が相手の活三になるんだ。2で止めても、続けて四追いが決まるよ。",
    );
  });

  test("止めた石で四四の狙いだけができるなら、活三とは言わない", () => {
    const [, body] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({
        bestCoord: "H10",
        threatLabel: "四追い",
        nori: { blockCoord: "E8", replyCoord: "E4", shape: "double-four" },
      }),
    );
    expect(body?.text).toBe(
      "止めた石で相手に四四の狙いができて、どう受けても四追いが残るんだ。H10なら、このノリ手は避けられたよ。",
    );
    expect(
      buildThreatViewMessage("fubuki", "四追い", ["E8", "G5"], false, false, {
        blockCoord: "E8",
        replyCoord: "E4",
        shape: "double-four",
      }).text,
    ).toBe(
      "1で四を止めた石で、相手に四四の狙いができるんだ。2で受けても、続けて四追いが決まるよ。",
    );
  });

  test("受ける点が禁手なら、禁手で止められないと言う", () => {
    const forbiddenNori = {
      blockCoord: "K9",
      replyCoord: "L9",
      shape: "forbidden" as const,
    };
    const [, body] = buildDialogueMessages(
      "allowedLoss",
      "fubuki",
      ctx({ bestCoord: "H10", nori: forbiddenNori }),
    );
    expect(body?.text).toBe(
      "止めた石が相手の四になるけど、止めるL9は禁手で打てないんだ。H10なら、このノリ手は避けられたよ。",
    );
    expect(
      buildThreatViewMessage(
        "fubuki",
        "四追い",
        ["K9"],
        false,
        false,
        forbiddenNori,
      ).text,
    ).toBe(
      "1で四を止めた石が相手の四になるんだ。止めるL9は禁手だから、五を防げないよ。",
    );
  });

  test("吹き出しに収まる長さ", () => {
    for (const shape of [
      "four",
      "three",
      "double-four",
      "forbidden",
    ] as const) {
      for (const message of buildDialogueMessages(
        "allowedLoss",
        "fubuki",
        ctx({
          playedCoord: "M12",
          bestCoord: "H10",
          threatLabel: "ミセ手からの四追い",
          nori: { blockCoord: "N11", replyCoord: "K14", shape },
        }),
      )) {
        expect(message.text.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      }
    }
  });

  test("相手の攻めのビューは、番号で止める手と受ける手を指す", () => {
    expect(
      buildThreatViewMessage("fubuki", "四追い", ["E8", "G5"], false, false, {
        blockCoord: "E8",
        replyCoord: "E4",
        shape: "four",
      }).text,
    ).toBe(
      "1で四を止めた石が相手の四になるんだ。2で受けても、続けて四追いが決まるよ。",
    );
    expect(
      buildThreatViewMessage("fubuki", "四追い", ["E8", "G5"], false, false, {
        blockCoord: "E8",
        replyCoord: "E4",
        shape: "open-four",
      }).text,
    ).toBe(
      "1で四を止めた石が、相手の止められない四になるんだ。2で止めても3で五になるよ。",
    );
  });
});

describe("ビューと打ち直しのセリフ", () => {
  test("詰みの流れは盤の番号と相手の受けを案内する", () => {
    const { text } = buildFlowViewMessage("fubuki");
    expect(text).toContain("番号");
    expect(text).toContain("受け");
  });

  test("詰みの流れは、受けが複数あるなら右で選べることを案内する", () => {
    expect(buildFlowViewMessage("fubuki", true).text).toContain("右で選べる");
    expect(buildFlowViewMessage("fubuki").text).not.toContain("右で選べる");
  });

  test("着手前のヒントは、詰みがあることだけを言う（場所は言わない）", () => {
    expect(buildWinHintMessage("fubuki").text).toBe("ここは詰みがあるよ。");
    expect(buildWinHintMessage("fubuki", true).text).toBe(
      "ここは両ミセがあるよ。",
    );
  });

  test("相手の攻めは、手が 1 つならその点を名指しする", () => {
    expect(buildThreatViewMessage("fubuki", "四四", ["F3"]).text).toBe(
      "相手はF3に打てば四四が決まっちゃうんだ。",
    );
    expect(
      buildThreatViewMessage("fubuki", "四追い", ["G9", "K9"]).text,
    ).toContain("番号の順");
  });

  test("打ち直しの案内は提示手の座標を言う", () => {
    expect(buildRedoGuideMessage("fubuki", "G8").text).toContain("G8");
  });

  test("打ち直しの承認は残す", () => {
    expect(buildApprovalMessage("fubuki").text).not.toBe("");
  });
});
