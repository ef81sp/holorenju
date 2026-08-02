/**
 * coachAttackFlow（攻めの流れの言語化）のテスト
 *
 * 形の判定は Zig/WASM（threatAdapter）に委ねているので wasm テスト扱い。
 */

import { beforeAll, describe, expect, test } from "vitest";

import type { BoardState, Position } from "@/types/game";

import { createBoardFromRecord } from "@/logic/gameRecordParser";

import { preloadThreatWasm } from "../wasm/threatAdapter";
import { describeAttackFlow } from "./coachAttackFlow";

/** 棋譜から盤面を作る（黒=奇数手、白=偶数手）。 */
function boardOf(record: string): BoardState {
  return createBoardFromRecord(record).board;
}

function pos(coord: string): Position {
  const col = coord.charCodeAt(0) - 65;
  const row = 15 - Number.parseInt(coord.slice(1), 10);
  return { row, col };
}

beforeAll(async () => {
  await preloadThreatWasm();
});

describe("describeAttackFlow", () => {
  test("活三から続く筋は自分の手を順に返す（形の無い手も手順に残す）", () => {
    // 黒 H8-I8 の二。J8 で三、その後さらに伸ばす筋を PV として与える。
    const board = boardOf("H8 A1 I8 A2");
    const flow = describeAttackFlow(
      board,
      [pos("J8"), pos("A3"), pos("K8")],
      "black",
    );
    expect(flow.map((s) => s.position)).toEqual([pos("J8"), pos("K8")]);
    expect(flow[0]?.shape).toBe("活三");
    // 相手の受け（A3）は攻め手として並べず、直前の自分の手の reply に付く。
    expect(flow.every((s) => s.position.col !== 0)).toBe(true);
    expect(flow[0]?.reply).toEqual(pos("A3"));
    // K8 は両端が空く四 = 達四（止め四なら流れを打ち切る）。
    expect(flow[1]?.shape).toBe("達四");
  });

  test("次の形につながる途中の四は「先手を取る手」として流れに残す", () => {
    // 黒 H8-I8（横）と B2-B3（縦）。PV: J8(活三) → 白 G8 受け →
    // K8（G8 白で五点が L8 だけの止め四）→ 白 L8 受け → B4(活三)。
    // 途中の四は受け（reply）を挟んで次の活三につながるため文脈ごと見せる。
    const board = boardOf("H8 N1 I8 L1 B2 N3 B3 L3");
    const flow = describeAttackFlow(
      board,
      [pos("J8"), pos("G8"), pos("K8"), pos("L8"), pos("B4")],
      "black",
    );
    expect(flow.map((s) => s.shape)).toEqual(["活三", "四", "活三"]);
    expect(flow[1]?.reply).toEqual(pos("L8"));
  });

  test("末尾の止め四は切る（受けられて終わり、意味を語れない）", () => {
    // 上と同じ盤で PV が止め四で終わる場合。最後の継続形（J8 の活三）より
    // 後ろを切ると1手だけ残る → 流れとして語らない（2026-08-02 ボス指摘）。
    const board = boardOf("H8 N1 I8 L1 B2 N3 B3 L3");
    const flow = describeAttackFlow(
      board,
      [pos("J8"), pos("G8"), pos("K8")],
      "black",
    );
    expect(flow).toEqual([]);
  });

  test("手が1つしかない筋は「流れ」として語らない", () => {
    const board = boardOf("H8 A1 I8 A2");
    expect(describeAttackFlow(board, [pos("J8")], "black")).toEqual([]);
  });

  test("四だけで終わる筋は語らない（受けられて終わるため）", () => {
    // 黒 H8-I8-J8 の三に対し、白が両端を押さえている＝四しか作れない形。
    const board = boardOf("H8 G8 I8 A1 J8 K8");
    const flow = describeAttackFlow(
      board,
      [pos("L8"), pos("A3"), pos("M8")],
      "black",
    );
    expect(flow).toEqual([]);
  });

  test("形が何も作れない筋は空", () => {
    const board = boardOf("H8 A1");
    expect(
      describeAttackFlow(board, [pos("O15"), pos("O14")], "black"),
    ).toEqual([]);
  });

  test("盤面を破壊しない", () => {
    const board = boardOf("H8 A1 I8 A2");
    const before = JSON.stringify(board);
    describeAttackFlow(board, [pos("J8"), pos("A3"), pos("K8")], "black");
    expect(JSON.stringify(board)).toBe(before);
  });

  test("PV が盤と食い違ったら（既に石がある点）そこで打ち切る", () => {
    const board = boardOf("H8 A1 I8 A2");
    // 2手目の A1 は既に白石 → そこで打ち切り、初手ぶんだけ残る。
    const flow = describeAttackFlow(
      board,
      [pos("J8"), pos("A1"), pos("K8")],
      "black",
    );
    // 打ち切りで手が1つ → 流れとして語らない。
    expect(flow).toEqual([]);
  });
});
