/**
 * 誤着の後の局面（第 2 段の最初の局面）の勝ち手順を焼き込む（決定事項 19・20）
 *
 * 手順は Rapfi に攻めと受けの両方を打たせて取る（rapfiLine.ts）。誤着の詰み手数
 * （台詞の「◯ 手で」）も Rapfi の測定なので、手順の長さが詰み手数と一致する。自前の
 * 探索（findWin）の手順は最初に見つかった勝ち筋で最短とは限らず、手数と食い違った
 * （200 件中 92 件が長く、17 件が短かった）。
 *
 * 取った手順は、画面で使う前提を満たすか確かめてから保存する。
 * - 長さが誤着の詰み手数と同じ（Rapfi の読みは思考時間で変わるので、合うまで時間を延ばす）
 * - 反撃の四で崩れない。まず検査（verifyLine）を掛け、落ちたら形の検査
 *   （isWellFormedLine）を通したうえで、反撃の四を Rapfi で確かめ直す
 *   （holdsAgainstCounterFours）。verifyLine は反撃の四の後も詰みが残るかを自前の探索で
 *   確かめるので、自前の探索が読めないミセ手から入る詰みを「崩れる」と誤って落とす
 *
 * 保存済みの手順は、長さが詰み手数と同じなら探し直さない（--all で全部取り直す）。
 * 保存済みの手順はすべてこのスクリプトが Rapfi から取ったもの（2026-12-04 に --all で
 * 作り直した。それより前の自前の探索の手順は残っていない）。
 *
 * 使い方: pnpm gen:early-mate-lines（その後 pnpm gen:early-mate）
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { counterFourSearchLimitsWithTime } from "@/logic/cpu/coach/coachEvalLimits";
import { isWellFormedLine, verifyLine } from "@/logic/cpu/earlyMate/verifyLine";
import { preloadForbiddenWasm } from "@/logic/cpu/wasm/forbiddenAdapter";
import { loadWasmModule } from "@/logic/cpu/wasm/loader";
import { WasmSearchEngine } from "@/logic/cpu/wasm/searchEngine";
import { preloadThreatWasm } from "@/logic/cpu/wasm/threatAdapter";
import {
  createBoardFromRecord,
  formatMove,
  parseMove,
} from "@/logic/gameRecordParser";

import type { EarlyMateCandidate } from "../types/earlyMate.ts";

import {
  type AnalyzeResult,
  RapfiClient,
  type Stone,
} from "../rapfi/rapfiClient.ts";
import { type BakedLines, lineKey, toStoredLine } from "./bakedLines.ts";
import {
  endsInMate,
  holdsAgainstCounterFours,
  rapfiWinLine,
} from "./rapfiLine.ts";
import { LINES_PATH, selectProblems } from "./selectProblems.ts";

/** Rapfi の 1 手の思考時間。手順の長さが詰み手数に合わなければ、次の長さで取り直す */
const TURN_MS = [3000, 10_000, 30_000];
/** 検査の予算（反撃の四の確かめ）。時間では打ち切らない */
const NO_TIME = Number.POSITIVE_INFINITY;

/** 棋譜の局面を Rapfi に読ませる（棋譜は黒から交互）。 */
function analyzeHistory(
  client: RapfiClient,
  history: string,
): Promise<AnalyzeResult> {
  const black: Stone[] = [];
  const white: Stone[] = [];
  history.split(" ").forEach((move, index) => {
    (index % 2 === 0 ? black : white).push(parseMove(move));
  });
  return client.analyze(black, white);
}

/** 棋譜の局面で Rapfi が打つ手。 */
async function askRapfi(
  client: RapfiClient,
  history: string,
): Promise<string | null> {
  const { move } = await analyzeHistory(client, history);
  return move ? formatMove(move) : null;
}

/** 棋譜の局面の、手番側から見た詰み手数（詰みでなければ null）。 */
async function rapfiMate(
  client: RapfiClient,
  history: string,
): Promise<number | null> {
  const { mate } = await analyzeHistory(client, history);
  return mate;
}

