/**
 * 指導対局の評価（詰み探索だけ）の実局面テスト（docs/coach-mode/08 §3）
 *
 * 局面は「着手前の棋譜」と「実手」で与える。棋譜は黒白交互で、合法性より
 * 形の作りやすさを優先している（隅の石は手数合わせ）。
 */

import { describe, expect, test, vi } from "vitest";

import type { CoachEvalResult } from "@/types/coach";

import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import { detectForcedWin } from "../review/forcedWinDetection";
import { preloadForbiddenWasm } from "../wasm/forbiddenAdapter";
import { loadWasmModule } from "../wasm/loader";
import { WasmSearchEngine } from "../wasm/searchEngine";
import { preloadThreatWasm } from "../wasm/threatAdapter";
import { decideIntervention } from "./coachDecision";
import {
  defenseCandidates,
  executeCoachEval,
  precomputeCoachEval,
  nearbyDefenseCandidates,
  findOpponentLineFrom,
} from "./coachEval";
import {
  COACH_DEFENSE_BUDGET_MS,
  COACH_OWN_WIN_LIMITS,
  COACH_REPLY_LINE_LIMITS,
  type ReplyLineLimits,
} from "./coachEvalLimits";
import { decideMateNotice } from "./coachMateNotice";

const engine = new WasmSearchEngine(await loadWasmModule());
await preloadThreatWasm();
await preloadForbiddenWasm();

// 探索の持ち時間は壁時計で切る。コミット時のフックは Zig のテストと並列に走り、
// 探索が数倍遅くなるので、テストの時間切れと受けの検査の予算に余裕を持たせる
// （受けの検査は、持ち時間の 9 割に届くと「読み切れない」として受けを示さない）。
vi.setConfig({ testTimeout: 60_000 });
const TEST_DEFENSE_BUDGET_MS = 4 * COACH_DEFENSE_BUDGET_MS;
/** 相手が打った手の確認の上限（本番の値に、負荷のぶんの余裕を足す）。 */
const TEST_REPLY_LIMITS: ReplyLineLimits = {
  vcf: { ...COACH_REPLY_LINE_LIMITS.vcf, timeLimit: 2_000 },
  vct: { ...COACH_REPLY_LINE_LIMITS.vct, timeLimit: 5_000 },
  tree: { ...COACH_REPLY_LINE_LIMITS.tree, timeLimit: 5_000 },
  counterFourMs: 5_000,
};

function evaluate(record: string, played: string): CoachEvalResult {
  const { board, nextColor } = createBoardFromRecord(record);
  return executeCoachEval(
    board,
    nextColor as "black" | "white",
    parseMove(played),
    engine,
    undefined,
    TEST_DEFENSE_BUDGET_MS,
  );
}

function category(record: string, played: string): string | null {
  return (
    decideIntervention(evaluate(record, played), parseMove(played))?.category ??
    null
  );
}

// 黒の活三（H8 I8 J8）。黒番。G8 か K8 で達四。
const BLACK_OPEN_THREE = "H8 A1 I8 A15 J8 O1";
// 白の活三（H9 I9 J9）。黒番。黒は離れた石だけ。
const WHITE_OPEN_THREE = "A1 H9 A15 I9 O1 J9";
// 白の達四（H9 I9 J9 K9）。黒番。どう打っても負け。
const WHITE_OPEN_FOUR = "A1 H9 A15 I9 O1 J9 O15 K9";

describe("executeCoachEval: 自分の詰み", () => {
  test("詰みがあるのに離れた点に打てば missedWin", () => {
    const result = evaluate(BLACK_OPEN_THREE, "C3");
    expect(result.ownWin?.type).toBe("vcf");
    expect(result.playedWins).toBe(false);
    expect(category(BLACK_OPEN_THREE, "C3")).toBe("missedWin");
  });

  test("活三を伸ばす達四は、達四と分かる形で返す", () => {
    expect(evaluate(BLACK_OPEN_THREE, "C3").ownWin?.openFour).toBe(true);
    // 追い詰め（三三）は達四 1 手の詰みではない。
    expect(
      evaluate("H8 C4 A15 D4 O15 E5 O1 E6 A1", "O8").ownWin?.openFour,
    ).toBe(false);
  });

  test("提示する初手は達四の点で、詰み木が付く", () => {
    const { ownWin } = evaluate(BLACK_OPEN_THREE, "C3");
    expect(["G8", "K8"]).toContain(formatMove(ownWin!.firstMove));
    expect(ownWin!.tree).toBeDefined();
  });

  test("詰みの初手を打てば介入しない", () => {
    const { ownWin } = evaluate(BLACK_OPEN_THREE, "C3");
    const first = formatMove(ownWin!.firstMove);
    expect(category(BLACK_OPEN_THREE, first)).toBeNull();
  });

  test("別の詰み筋（もう一方の達四の点）を打っても介入しない", () => {
    const { ownWin } = evaluate(BLACK_OPEN_THREE, "C3");
    const other = formatMove(ownWin!.firstMove) === "G8" ? "K8" : "G8";
    const result = evaluate(BLACK_OPEN_THREE, other);
    expect(result.playedWins).toBe(true);
    expect(category(BLACK_OPEN_THREE, other)).toBeNull();
  });

  test("自分に詰みがあるときは相手の詰みを調べない", () => {
    const result = evaluate(BLACK_OPEN_THREE, "C3");
    expect(result.opponentWin).toBeNull();
    expect(result.safeDefense).toBeNull();
  });
});

