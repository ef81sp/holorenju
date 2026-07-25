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
    // 相手の受け（A3）は攻め手として並べない。
    expect(flow.every((s) => s.position.col !== 0)).toBe(true);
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