/**
 * 手順を画面で使えるか確かめる。通れば、どの確かめで通ったか（ログ用）を返す。
 *
 * @param history 手順の最初の局面までの棋譜（攻め番）
 */
async function checkLine(
  client: RapfiClient,
  engine: WasmSearchEngine,
  history: string,
  line: string[],
): Promise<"verifyLine" | "rapfi" | null> {
  const { board, nextColor } = createBoardFromRecord(history);
  const attacker = nextColor as "black" | "white";
  const positions = line.map(parseMove);
  if (
    verifyLine(
      board,
      attacker,
      positions,
      engine,
      NO_TIME,
      counterFourSearchLimitsWithTime(NO_TIME),
    )
  ) {
    return "verifyLine";
  }
  if (
    isWellFormedLine(board, attacker, positions) &&
    (await holdsAgainstCounterFours(history, line, (moves) =>
      rapfiMate(client, moves),
    ))
  ) {
    return "rapfi";
  }
  return null;
}

async function main(): Promise<void> {
  const candidatesPath = fileURLToPath(
    new URL("../data/early-mate-candidates.json", import.meta.url),
  );
  const candidates = JSON.parse(
    readFileSync(candidatesPath, "utf8"),
  ) as EarlyMateCandidate[];
  const redo = process.argv.includes("--all");
  const onDisk: BakedLines = existsSync(LINES_PATH)
    ? (JSON.parse(readFileSync(LINES_PATH, "utf8")) as BakedLines)
    : {};
  // --all では使い回さない（途中で止まったときの書き戻しには onDisk を使う）
  const saved: BakedLines = redo ? {} : onDisk;

  const engine = new WasmSearchEngine(await loadWasmModule());
  await preloadThreatWasm();
  await preloadForbiddenWasm();
  // 応答待ちの上限は生成時に決まるので、いちばん長い思考時間に合わせる
  const client = new RapfiClient({
    turnTimeoutMs: TURN_MS[0],
    timeoutMs: Math.max(...TURN_MS) + 5000,
  });
  await client.start();

  const lines: BakedLines = {};
  const failures: string[] = [];
  try {
    for (const problem of selectProblems(candidates)) {
      for (const mistake of problem.mistakes) {
        const history = `${problem.moves} ${mistake.move}`;
        const key = lineKey(history);
        const known = saved[key];
        if (known?.split(" ").length === mistake.mate) {
          lines[key] = known;
          continue;
        }
        const tried: string[] = [];
        let found: string[] | null = null;
        let checkedBy = "";
        for (const ms of TURN_MS) {
          client.setTurnTimeout(ms);
          const line = await rapfiWinLine(
            history,
            (moves) => askRapfi(client, moves),
            endsInMate,
          );
          tried.push(`${ms}ms: ${line?.join(" ") ?? "手順なし"}`);
          if (line?.length !== mistake.mate) {
            continue;
          }
          const checked = await checkLine(client, engine, history, line);
          if (checked) {
            found = line;
            checkedBy =
              checked === "rapfi" ? "（反撃の四は Rapfi で確認）" : "";
            break;
          }
          tried.push("  検査を通らない");
        }
        const label = `問 ${problem.id} 誤着 ${mistake.move}（${mistake.mate} 手）`;
        if (!found) {
          failures.push(`${label} ${history}\n    ${tried.join("\n    ")}`);
          console.log(`${label}: 合う手順なし\n    ${tried.join("\n    ")}`);
          continue;
        }
        const text = found.join(" ");
        lines[key] = toStoredLine(history, text);
        console.log(`${label}: ${text}${checkedBy}`);
      }
    }
  } catch (error) {
    // 途中で止まっても、取り終えた分は残す（まだ見ていない局面は保存済みのまま）
    writeFileSync(LINES_PATH, `${JSON.stringify({ ...onDisk, ...lines })}\n`);
    throw error;
  } finally {
    await client.close();
  }
  writeFileSync(LINES_PATH, `${JSON.stringify(lines)}\n`);
  if (failures.length > 0) {
    console.error(`手順を焼き込めなかった局面:\n${failures.join("\n")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