describe("executeCoachEval: 相手の詰み", () => {
  test("相手の活三を放置すれば allowedLoss。提示手は三を止める点", () => {
    const result = evaluate(WHITE_OPEN_THREE, "C3");
    expect(result.ownWin).toBeNull();
    expect(result.opponentWin?.type).toBe("vcf");
    // 相手の決め手は達四で、次の 1 手で五ができるわけではない。
    expect(result.opponentWin?.immediateFive).toBe(false);
    expect(result.opponentWin?.openFour).toBe(true);
    expect(["G9", "K9"]).toContain(formatMove(result.safeDefense!));
    expect(category(WHITE_OPEN_THREE, "C3")).toBe("allowedLoss");
  });

  test("相手の活三を止めれば介入しない", () => {
    expect(category(WHITE_OPEN_THREE, "G9")).toBeNull();
    expect(category(WHITE_OPEN_THREE, "K9")).toBeNull();
  });

  test("受けが無い（相手の達四）ときは介入しない", () => {
    const result = evaluate(WHITE_OPEN_FOUR, "C3");
    expect(result.opponentWin).not.toBeNull();
    expect(result.safeDefense).toBeNull();
    expect(category(WHITE_OPEN_FOUR, "C3")).toBeNull();
  });

  test("静かな局面では何も出ない", () => {
    const result = evaluate("H8 I9 I8", "G7");
    expect(result).toEqual({
      ownWin: null,
      playedWins: false,
      opponentWin: null,
      safeDefense: null,
    });
  });
});

// 白の追い詰め（三三）: 横 C4・D4 と縦 E5・E6 が E4 で交わる。白番。黒は離れた石だけ。
// 読み切りが速い局面を使う（上限の値そのものは coachEvalLimits.test で固定する。
// 重い実局面は、並列で走るテストでは時間切れになりうる）。
const WHITE_VCT = "H8 C4 A15 D4 O15 E5 O1 E6 A1";

describe("executeCoachEval: 追い詰めの詰み木", () => {
  test("追い詰めの詰み木は、相手の受けの分岐を持つ（一本道にしない）", () => {
    const { ownWin } = evaluate(WHITE_VCT, "O8");
    expect(ownWin?.type).toBe("vct");
    expect(formatMove(ownWin!.firstMove)).toBe("E4");
    // 三三の止め方は複数ある。どの受けにも続きの攻めが付く。
    expect(ownWin?.tree?.defenses.length).toBeGreaterThanOrEqual(2);
    for (const defense of ownWin?.tree?.defenses ?? []) {
      expect(defense.next.attackerMove).toBeDefined();
    }
  });
});

// 実対局（2026-11-29）: 黒番。F12（トビ三）からの追い詰め。初手を指定した探索は
// 「詰みなし」と返すので、全体の探索を分岐つきで引き直して木を取る。
const TREE_NEEDS_FULL_SEARCH =
  "H8 I9 I8 H7 G10 H9 F9 E8 F10 F7 G9 I7 G7 G8 I10 E10 H10 J10";

describe("executeCoachEval: 初手指定の探索で木が取れない追い詰め", () => {
  test("全体の探索から木を取り、トビ三の 3 通りの受けを持つ", () => {
    const { ownWin } = evaluate(TREE_NEEDS_FULL_SEARCH, "O1");
    expect(ownWin?.type).toBe("vct");
    expect(formatMove(ownWin!.firstMove)).toBe("F12");
    const defenses = (ownWin?.tree?.defenses ?? []).map((d) =>
      formatMove(d.defenderMove),
    );
    expect(new Set(defenses)).toEqual(new Set(["F8", "F11", "F13"]));
  });
});

