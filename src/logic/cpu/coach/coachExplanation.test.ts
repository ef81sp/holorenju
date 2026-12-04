/**
 * 解説生成のテスト（docs/coach-mode/08 §4）
 *
 * 既定ビューは提示手のマークと要点だけ。詰みの手順は「詰みの流れ」「相手の攻め」の
 * ビューに分かれ、要求されたときだけ仮石で盤に出る。
 */

import { describe, expect, test } from "vitest";

import type { CoachIntervention } from "@/types/coach";
import type { ForcedWinNode } from "@/types/review";

import { parseMove } from "@/logic/gameRecordParser";

import {
  BEST_MOVE_MARK_LABEL,
  buildExplanation,
  buildRedoGuideMarks,
} from "./coachExplanation";
import { COACH_GLOSSARY } from "./coachGlossary";

const p = parseMove;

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

function missedWin(
  partial: Partial<CoachIntervention> = {},
): CoachIntervention {
  return {
    category: "missedWin",
    bestMove: p("G8"),
    playedMove: p("C3"),
    forcedWinType: "vcf",
    forcedWinTree: tree("G8", "F8", "K8"),
    ...partial,
  };
}

function allowedLoss(
  partial: Partial<CoachIntervention> = {},
): CoachIntervention {
  return {
    category: "allowedLoss",
    bestMove: p("G9"),
    playedMove: p("C3"),
    opponentThreat: "vcf",
    opponentThreatSequence: ["G9", "F9", "K9"].map((m) => p(m)),
    ...partial,
  };
}

function textsOf(intervention: CoachIntervention): string[] {
  const explanation = buildExplanation(intervention, "fubuki");
  return [
    explanation.lead.text,
    ...explanation.views.flatMap((v) => v.messages.map((m) => m.text)),
  ];
}

describe("buildExplanation: 既定ビュー", () => {
  test("提示手に「ここ！」、実手に×を付け、仮石は出さない", () => {
    const [view] = buildExplanation(missedWin(), "fubuki").views;
    expect(view!.id).toBe("aim");
    expect(view!.stones).toBeUndefined();
    expect(view!.marks).toEqual([
      { positions: [p("G8")], markType: "circle", label: BEST_MOVE_MARK_LABEL },
      { positions: [p("C3")], markType: "cross" },
    ]);
  });

  test("両ミセは四三ができる 2 点に A・B を付ける", () => {
    const [view] = buildExplanation(
      {
        category: "missedDoubleMise",
        bestMove: p("I6"),
        playedMove: p("C3"),
        doubleMiseTargets: [p("K8"), p("G8"), p("A1")],
      },
      "fubuki",
    ).views;
    expect(view!.marks.slice(2)).toEqual([
      { positions: [p("K8")], markType: "circle", label: "A" },
      { positions: [p("G8")], markType: "circle", label: "B" },
    ]);
  });

  test("本文は 2 メッセージ以内（要点だけ言い、流れはボタンに任せる）", () => {
    const interventions: CoachIntervention[] = [
      { category: "missedFive", bestMove: p("G8"), playedMove: p("C3") },
      missedWin(),
      allowedLoss(),
      {
        category: "missedDoubleMise",
        bestMove: p("I6"),
        playedMove: p("C3"),
        doubleMiseTargets: [p("K8"), p("G8")],
      },
    ];
    for (const intervention of interventions) {
      const { lead, views } = buildExplanation(intervention, "fubuki");
      expect(lead.text).not.toBe("");
      expect(views[0]!.messages.length).toBeGreaterThanOrEqual(1);
      expect(views[0]!.messages.length).toBeLessThanOrEqual(2);
    }
  });
});

