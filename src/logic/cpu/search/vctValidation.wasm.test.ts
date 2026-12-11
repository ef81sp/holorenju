/**
 * `blockThreatContinues` / `opponentBlocksThreePursuit` の回帰テスト（issue #117 / #118）
 *
 * カウンター四をブロックした石が三しか作らないとき、受け手には受ける義務がない。
 * 受け手が活三/ミセ手/VCF を持つなら、その三では追えない（＝VCT 手順は崩壊する）。
 * Zig 側 `vct.zig` の同名関数と同じ意味論（二重実装）。
 */

import { beforeAll, describe, expect, it } from "vitest";

import { parseInitialBoard } from "@/logic/boardParser";
import { createBoardFromRecord, parseMove } from "@/logic/gameRecordParser";

import { BOARD_ISSUE_140 } from "../review/vctBlockFiveFixture";
import { BOARD_ISSUE_146 } from "../review/vctBlockForbiddenFixture";
import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import {
  hasFourThreeAvailable,
  hasOpenThree,
  preloadThreatWasm,
} from "../wasm/threatAdapter";
import {
  checkDefenseCounterThreat,
  counterFourBlock,
  fourDefenseBlock,
  getFourDefensePosition,
} from "./threatPatterns";
import {
  blockThreatContinues,
  classifyBlock,
  opponentBlocksThreePursuit,
  validateVCTSequence,
} from "./vctValidation";

/**
 * issue #117 の再現局面のブロック直後（白 (3,7) 四 → 黒 (3,8) カウンター四 → 白 (3,12) ブロック）
 *
 * 白 (3,12) は縦（列12）と斜めの活三を作るだけで四ではない。
 * 黒は行10に活三を持つため、黒は白の三を無視して達四を作れる。
 */
const BOARD_AFTER_BLOCK = [
  "---------------",
  "---------------",
  "---------------",
  "---xooooxxxxo--",
  "-----------oo--",
  "----------o-o--",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
  "----xxx--------",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
];

/** 上と同じだが黒の活三（行10）が無い局面 */
const BOARD_AFTER_BLOCK_NO_THREE = BOARD_AFTER_BLOCK.map((line, row) =>
  row === 10 ? "---------------" : line,
);

beforeAll(async () => {
  await preloadThreatWasm();
  await preloadForbiddenWasm();
});

describe("blockThreatContinues（issue #117）", () => {
  it("ブロック石が三しか作らず受け手が活三を持つ場合は継続不可", () => {
    const board = parseInitialBoard(BOARD_AFTER_BLOCK);
    const blockThreat = checkDefenseCounterThreat(board, 3, 12, "white");
    expect(blockThreat).toBe("three");
    expect(blockThreatContinues(blockThreat, board, "black")).toBe(false);
  });

  it("受け手に活三/ミセ手が無ければ三のブロックでも継続可", () => {
    const board = parseInitialBoard(BOARD_AFTER_BLOCK_NO_THREE);
    const blockThreat = checkDefenseCounterThreat(board, 3, 12, "white");
    expect(blockThreat).toBe("three");
    expect(blockThreatContinues(blockThreat, board, "black")).toBe(true);
  });

  it("ブロック石が四なら受けは強制なので追加チェック不要（受け手の活三と無関係に継続可）", () => {
    const board = parseInitialBoard(BOARD_AFTER_BLOCK);
    expect(blockThreatContinues("four", board, "black")).toBe(true);
    expect(blockThreatContinues("win", board, "black")).toBe(true);
  });

  it("ブロック石が脅威を作らなければ継続不可", () => {
    const board = parseInitialBoard(BOARD_AFTER_BLOCK);
    expect(blockThreatContinues("none", board, "black")).toBe(false);
  });
});

/**
 * issue #118 の再現局面（受けは白）。白は活三もミセ手も持たないが (1,4) が四四で VCF を持つ。
 * Zig 探索側はノード深さ <= 1 でしか VCF を見ないが、本検証は線形リプレイなので
 * 深さゲート無しで全局面の相手 VCF まで見る。
 */
const BOARD_OPPONENT_VCF_ONLY = [
  "---------------",
  "xooo-----------",
  "----o----------",
  "----o----------",
  "----o----------",
  "----x----------",
  "---------------",
  "-------xx------",
  "-----x-----x---",
  "----x-------x--",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
];

describe("opponentBlocksThreePursuit（issue #116 / #118）", () => {
  it("相手が活三もミセ手も持たなくても VCF を持つなら三では追えない", () => {
    const board = parseInitialBoard(BOARD_OPPONENT_VCF_ONLY);
    expect(hasOpenThree(board, "white")).toBe(false);
    expect(hasFourThreeAvailable(board, "white")).toBe(false);
    expect(opponentBlocksThreePursuit(board, "white")).toBe(true);
  });

  it("相手に活三・ミセ手・VCF のいずれも無ければ三で追える", () => {
    const board = parseInitialBoard(BOARD_AFTER_BLOCK_NO_THREE);
    expect(opponentBlocksThreePursuit(board, "black")).toBe(false);
  });
});