// 実対局（2026-11-29）: 白番。詰み探索は白 D6（ミセ手）からの禁手追い込みを返すが、
// 黒は D7 に四を打って白の四三の点を埋められる（Rapfi は白の負けと読む）。
const BROKEN_BY_COUNTER_FOUR =
  "H8 I8 I7 H7 G6 I6 F5 H9 G8 J7 K6 G9 G5 I9 J9 F8 F11 G7 H6 F4 K8 K9 E7 D10 E9 E5 E10 E8 C8 D9 L7 I10 B9";

describe("executeCoachEval: 相手の反撃の四で崩れる詰み", () => {
  test("反撃の四で要点を埋められる詰みは、詰みと扱わない（介入しない）", () => {
    expect(evaluate(BROKEN_BY_COUNTER_FOUR, "O1").ownWin).toBeNull();
    expect(category(BROKEN_BY_COUNTER_FOUR, "O1")).not.toBe("missedWin");
  });

  test("初手で五になる勝ちは、相手に四があっても取り消さない", () => {
    // 実対局（2026-11-29）: 黒 H5 で五。白にも四を作る手がある。
    const record =
      "H9 F8 I9 G7 H8 I7 H6 H7 F7 G8 I6 G6 G9 F9 J9 K9 J7 F5 I8 K6 J8 J10 K8 L8 L9 M10";
    expect(formatMove(evaluate(record, "O1").ownWin!.firstMove)).toBe("H5");
  });

  test("反撃の四があっても、止めた後に詰みが残るなら詰みのまま", () => {
    // 白は E6 に四を打てるが、黒が D5 で止めた後も黒の詰みは残る。
    expect(evaluate(TREE_NEEDS_FULL_SEARCH, "O1").ownWin?.type).toBe("vct");
  });
});

describe("executeCoachEval: 提示手と違う追い詰めを打った場合", () => {
  test("実手が別の追い詰めなら、見逃しと言わない", () => {
    // 検出されるのは E4。E7（縦の三）からでも追い詰めになる。
    const result = evaluate(WHITE_VCT, "E7");
    expect(result.playedWins).toBe(true);
    expect(category(WHITE_VCT, "E7")).toBeNull();
  });

  test("追い詰めにならない手なら missedWin", () => {
    expect(category(WHITE_VCT, "O8")).toBe("missedWin");
  });
});

// 白番。白に勝ちは無く、白が離れた点に打つと、黒に追い詰めがある（四追いは無い）。
// 受けの K7 は黒の手順上に無い（Rapfi でも、着手前と K7 の後に詰みは出ず、A15 の後は
// 黒の詰み。2026-12-11）。
const ALLOWS_OPPONENT_VCT =
  "G8 I8 H8 G7 F7 G6 I7 H9 J7 G9 F9 H7 J9 F8 J8 J10 H6 K9 H10 J6 K8 L8 M7 L7 L6 F5 E4 H12 I11";

// 実対局（2026-11-29）: 白番。白 G12 のあと、黒に追い詰めがある。打つ前から白の
// 負けで、受けは無い（Rapfi で照合。以前に受けとして示していた H11・J9 にも、
// 黒の 15 手・13 手の詰みが残る）。
const ALREADY_LOST = "H8 I8 F7 H9 G10 I9 G9 I7 I10 I6 I5 H10 G11 G8 F9";

describe("executeCoachEval: 相手の追い詰めを許す手", () => {
  test("相手の追い詰めを許せば allowedLoss（種類は追い詰め）", () => {
    const result = evaluate(ALLOWS_OPPONENT_VCT, "A15");
    expect(result.opponentWin?.type).toBe("vct");
    expect(category(ALLOWS_OPPONENT_VCT, "A15")).toBe("allowedLoss");
  });

  test("受けは相手の手順上に無くても探す", () => {
    const result = evaluate(ALLOWS_OPPONENT_VCT, "A15");
    const defense = result.safeDefense!;
    expect(defense).not.toBeNull();
    const onSequence = result.opponentWin!.sequence.some(
      (p) => p.row === defense.row && p.col === defense.col,
    );
    expect(onSequence).toBe(false);
    // 提示した受けを打てば、相手の追い詰めは消える。
    expect(category(ALLOWS_OPPONENT_VCT, formatMove(defense))).toBeNull();
  });

  test("受けが無い局面では、受けにならない手を示さず黙る", () => {
    const result = evaluate(ALREADY_LOST, "G12");
    expect(result.opponentWin?.type).toBe("vct");
    expect(result.safeDefense).toBeNull();
    expect(category(ALREADY_LOST, "G12")).toBeNull();
  });
});