describe("buildExplanation: 詰みの流れ（要求時）", () => {
  test("missedWin は詰み木の本線を番号つきの仮石で見せる（自分=奇数、相手=偶数）", () => {
    const { views } = buildExplanation(missedWin(), "fubuki", {
      playerColor: "white",
    });
    const flow = views.find((v) => v.id === "flow");
    expect(flow?.label).toBe("詰みの流れ");
    expect(flow?.stones).toEqual([
      { position: p("G8"), color: "white", label: "1" },
      { position: p("F8"), color: "black", label: "2" },
      { position: p("K8"), color: "white", label: "3" },
    ]);
    // 着手前の局面からの手順なので、実手の石は外して見せる（×も付けない）。
    expect(flow?.marks).toEqual([]);
    expect(flow?.hiddenStone).toEqual(p("C3"));
  });

  test("流れのビューは詰み木を持つ（相手の受けを選んで手順をたどるため）", () => {
    const intervention = missedWin();
    const flow = buildExplanation(intervention, "fubuki", {
      playerColor: "white",
    }).views.find((v) => v.id === "flow");
    expect(flow?.flowTree).toEqual({
      tree: intervention.forcedWinTree,
      firstColor: "white",
    });
  });

  test("流れがあるときは既定ビューのセリフがボタンを案内する", () => {
    const [view] = buildExplanation(missedWin(), "fubuki").views;
    expect(view!.messages.map((m) => m.text).join("")).toContain("詰みの流れ");
  });

  test("詰み木が無ければ流れのビューを作らず、案内もしない", () => {
    const { views } = buildExplanation(
      missedWin({ forcedWinTree: undefined }),
      "fubuki",
    );
    expect(views.map((v) => v.id)).toEqual(["aim"]);
    expect(views[0]!.messages.map((m) => m.text).join("")).not.toContain(
      "詰みの流れ",
    );
  });

  test("手順が 1 手だけなら流れのビューを作らない", () => {
    const { views } = buildExplanation(
      missedWin({ forcedWinTree: tree("G8") }),
      "fubuki",
    );
    expect(views.map((v) => v.id)).toEqual(["aim"]);
  });

  test("両ミセも詰み木があれば流れを見せる", () => {
    const { views } = buildExplanation(
      {
        category: "missedDoubleMise",
        bestMove: p("I6"),
        playedMove: p("C3"),
        doubleMiseTargets: [p("K8"), p("G8")],
        forcedWinTree: tree("I6", "K8", "G8"),
      },
      "fubuki",
    );
    expect(views.map((v) => v.id)).toEqual(["aim", "flow"]);
  });

  test("詰みの種類を連珠用語で言う", () => {
    expect(textsOf(missedWin({ forcedWinType: "vcf" })).join("")).toContain(
      "四追い",
    );
    expect(textsOf(missedWin({ forcedWinType: "vct" })).join("")).toContain(
      "追い詰め",
    );
  });

  test("実手を悪いとは言わない（実手の座標を出さない）", () => {
    expect(textsOf(missedWin()).join("")).not.toContain("C3");
  });
});

describe("buildExplanation: 相手の攻め（要求時）", () => {
  test("allowedLoss は相手の攻めと自分の受けを番号つきの仮石で見せる", () => {
    const { views } = buildExplanation(allowedLoss(), "fubuki", {
      playerColor: "black",
    });
    expect(views.map((v) => v.id)).toEqual(["aim", "threat"]);
    expect(views[1]!.stones).toEqual([
      { position: p("G9"), color: "white", label: "1" },
      { position: p("F9"), color: "black", label: "2" },
      { position: p("K9"), color: "white", label: "3" },
    ]);
  });

  test("既定ビューは脅威 → 受けの順で語る", () => {
    const { text } = buildExplanation(allowedLoss(), "fubuki").views[0]!
      .messages[0]!;
    expect(text.indexOf("G9→K9")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("G9→K9")).toBeLessThan(text.indexOf("受けておけば"));
  });

  test("仮石は手順を最後まで見せ、セリフの座標は攻め手 3 つまでに絞る", () => {
    const sequence = ["G9", "F9", "K9", "L9", "G10", "F10", "G11"].map((m) =>
      p(m),
    );
    const { views } = buildExplanation(
      allowedLoss({ opponentThreatSequence: sequence }),
      "fubuki",
    );
    expect(views[1]!.stones).toHaveLength(7);
    const { text } = views[0]!.messages[0]!;
    expect(text).toContain("G9→K9→G10と攻められて");
    expect(text).not.toContain("G11");
  });

  test("相手の詰み手順が無ければビューを作らない", () => {
    const { views } = buildExplanation(
      allowedLoss({ opponentThreatSequence: undefined }),
      "fubuki",
    );
    expect(views.map((v) => v.id)).toEqual(["aim"]);
  });

  test("相手の攻め手が提示手と同じ 1 点だけなら、座標を繰り返さない", () => {
    const { text } = buildExplanation(
      allowedLoss({ opponentThreatSequence: [p("G9")] }),
      "fubuki",
    ).views[0]!.messages[0]!;
    expect(text).toBe("G9に受けておけば、この止められない四は防げたんだ。");
  });
});