/**
 * issue #140: 黒 (7,7)（列7の止め四 + 行7の活三）→ 白 (7,8)（活三の受け兼カウンター四）
 * → 黒 (8,7)（カウンター四のブロック。同時に列7の五連＝その場で勝ち）。
 *
 * 注: このテストに判別力は無い（修正前も緑）。修正前もループが末尾に達して有効を返すため。
 * 「五連の後ろを検証し続けない」という意味論の固定用で、判別テストは Zig 側と
 * `review/vctBlockFive.wasm.test.ts` にある。
 */
describe("validateVCTSequence: ブロック石が五連なら手順はそこで確定（issue #140）", () => {
  it("五連になるブロックで終わる手順は有効", () => {
    const board = parseInitialBoard(BOARD_ISSUE_140);
    const sequence = [
      { row: 7, col: 7 },
      { row: 7, col: 8 },
      { row: 8, col: 7 },
    ];
    expect(validateVCTSequence(board, "black", sequence)).toBe(true);
  });
});

/**
 * issue #145: ブロック後の 3 分岐（Zig `classifyBlock` と 1 対 1）
 *
 * 同じブロック点 (6,9) が、攻め手 (7,8) の有無で continue_search / stop に分かれる
 * （(7,8) が斜めの四を完成させるので (6,9) が四三 → 四四の禁手になる）。
 */
const BOARD_146_BEFORE_ATTACK = BOARD_ISSUE_146.map((line, row) =>
  row === 7 ? "----oxxx-o-----" : line,
);
const BOARD_146_AFTER_ATTACK = BOARD_ISSUE_146.map((line, row) =>
  row === 7 ? "----oxxxxo-----" : line,
);
/** issue #140 の局面で 黒 (7,7)（四三）→ 白 (7,8)（カウンター四）まで進めたもの */
const BOARD_140_BEFORE_BLOCK = BOARD_ISSUE_140.map((line, row) =>
  row === 7 ? "-----xxxo------" : line,
);

describe("classifyBlock（issue #145）", () => {
  it("ブロック点が合法で四を作るなら continue_search（盤面は復元される）", () => {
    const board = parseInitialBoard(BOARD_146_BEFORE_ATTACK);
    expect(classifyBlock(board, { row: 6, col: 9 }, "black")).toBe(
      "continue_search",
    );
    expect(board[6]?.[9]).toBeNull();
  });

  it("ブロック点が黒の禁手なら stop（issue #146）", () => {
    const board = parseInitialBoard(BOARD_146_AFTER_ATTACK);
    expect(classifyBlock(board, { row: 6, col: 9 }, "black")).toBe("stop");
    expect(board[6]?.[9]).toBeNull();
  });

  it("ブロック石が五連なら win_now（issue #140）", () => {
    const board = parseInitialBoard(BOARD_140_BEFORE_BLOCK);
    expect(classifyBlock(board, { row: 8, col: 7 }, "black")).toBe("win_now");
  });
});

/**
 * issue #146: 黒 (7,8)（行7の止め四）→ 白 (7,9)（受け兼カウンター四）
 * → 黒 (6,9)（カウンター四のブロック。ただし行6の四と斜めの四で**四四の禁手**）。
 *
 * ブロック点に打てない以上この手順は成立しない。修正前は禁手を見ずにブロック石を
 * 置き、`blockThreat === "four"` で継続扱いにして有効を返していた（＝判別力あり）。
 */
describe("validateVCTSequence: ブロック点が黒の禁手なら手順は無効（issue #146）", () => {
  it("四四の禁手点でブロックする手順は無効", () => {
    const board = parseInitialBoard(BOARD_ISSUE_146);
    const sequence = [
      { row: 7, col: 8 },
      { row: 7, col: 9 },
      { row: 6, col: 9 },
    ];
    expect(validateVCTSequence(board, "black", sequence)).toBe(false);
  });
});

/**
 * 序盤即詰み問題（旧問 18）の局面。黒 G6 で G 列が三、白 G9 は三を止めつつ
 * E9 F9 G9 _ I9 の四。黒は H9 で止めるしかなく、H9 は E6 _ G8 H9 の三を作る。
 * ところが白 C9 の四を黒が D9 で止めると、三の四の点 F7 が四四の禁手になり、
 * 黒の三は消える（白に詰みがある。Rapfi: 白の 13 手）。Zig 側にも同じ局面のテストがある。
 */