describe("executeCoachEval: 受けの検査は、深い追い詰めと反撃の四を挟む追い詰めまで見る", () => {
  // どの局面も、提示していた手を打った後に相手の詰みが残る（Rapfi で照合済み。
  // 2026-12-01）。受けにならない手を「ここなら消せた」と示さない。
  test("深さ 4 では見えない追い詰めが残る手を、受けとして示さない", () => {
    // 実対局: 黒 G6 に G10 を示していたが、G10 の後も白 F9 から 13 手の詰み。
    const result = evaluate("H8 H7 J10 G7 I7 G9 J8 G8", "G6");
    expect(result.opponentWin).not.toBeNull();
    // 打つ前から黒の負けで、受けは無い。
    expect(result.safeDefense).toBeNull();
  });

  test("自分に反撃の四があっても、相手の追い詰めが残る手を受けとして示さない", () => {
    // I7 の後、白 G4 から 7 手の詰み（黒には K9 の四があるが、詰みは消えない）。
    const result = evaluate("H8 H7 J8 G5 H6 H5 I5 G7 G6 J7", "A15");
    expect(result.opponentWin).not.toBeNull();
    // 打つ前から黒の負けで、受けは無い。
    expect(result.safeDefense).toBeNull();
  });
});

describe("executeCoachEval: 相手の追い詰めは深さ 6 まで見る", () => {
  test("負けを決めた手で介入する（深さ 4 では見えない追い詰め）", () => {
    // 実対局（2026-12-01）: 黒 J8 の後、白 G8 から追い詰め（Rapfi で 15 手の詰み）。
    // J8 の前は詰み無し。次の黒 G6 まで介入が出ず、そこではもう受けが無かった。
    // 示す受け（G8）は白の追い詰めを消すが、Rapfi では白の 25 手の勝ちが残る
    // （静かな手を挟む長い勝ちは読めない。既知の限界。08 §6.8）。
    const record = "H8 H7 J10 G7 I7 G9";
    const result = evaluate(record, "J8");
    expect(result.opponentWin?.type).toBe("vct");
    expect(formatMove(result.opponentWin!.sequence[0]!)).toBe("G8");
    expect(category(record, "J8")).toBe("allowedLoss");
  });
});

describe("findOpponentLineFrom: 相手が打った手が、詰みの初手か", () => {
  // 黒 J8 の後の盤（白番）。白 G8 から追い詰めがある。
  const { board } = createBoardFromRecord("H8 H7 J10 G7 I7 G9 J8");

  test("詰みの初手なら、その手から始まる手順と詰み木を返す", () => {
    const line = findOpponentLineFrom(
      board,
      parseMove("G8"),
      "white",
      engine,
      TEST_REPLY_LIMITS,
    );
    // 最後が黒の禁手になる手順なので、探索によっては禁手を突く筋と分類される。
    expect(["vct", "forbidden-trap"]).toContain(line?.type);
    expect(formatMove(line!.sequence[0]!)).toBe("G8");
    expect(formatMove(line!.tree!.attackerMove)).toBe("G8");
    // 知らせの判定にそのまま渡せる。
    expect(decideMateNotice(line, parseMove("G8"))).not.toBeNull();
  });

  test("詰みの初手でなければ null", () => {
    expect(
      findOpponentLineFrom(
        board,
        parseMove("A1"),
        "white",
        engine,
        TEST_REPLY_LIMITS,
      ),
    ).toBeNull();
  });

  test("盤は元に戻す", () => {
    const before = JSON.stringify(board);
    const line = findOpponentLineFrom(
      board,
      parseMove("G8"),
      "white",
      engine,
      TEST_REPLY_LIMITS,
    );
    expect(line).not.toBeNull();
    expect(JSON.stringify(board)).toBe(before);
  });

  test("四追いの初手（達四）なら、種類は四追いで、達四と分かる形で返す", () => {
    // 黒の活三（H8 I8 J8）を白が止めていない盤（黒番）。黒 K8 は達四。
    const open = createBoardFromRecord(BLACK_OPEN_THREE).board;
    const line = findOpponentLineFrom(
      open,
      parseMove("K8"),
      "black",
      engine,
      TEST_REPLY_LIMITS,
    );
    expect(line?.type).toBe("vcf");
    expect(line?.sequence.map(formatMove)).toEqual(["K8"]);
    expect(line?.openFour).toBe(true);
  });
});

