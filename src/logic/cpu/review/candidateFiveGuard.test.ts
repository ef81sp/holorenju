/**
 * checkCandidateForcedLoss の即五ガードのテスト
 *
 * 2026-08-02 の実プレイで発生: 相手の五点（J13）が残る局面で、カウンター四を
 * 作る候補手（E10）が「自分に四があるので相手は脅威を実行できない」という
 * L1ガードにより安全扱いされ、コーチが受けとして提示 → 打った直後に相手が
 * 五で勝った。五は四に優先するため、相手の即五はL1ガードより先に判定する。
 *
 * ここで検証する分岐は探索（WASM）に到達する前に返るため、エンジンには
 * 呼ばれたら失敗する stub を渡して決定的にテストする。
 */

import { describe, expect, test } from "vitest";

import type { BoardState } from "@/types/game";

import { BOARD_SIZE } from "@/constants/board";

import type { WasmSearchEngine } from "../wasm/searchEngine";

import { checkCandidateForcedLoss } from "./forcedLossCheck";

function emptyBoard(): BoardState {
  return Array.from({ length: BOARD_SIZE }, (): (null | "black" | "white")[] =>
    Array.from({ length: BOARD_SIZE }, (): null => null),
  );
}

/** この分岐では探索に到達しないことも同時に検証する stub。 */
const stubEngine = new Proxy(
  {},
  {
    get(): never {
      throw new Error("WASM エンジンは呼ばれない想定");
    },
  },
) as WasmSearchEngine;

describe("checkCandidateForcedLoss の即五ガード", () => {
  test("相手に即五が残る候補手は、自分の四（カウンター四）があっても負け", () => {
    const board = emptyBoard();
    // 相手（白）: A1-D1 の四。E1 が五点。
    board[0]![0] = "white";
    board[0]![1] = "white";
    board[0]![2] = "white";
    board[0]![3] = "white";
    // 自分（黒）: B5-B7 の三。候補手 B8 で四になるが、五点 E1 は消せない。
    board[4]![1] = "black";
    board[5]![1] = "black";
    board[6]![1] = "black";

    const loss = checkCandidateForcedLoss(
      board,
      { row: 7, col: 1 }, // B8（黒の四を作るだけの手）
      "black",
      "white",
      7,
      stubEngine,
    );
    expect(loss).toEqual({ type: "vcf", sequence: [{ row: 0, col: 4 }] });
    // 仮配置が復元されている
    expect(board[7]![1]).toBeNull();
  });

  test("候補手自体が五なら勝ち（相手の五点が残っていても安全扱い）", () => {
    const board = emptyBoard();
    // 相手（白）: A1-D1 の四（E1 が五点）。
    board[0]![0] = "white";
    board[0]![1] = "white";
    board[0]![2] = "white";
    board[0]![3] = "white";
    // 自分（黒）: B5-B8 の四。候補手 B9 で五が完成し、その時点で勝ち。
    board[4]![1] = "black";
    board[5]![1] = "black";
    board[6]![1] = "black";
    board[7]![1] = "black";

    const loss = checkCandidateForcedLoss(
      board,
      { row: 8, col: 1 }, // B9（黒の五）
      "black",
      "white",
      8,
      stubEngine,
    );
    expect(loss).toBeUndefined();
  });

  // 「相手に即五が無ければ従来どおりL1ガード」の分岐は detectOpponentThreats
  // （WASM必須）に到達するため、ここ（純unit）では検証しない。既存の
  // wasm テスト群（forcedLoss*.wasm.test.ts）が実局面でカバーしている。
});
