/**
 * Zig→TS 詰み木ワイヤ往復の実 WASM 統合テスト（#22）
 *
 * main.zig writeForcedWinTree のバイト出力を searchEngine（readSequenceWithTree）
 * が正しく ForcedWinNode へ復元できるか（フォーマット整合）を実 WASM で検証する。
 *
 * VCT の collect 探索は重い（depth でしか制限されない）ため、ノード制限で
 * 高速かつ同一バイト形式を通る Mise-VCF 経路（#18 局面）で往復を検証する。
 */

import { describe, expect, it } from "vitest";

import type { ForcedWinNode, ForcedWinDefense } from "@/types/review";

import { createBoardFromRecord, formatMove } from "@/logic/gameRecordParser";

import { loadWasmModule } from "./loader";
import { WasmSearchEngine } from "./searchEngine";

/** node から defenses[0] 連鎖を攻め始まり交互で平坦化 */
function spine(node: ForcedWinNode): string[] {
  const out: string[] = [];
  let cur: ForcedWinNode | undefined = node;
  while (cur) {
    out.push(formatMove(cur.attackerMove));
    const [d0]: (ForcedWinDefense | undefined)[] = cur.defenses;
    if (!d0) {
      break;
    }
    out.push(formatMove(d0.defenderMove));
    cur = d0.next;
  }
  return out;
}

describe("詰み木ワイヤ往復 (Mise-VCF 12 手目局面)", () => {
  // 以前は #18 の 43 手目局面（白 G6 → 黒 I4 → 白 VCF）を使っていたが、受け I4 で黒に五点 I3 が
  // できるので白の VCF は成立しない（2026-12-07 VCF の根で受ける側の五点を見るよう修正）。
  // Zig 側の分岐収集テスト（mise_vcf.zig）と同じ 12 手目局面に移した。
  it("木を復元でき、defenses[0]連鎖がsequenceに一致し代替三防御を分岐に持つ", async () => {
    const engine = new WasmSearchEngine(await loadWasmModule());
    const { board, nextColor } = createBoardFromRecord(
      "H8 I9 I7 G9 J8 H10 H6 K9 H7 H9 J9 I10",
    );
    expect(nextColor).toBe("black");

    const res = engine.findMiseVCFSequence(board, nextColor, 0, 5000, true);
    expect(res).not.toBeNull();
    const { tree } = res!;
    expect(tree).toBeTruthy();

    // ルート攻め手 = ミセ手 G7
    expect(formatMove(tree!.attackerMove)).toBe("G7");
    // defenses[0] 連鎖 == sequence（バイト往復の整合）
    expect(spine(tree!)).toEqual(res!.sequence.map(formatMove));
    // 代替三防御 F7 が root の分岐(defenses[1..])に存在
    const altDefenders = tree!.defenses
      .slice(1)
      .map((d) => formatMove(d.defenderMove));
    expect(altDefenders).toContain("F7");
  });
});