describe("precomputeCoachEval: 相手が打った手の確認", () => {
  test("指定されたら、直前の相手の手が詰みの初手かを調べる", () => {
    const { board, nextColor } = createBoardFromRecord(
      "H8 H7 J10 G7 I7 G9 J8 G8",
    );
    const result = precomputeCoachEval(
      board,
      nextColor as "black" | "white",
      engine,
      parseMove("G8"),
      TEST_REPLY_LIMITS,
    );
    expect(result.ownWin).toBeNull();
    expect(formatMove(result.opponentLine!.sequence[0]!)).toBe("G8");
  });

  test("相手の手が詰みの初手でなければ、続けて自分の詰みを探す", () => {
    // 黒の活三がある盤で、白が離れた点（O1）に打った。黒番で、黒に詰みがある。
    const { board, nextColor } = createBoardFromRecord(BLACK_OPEN_THREE);
    const result = precomputeCoachEval(
      board,
      nextColor as "black" | "white",
      engine,
      parseMove("O1"),
      TEST_REPLY_LIMITS,
    );
    expect(result.opponentLine).toBeNull();
    expect(result.ownWin?.type).toBe("vcf");
  });

  test("指定が無ければ調べない", () => {
    const { board, nextColor } = createBoardFromRecord(
      "H8 H7 J10 G7 I7 G9 J8 G8",
    );
    const result = precomputeCoachEval(
      board,
      nextColor as "black" | "white",
      engine,
    );
    expect(result.opponentLine).toBeUndefined();
  });
});

describe("executeCoachEval: 四で止める受け", () => {
  test("相手の決め手の点に、自分の四で先着する受けを示す", () => {
    // 実対局（2026-11-29）: 黒番。白 G5 が決め手。黒 G5 は四になり、白に止めさせた
    // 後にもう 1 手受ければ白の詰みは消える（Rapfi の受けも G5）。
    const record =
      "J9 I9 H8 G8 G7 J6 I7 H7 H6 J5 I6 I5 K7 J7 J8 K9 M5 I4 K6 H5";
    const result = evaluate(record, "A1");
    expect(formatMove(result.opponentWin!.sequence[0]!)).toBe("G5");
    expect(formatMove(result.safeDefense!)).toBe("G5");
  });

  test("相手の手順に無い点でも、四で要点を埋める受けを示す", () => {
    // 白 D6 のミセ手に、黒 D7 の四が白の四三の点を埋める。
    const result = evaluate(`${BROKEN_BY_COUNTER_FOUR} D6`, "A1");
    expect(formatMove(result.safeDefense!)).toBe("D7");
  });
});

describe("nearbyDefenseCandidates", () => {
  test("石の近くの空点を、基準の点に近い順に並べる（試した点と実手は除く）", () => {
    const { board } = createBoardFromRecord("H8 I9");
    const anchor = parseMove("H8")!;
    const tried = [parseMove("G8")!];
    const got = nearbyDefenseCandidates(
      board,
      "black",
      anchor,
      parseMove("I8")!,
      tried,
    ).map((position) => formatMove(position));
    expect(got).not.toContain("G8");
    expect(got).not.toContain("I8");
    expect(got).not.toContain("H8");
    expect(got).toContain("H9");
    // 石から 3 路離れた点は入らない。
    expect(got).not.toContain("D8");
    // 基準の点の隣が、2 路離れた点より先に来る。
    expect(got.indexOf("H9")).toBeLessThan(got.indexOf("H10"));
  });
});

// 黒の両ミセ: I6 を打つと、K8（縦の止め四＋斜めの跳び三 K8・I6・H5）と
// G8（縦の止め四＋斜めの跳び三 G8・I6・J5）の 2 か所で四三ができる。白は K12・G12 で縦を片側だけ止めている。
const BLACK_DOUBLE_MISE =
  "K9 K12 K10 G12 K11 A1 H5 A15 G9 O1 G10 O15 G11 A8 J5 O8 B3 N2";
// 同じ形で、白に四四の点 F3 がある（横 C3-E3 と縦 F4-F6 の止め三。B3・F7 は黒）。
// 黒が両ミセを打っても白 F3 で負けるので、両ミセは成立しない。
const BLACK_DOUBLE_MISE_REFUTED =
  "K9 K12 K10 G12 K11 C3 H5 D3 G9 E3 G10 F4 G11 F5 J5 F6 B3 A1 F7 O15";