describe("classifyBlock: 止めた石の三が反撃の四で消えるなら stop", () => {
  it("止めた後に禁手で三が消える筋は stop（盤面は復元される）", () => {
    const { board } = createBoardFromRecord(
      "H8 I9 I8 H7 G7 I6 E5 F9 G8 J8 E8 F8 E6 E9 G6 G9",
    );
    const before = JSON.stringify(board);
    expect(classifyBlock(board, parseMove("H9"), "black")).toBe("stop");
    expect(JSON.stringify(board)).toBe(before);
  });

  it("その手順（G6 G9 H9 …）は無効", () => {
    const { board } = createBoardFromRecord(
      "H8 I9 I8 H7 G7 I6 E5 F9 G8 J8 E8 F8 E6 E9",
    );
    const sequence = ["G6", "G9", "H9", "I10", "F7"].map(parseMove);
    expect(validateVCTSequence(board, "black", sequence)).toBe(false);
  });
});

describe("classifyBlock: 止めた石の三の生死", () => {
  it("止めた石の三がはじめから禁手で死んでいるなら stop", () => {
    // 白 C9・黒 D9 を先に置いた局面（F7 は黒の四四の禁手。白 G9 の四の止めは H9）
    const { board } = createBoardFromRecord(
      "H8 I9 I8 H7 G7 I6 E5 F9 G8 J8 E8 F8 E6 E9 G6 G9",
    );
    const c9 = parseMove("C9");
    const d9 = parseMove("D9");
    board[c9.row]![c9.col] = "white";
    board[d9.row]![d9.col] = "black";
    expect(classifyBlock(board, parseMove("H9"), "black")).toBe("stop");
  });

  it("止めた石の三が生きていて反撃の四でも消えないなら continue_search（白の攻め）", () => {
    // issue #117 の局面から黒の活三を除き、白の止め (3,12) を打つ前の局面
    const board = parseInitialBoard(
      BOARD_AFTER_BLOCK_NO_THREE.map((line, row) =>
        row === 3 ? `${line.slice(0, 12)}-${line.slice(13)}` : line,
      ),
    );
    expect(classifyBlock(board, { row: 3, col: 12 }, "white")).toBe(
      "continue_search",
    );
  });
});

/**
 * 受けの石で相手に活三ができた後、攻め手の三がその活三を止める手順（Zig `checkSequenceBreaksByCF` と同じ意味論）
 *
 * 黒 (6,8) の四 → 白 (7,8) で止めると白の活三 (7,6)(7,7)(7,8) ができる。
 * 黒 (7,5) は白の三の端を止めつつ縦の三 (5,5)(6,5)(7,5) を作る＝白の脅威は消える。
 */
const BOARD_BLOCKING_THREE = [
  "---------------",
  "---------------",
  "--------o------",
  "--------x------",
  "--------x------",
  "-----x--x------",
  "-----x---------",
  "------oo-------",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
  "---------------",
];

describe("validateVCTSequence: 相手の活三を止める三", () => {
  it("受けでできた相手の活三を止める三は手順を崩さない", () => {
    const board = parseInitialBoard(BOARD_BLOCKING_THREE);
    const sequence = [
      { row: 6, col: 8 },
      { row: 7, col: 8 },
      { row: 7, col: 5 },
    ];
    expect(validateVCTSequence(board, "black", sequence)).toBe(true);
  });

  it("相手の活三を止めない三は手順を崩す", () => {
    const board = parseInitialBoard(BOARD_BLOCKING_THREE);
    const sequence = [
      { row: 6, col: 8 },
      { row: 7, col: 8 },
      { row: 4, col: 5 },
    ];
    expect(validateVCTSequence(board, "black", sequence)).toBe(false);
  });
});

// 黒 F6（三）に白 G9 が四四（D9 E9 F9 G9 と G7 G8 G9 G10）。Zig 側 vct.zig の
// 「反撃の四: 四四は 1 手では止められない」と同じ局面。
const DOUBLE_FOUR_RECORD =
  "I9 G8 F8 G7 H8 I7 F7 F9 G6 D9 H7 E9 C9 G10 H6 H5 F6 G9";

describe("counterFourBlock: 四四は 1 手では止められない", () => {
  it("四を止める点は 1 つ返るが、五点が 2 つあるので止められない", () => {
    const { board } = createBoardFromRecord(DOUBLE_FOUR_RECORD);
    const g9 = parseMove("G9");
    expect(g9).not.toBeNull();
    if (!g9) {
      return;
    }
    expect(
      fourDefenseBlock(getFourDefensePosition(board, g9, "white")),
    ).not.toBeNull();
    expect(counterFourBlock(board, g9, "white")).toBeNull();
  });

  it("四が 1 つなら止める点を返す", () => {
    // 白 G9 の代わりに G11（G7 G8 G10 G11 の四だけ）
    const { board } = createBoardFromRecord(
      DOUBLE_FOUR_RECORD.replace(/G9$/u, "G11"),
    );
    const g11 = parseMove("G11");
    expect(g11).not.toBeNull();
    if (!g11) {
      return;
    }
    expect(counterFourBlock(board, g11, "white")).toEqual(parseMove("G9"));
  });
});
