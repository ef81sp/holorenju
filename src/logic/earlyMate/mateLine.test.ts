import { describe, expect, it } from "vitest";

import type { Position } from "@/types/game";

import { formatMove, parseMove } from "@/logic/gameRecordParser";

import { advance, bakedLine, hintOf, type MateLine, replyOf } from "./mateLine";

const p = (move: string): Position => parseMove(move);
const moves = (line: MateLine): string[] =>
  "moves" in line ? line.moves.map(formatMove) : [];

const baked = bakedLine("J8 K8 G8 F8 K10");
const searched: MateLine = {
  source: "searched",
  moves: ["J8", "K8", "G8"].map(p),
};

describe("bakedLine", () => {
  it("焼き込んだ手順の文字列から作る", () => {
    expect(baked.source).toBe("baked");
    expect(moves(baked)).toEqual(["J8", "K8", "G8", "F8", "K10"]);
  });
});

describe("replyOf（CPU の受けを手順から取れるか）", () => {
  it("焼き込んだ手順の初手なら、手順の 2 手目", () => {
    expect(replyOf(baked, p("J8"))).toEqual(p("K8"));
  });

  it("焼き込んだ手順の初手でなければ null（CPU に聞く）", () => {
    expect(replyOf(baked, p("G8"))).toBeNull();
  });

  it("探した手順は、初手でも null（受けは CPU が決める）", () => {
    expect(replyOf(searched, p("J8"))).toBeNull();
  });

  it("手順の無い状態は null", () => {
    expect(replyOf({ source: "unknown" }, p("J8"))).toBeNull();
    expect(replyOf({ source: "none" }, p("J8"))).toBeNull();
  });
});

describe("advance（攻めと受けを打った後の手順）", () => {
  it("手順どおりに進めば、残りを同じ出所で持つ", () => {
    const next = advance(baked, p("J8"), p("K8"));
    expect(next.source).toBe("baked");
    expect(moves(next)).toEqual(["G8", "F8", "K10"]);
  });

  it("探した手順で、CPU の受けが手順の 2 手目と同じなら残りを使う", () => {
    const next = advance(searched, p("J8"), p("K8"));
    expect(next.source).toBe("searched");
    expect(moves(next)).toEqual(["G8"]);
  });

  it("CPU の受けが手順と違えば unknown（探し直す）", () => {
    expect(advance(searched, p("J8"), p("F8"))).toEqual({ source: "unknown" });
  });

  it("攻めが手順の初手でなければ unknown", () => {
    expect(advance(baked, p("G8"), p("K8"))).toEqual({ source: "unknown" });
  });

  it("探して無かった（none）も、次の着手で unknown に戻す", () => {
    expect(advance({ source: "none" }, p("J8"), p("K8"))).toEqual({
      source: "unknown",
    });
  });

  it("残りが無ければ unknown", () => {
    const short: MateLine = { source: "baked", moves: ["J8", "K8"].map(p) };
    expect(advance(short, p("J8"), p("K8"))).toEqual({ source: "unknown" });
  });
});

describe("hintOf", () => {
  it("手順の初手。手順が無ければ null", () => {
    expect(hintOf(baked)).toEqual(p("J8"));
    expect(hintOf(searched)).toEqual(p("J8"));
    expect(hintOf({ source: "none" })).toBeNull();
    expect(hintOf({ source: "unknown" })).toBeNull();
  });
});