// 白の活三に加えて、黒に止め三（C1 D1 E1、B1 は白）。黒 F1 は四になる。
const WHITE_OPEN_THREE_BLACK_HAS_FOUR = "C1 H9 D1 I9 E1 J9 A15 B1";

describe("executeCoachEval: 両ミセ", () => {
  test("両ミセの見逃しは missedDoubleMise。標的点が 2 つ以上付く", () => {
    const result = evaluate(BLACK_DOUBLE_MISE, "C13");
    expect(result.ownWin?.type).toBe("double-mise");
    expect(result.ownWin?.doubleMiseTargets?.length).toBeGreaterThanOrEqual(2);
    expect(category(BLACK_DOUBLE_MISE, "C13")).toBe("missedDoubleMise");
  });

  test("両ミセの手を打てば介入しない", () => {
    const { ownWin } = evaluate(BLACK_DOUBLE_MISE, "C13");
    const first = formatMove(ownWin!.firstMove);
    expect(category(BLACK_DOUBLE_MISE, first)).toBeNull();
  });

  test("相手に四四があれば両ミセは成立しない（見逃しと言わず、受けを勧める）", () => {
    // 前提: 両ミセの検出そのものは成立と答える（相手の反撃として見るのは活三と
    // 四三だけ）。取り消すのは初手の検査（手順 2）。
    const { board } = createBoardFromRecord(BLACK_DOUBLE_MISE_REFUTED);
    const raw = detectForcedWin(
      board,
      "black",
      false,
      false,
      engine,
      COACH_OWN_WIN_LIMITS,
    );
    expect(raw.forcedWinType).toBe("double-mise");

    const result = evaluate(BLACK_DOUBLE_MISE_REFUTED, "C13");
    expect(result.ownWin).toBeNull();
    expect(formatMove(result.safeDefense!)).toBe("F3");
    expect(category(BLACK_DOUBLE_MISE_REFUTED, "C13")).toBe("allowedLoss");
  });
});

describe("executeCoachEval: 実手の後に自分の四がある", () => {
  test("相手の活三を放置しても、自分の四を打っていれば相手の詰みを調べない", () => {
    const result = evaluate(WHITE_OPEN_THREE_BLACK_HAS_FOUR, "F1");
    expect(result.ownWin).toBeNull();
    expect(result.opponentWin).toBeNull();
    expect(category(WHITE_OPEN_THREE_BLACK_HAS_FOUR, "F1")).toBeNull();
  });

  test("同じ局面で四でも受けでもない手なら allowedLoss", () => {
    expect(category(WHITE_OPEN_THREE_BLACK_HAS_FOUR, "C13")).toBe(
      "allowedLoss",
    );
  });
});

describe("executeCoachEval: 五は四に優先する", () => {
  // 白の四（H9 I9 J9 K9、G9 は黒）で五の点は L9。黒には止め三（C1 D1 E1、B1 は白）。
  const WHITE_FOUR_BLACK_HAS_FOUR = "C1 H9 D1 I9 E1 J9 G9 K9 A15 B1";

  test("相手の五が残っているのに自分の四を打ったら allowedLoss（受けは五の点）", () => {
    const result = evaluate(WHITE_FOUR_BLACK_HAS_FOUR, "F1");
    expect(result.opponentWin).not.toBeNull();
    expect(formatMove(result.safeDefense!)).toBe("L9");
    expect(result.opponentWin?.immediateFive).toBe(true);
    expect(category(WHITE_FOUR_BLACK_HAS_FOUR, "F1")).toBe("allowedLoss");
  });

  test("五の点を止めれば介入しない", () => {
    expect(category(WHITE_FOUR_BLACK_HAS_FOUR, "L9")).toBeNull();
  });
});

describe("executeCoachEval: 先読み", () => {
  test.each([
    [BLACK_OPEN_THREE, "C3"],
    [BLACK_OPEN_THREE, "G8"],
    [WHITE_OPEN_THREE, "C3"],
    [WHITE_OPEN_THREE, "G9"],
  ])("先読みあり・なしで同じ結果になる（%s → %s）", (record, played) => {
    const { board, nextColor } = createBoardFromRecord(record);
    const color = nextColor as "black" | "white";
    const precomputed = precomputeCoachEval(board, color, engine);
    const withPre = executeCoachEval(
      board,
      color,
      parseMove(played),
      engine,
      precomputed,
    );
    expect(withPre).toEqual(evaluate(record, played));
  });

  test("評価は盤面を元に戻す", () => {
    const { board, nextColor } = createBoardFromRecord(WHITE_OPEN_THREE);
    const before = JSON.stringify(board);
    executeCoachEval(
      board,
      nextColor as "black" | "white",
      parseMove("C3"),
      engine,
    );
    expect(JSON.stringify(board)).toBe(before);
  });
});