describe("buildExplanation: ノリ手", () => {
  // 実手 C3 の四を G9 で止められ、その石が四になる。F9 で受けても K9→G10 で詰む。
  const nori = allowedLoss({
    bestMove: p("H10"),
    opponentThreat: "vcf",
    opponentThreatSequence: ["G9", "F9", "K9", "L9", "G10"].map((m) => p(m)),
    opponentNori: { block: p("G9"), reply: p("F9"), shape: "four" },
  });

  test("セリフは止める点・受ける点・残る詰みの種類を言う", () => {
    const { lead, views } = buildExplanation(nori, "fubuki");
    expect(lead.text).toContain("G9で止められるとノリ手");
    expect(views[0]!.label).toBe("代わりの手");
    expect(views[0]!.messages[0]!.text).toBe(
      "止めた石が相手の四になって、F9で受けても四追いが残るんだ。H10なら、このノリ手は避けられたよ。",
    );
  });

  test("残る詰みの呼び方は、止める手と受ける手を除いた手順で決める", () => {
    const { views } = buildExplanation(
      allowedLoss({
        bestMove: p("H10"),
        opponentThreat: "vcf",
        opponentThreatSequence: ["G9", "F9", "K9"].map((m) => p(m)),
        opponentNori: { block: p("G9"), reply: p("F9"), shape: "four" },
      }),
      "fubuki",
    );
    expect(views[0]!.messages[0]!.text).toContain("止められない四が残る");
  });

  test("相手の攻めは、止める手を 1 番にして最後まで番号つきの仮石で見せる", () => {
    const { views } = buildExplanation(nori, "fubuki", {
      playerColor: "black",
    });
    expect(views.map((v) => v.id)).toEqual(["aim", "threat"]);
    expect(views[1]!.stones).toEqual([
      { position: p("G9"), color: "white", label: "1" },
      { position: p("F9"), color: "black", label: "2" },
      { position: p("K9"), color: "white", label: "3" },
      { position: p("L9"), color: "black", label: "4" },
      { position: p("G10"), color: "white", label: "5" },
    ]);
    expect(views[1]!.messages[0]!.text).toContain("1で四を止めた石");
  });

  test("ノリ手は用語パネルで説明できる", () => {
    expect(COACH_GLOSSARY["ノリ手"]).toBeDefined();
  });
});