describe("defenseCandidates", () => {
  test("相手の攻めの点を先に、続けて自分の受けの点を並べる", () => {
    const { board } = createBoardFromRecord(WHITE_OPEN_THREE);
    const sequence = ["G9", "F9", "K9"].map((m) => parseMove(m));
    const got = defenseCandidates(board, "black", sequence).map((p) =>
      formatMove(p),
    );
    expect(got).toEqual(["G9", "K9", "F9"]);
  });

  test("石がある点と重複を除く", () => {
    const { board } = createBoardFromRecord(WHITE_OPEN_THREE);
    const sequence = ["H9", "G9", "G9"].map((m) => parseMove(m));
    const got = defenseCandidates(board, "black", sequence).map((p) =>
      formatMove(p),
    );
    expect(got.filter((m) => m === "G9")).toHaveLength(1);
    expect(got).not.toContain("H9");
  });

  test("手順に出てこない受け（相手の三の反対側の端）も候補にする", () => {
    const { board } = createBoardFromRecord(WHITE_OPEN_THREE);
    const got = defenseCandidates(board, "black", [parseMove("G9")]).map((p) =>
      formatMove(p),
    );
    expect(got[0]).toBe("G9");
    expect(got).toContain("K9");
  });

  test("実手の点は受けの候補にしない", () => {
    const { board } = createBoardFromRecord(WHITE_OPEN_THREE);
    const got = defenseCandidates(
      board,
      "black",
      [parseMove("G9")],
      parseMove("K9"),
    ).map((p) => formatMove(p));
    expect(got).toContain("G9");
    expect(got).not.toContain("K9");
  });

  test("打つと自分の四ができる点も候補に残す（四で止める受け）", () => {
    // 黒の三（H8 I8 J8）の端 G8 は、打つと黒の四になる。
    const { board } = createBoardFromRecord(BLACK_OPEN_THREE);
    const sequence = ["G8", "C3"].map((m) => parseMove(m));
    const got = defenseCandidates(board, "black", sequence).map((p) =>
      formatMove(p),
    );
    expect(got).toEqual(["G8", "C3"]);
  });

  test("黒番では禁手の点を除く", () => {
    // 黒の三三: H8 I8 と G9 G10 … G8 が三三の点になる形。
    const record = "H8 A1 I8 A15 G9 O1 G10 O15";
    const { board } = createBoardFromRecord(record);
    const sequence = ["G8", "C3"].map((m) => parseMove(m));
    const got = defenseCandidates(board, "black", sequence).map((p) =>
      formatMove(p),
    );
    expect(got).toEqual(["C3"]);
  });
});

describe("executeCoachEval: ノリ手（実手の四を止めた石が相手の四になる）", () => {
  // 白番。L9 の四は J7 で止められ、その石が黒の四になる。白が J9 で受けても
  // 黒 K6 で決まる。
  const NORI = "H8 H7 I7 I6 H6 H5 J6 G9 J5 I4 G4 G6 J3 J4 J8 G5 I8 K8 L5";
  // 白番。G7 の四は G8 で止められ、その石が黒の達四になる。
  const NORI_OPEN_FOUR = "H8 H7 I7 I6 H6 H5 J6 G9 J5 I4 G4 G6 J3 J4 J8 G5 I8";

  test("止めた石が相手の四になり、受けた後に詰みが残る四は allowedLoss", () => {
    const result = evaluate(NORI, "L9");
    expect(result.ownWin).toBeNull();
    expect(result.opponentWin?.nori).toEqual({
      block: parseMove("J7"),
      reply: parseMove("J9"),
      shape: "four",
    });
    expect(result.opponentWin?.sequence.map(formatMove).slice(0, 3)).toEqual([
      "J7",
      "J9",
      "K6",
    ]);
    expect(result.safeDefense).not.toBeNull();
    expect(formatMove(result.safeDefense!)).not.toBe("L9");
    // 同じ評価結果から判定する（評価をやり直すと、負荷で探索が時間切れになり結果が揺れる）
    expect(decideIntervention(result, parseMove("L9"))?.category).toBe(
      "allowedLoss",
    );
  });

  test("止めた石が相手の達四になる四は、止められない四として返す", () => {
    const result = evaluate(NORI_OPEN_FOUR, "G7");
    expect(result.opponentWin?.nori?.block).toEqual(parseMove("G8"));
    expect(result.opponentWin?.nori?.shape).toBe("open-four");
    expect(result.opponentWin?.sequence).toHaveLength(3);
  });

  test("止めた石が相手の活三になり、どう止めても詰む四は allowedLoss", () => {
    // 実対局（2026-11-29）: 黒 K5 の四を白 K4 で止めると、白の活三（J4 K4 L4）と
    // 四四の点（J5）が同時にできる。黒に四を作る手は無い。
    const record =
      "I8 H7 H8 I9 J8 G8 K8 L8 F9 J6 K7 K9 J9 J10 I11 L7 M7 L6 L9 L4 L5 J4 K6 J7";
    const result = evaluate(record, "K5");
    expect(result.opponentWin?.nori?.block).toEqual(parseMove("K4"));
    // 活三（I4・M4 で達四）と四四の点（J5）が同時にできる。活三として伝える。
    expect(result.opponentWin?.nori?.shape).toBe("three");
    expect(category(record, "K5")).toBe("allowedLoss");
  });

  test("止めた石が相手の活三になっても、止めて受かるなら介入しない", () => {
    // 黒 H8 I8 J8 に K8 で四。白 L8 で止めると L8 L9 L10 の活三になるが、
    // 黒は L11 か L7 で止めれば何も残らない。
    expect(evaluate("H8 G8 I8 L9 J8 L10 A1 A15", "K8").opponentWin).toBeNull();
  });

  test("着手前からあった相手の活三は、止めた石のせいではないのでノリ手と言わない", () => {
    // 白に活三が 2 つ（H9 I9 J9 と E4 E5 E6）。黒 M12 の四を白 N12 で止めても、
    // その石は何も作らない。
    const record = "J12 I12 K12 H9 L12 I9 A1 J9 A15 E4 O1 E5 O15 E6";
    expect(evaluate(record, "M12").opponentWin).toBeNull();
  });

  test("止めた石が相手の四になり、受ける点が禁手なら、禁手で受けられないと返す", () => {
    // 黒 K10 の四（K10〜K13、K14 は白）を白 K9 で止めると、白 H9〜K9 の四になる。
    // 五の点 L9 は、黒が打つと L6〜L11 の長連で禁手。
    const record =
      "G9 H9 L6 I9 L7 J9 L8 K14 L10 A1 L11 A15 K11 O1 K12 O15 K13 A8";
    const result = evaluate(record, "K10");
    expect(result.opponentWin?.nori).toEqual({
      block: parseMove("K9"),
      reply: parseMove("L9"),
      shape: "forbidden",
    });
    expect(result.opponentWin?.sequence.map(formatMove)).toEqual(["K9"]);
  });

  test("止めた石が相手の四にならない四には介入しない", () => {
    // 黒 H8 I8 J8 に K8 で四（白 G8 が片側を止めている）。白 L8 は四にならない。
    expect(evaluate("H8 G8 I8 A15 J8 O1", "K8").opponentWin).toBeNull();
  });
});

// 実対局（2026-11-29）: 白番。白 I5 のあと、黒に追い詰めがある（G6 から）。
// 白の受けは F6・H6・K6 の 3 通りで、H6 がいちばん長く粘る。
const BLACK_VCT_WITH_DEFENSES = "H8 I9 H7 J8 I7 L8 K7 J7 I6 K5 J6";

describe("executeCoachEval: 相手の追い詰めの詰み木", () => {
  test("自分の受けの分岐を持ち、長く粘る受けを先頭にする", () => {
    const { opponentWin } = evaluate(BLACK_VCT_WITH_DEFENSES, "I5");
    expect(opponentWin?.type).toBe("vct");
    const tree = opponentWin!.tree!;
    expect(formatMove(tree.attackerMove)).toBe("G6");
    const defenses = tree.defenses.map((d) => formatMove(d.defenderMove));
    expect(defenses[0]).toBe("H6");
    expect(new Set(defenses)).toEqual(new Set(["F6", "H6", "K6"]));
  });

  test("介入に詰み木を渡す", () => {
    const result = evaluate(BLACK_VCT_WITH_DEFENSES, "I5");
    const intervention = decideIntervention(result, parseMove("I5")!);
    expect(intervention?.opponentThreatTree).toBe(result.opponentWin!.tree);
  });
});