describe("buildExplanation: 呼び方を事実に合わせる", () => {
  test("相手の五の点は「四追い」と呼ばず、四が止まっていないと言う", () => {
    const texts = textsOf(
      allowedLoss({
        bestMove: p("G3"),
        opponentThreatSequence: [p("G3")],
        opponentImmediateFive: true,
      }),
    ).join("");
    expect(texts).not.toContain("四追い");
    expect(texts).toContain("四が止まっていない");
    expect(texts).toContain("五");
  });

  test("相手の決め手が 1 手だけ（達四・四四）なら「止められない四」と呼ぶ", () => {
    const texts = textsOf(
      allowedLoss({ opponentThreatSequence: [p("I10")] }),
    ).join("");
    expect(texts).not.toContain("四追い");
    expect(texts).toContain("止められない四");
  });

  test("自分の達四 1 手の勝ちも「四追い」と呼ばない", () => {
    const texts = textsOf(missedWin({ forcedWinTree: tree("G8") })).join("");
    expect(texts).not.toContain("四追い");
    expect(texts).toContain("止められない四");
  });

  test("四三（四三 → 受け → 達四の 3 手）は「止められない四」と呼ばない", () => {
    const texts = textsOf(
      missedWin({ forcedWinTree: tree("H8", "I8", "H11") }),
    ).join("");
    expect(texts).not.toContain("止められない四");
    expect(texts).toContain("四追い");
  });

  test("四を重ねて追う手順は「四追い」と呼ぶ", () => {
    const texts = textsOf(
      missedWin({ forcedWinTree: tree("G8", "F8", "K8", "L8", "K7") }),
    ).join("");
    expect(texts).toContain("四追い");
  });

  test("両ミセの標的点が 2 つ取れなくても文が崩れない", () => {
    const texts = textsOf({
      category: "missedDoubleMise",
      bestMove: p("I6"),
      playedMove: p("C3"),
      doubleMiseTargets: [p("K8")],
    }).join("");
    expect(texts).not.toContain("との");
    expect(texts).toContain("四三");
  });
});

describe("buildExplanation: 用語", () => {
  test("内部名（VCF/VCT）を出さない", () => {
    const all = [
      ...textsOf(missedWin({ forcedWinType: "vct" })),
      ...textsOf(missedWin({ forcedWinType: "mise-vcf" })),
      ...textsOf(allowedLoss({ opponentThreat: "forbidden-trap" })),
    ].join("");
    expect(all).not.toMatch(/VCF|VCT|vcf|vct/);
  });

  test("詰みの種類の用語は用語パネルで説明できる", () => {
    expect(COACH_GLOSSARY["四追い"]).toBeDefined();
    expect(COACH_GLOSSARY["追い詰め"]).toBeDefined();
    expect(COACH_GLOSSARY["両ミセ"]).toBeDefined();
  });
});

describe("buildRedoGuideMarks", () => {
  test("提示手に「ここ！」を付ける", () => {
    expect(buildRedoGuideMarks(p("G8"))).toEqual([
      { positions: [p("G8")], markType: "circle", label: BEST_MOVE_MARK_LABEL },
    ]);
  });
});

describe("buildExplanation: 相手の攻めの分岐（追い詰め）", () => {
  // 攻め G9 に受けが 2 つ: F9 → K9 で決まる ／ K9 → F9 で決まる。
  const branchingTree: ForcedWinNode = {
    attackerMove: p("G9"),
    defenses: [
      {
        defenderMove: p("F9"),
        next: { attackerMove: p("K9"), defenses: [] },
      },
      {
        defenderMove: p("K9"),
        next: { attackerMove: p("F9"), defenses: [] },
      },
    ],
  };
  const withTree = (): CoachIntervention =>
    allowedLoss({ opponentThreat: "vct", opponentThreatTree: branchingTree });

  test("詰み木があれば、相手の攻めのビューで自分の受けを選べる", () => {
    const threat = buildExplanation(withTree(), "fubuki", {
      playerColor: "black",
    }).views[1]!;
    expect(threat.flowTree).toEqual({
      tree: branchingTree,
      firstColor: "white",
    });
    expect(threat.messages[0]!.text).toContain("受けは右で選べる");
  });

  test("受けが 1 通りだけの木なら、選べるとは言わない", () => {
    const single: ForcedWinNode = {
      attackerMove: p("G9"),
      defenses: [branchingTree.defenses[0]!],
    };
    const threat = buildExplanation(
      allowedLoss({ opponentThreat: "vct", opponentThreatTree: single }),
      "fubuki",
    ).views[1]!;
    expect(threat.messages[0]!.text).not.toContain("選べる");
  });

  test("ノリ手の手順には木を使わない（先頭の 2 手が木に無い）", () => {
    const threat = buildExplanation(
      allowedLoss({
        opponentThreat: "vct",
        opponentThreatTree: branchingTree,
        opponentNori: { block: p("G9"), reply: p("F9"), shape: "three" },
      }),
      "fubuki",
    ).views[1]!;
    expect(threat.flowTree).toBeUndefined();
  });
});
