/**
 * 連珠用語の初出グロス（初学者向け一言説明）
 *
 * docs/coach-mode/07-phase7-terminology.md（用語グロスの節）。
 *
 * 初学者は「四追い」「活三」などの連珠用語を知らない前提で、1局につき各用語の
 * 初出時だけ一言説明を挟む。説明対象は確立した連珠用語のみ（造語は載せない）。
 */

/** 用語 → 初学者向けの一言説明。確立した連珠用語のみ。 */
export const COACH_GLOSSARY: Record<string, string> = {
  活三: "活三は、両はしが空いた三のことだよ。次に止められない四になるんだ。",
  達四: "達四は、両はしが空いた四のこと。もう止められないんだ。",
  四三: "四三は、四と活三を同時に作る手。両方は受けられないから決め手になるんだ。",
  四追い: "四追いは、四を連続で打って相手に受けさせ続けたまま五まで行く勝ち筋だよ。",
  追い詰め: "追い詰めは、三と四を続けて最後は四三で仕留める勝ち筋だよ。",
  ミセ手: "ミセ手は、次に四三を作るぞと見せる手のことだよ。",
  両ミセ: "両ミセは、四三を作る狙いを二つ同時に見せる手。両方は受けられないんだ。",
};

/** 用語の定義順（`glossFor` が初出を判定する順）。 */
const GLOSSARY_TERMS = Object.keys(COACH_GLOSSARY);

/** 1回の解説でグロスする用語数の上限（吹き出しが増えすぎるのを防ぐ）。 */
const MAX_GLOSS_PER_TURN = 2;

/**
 * メッセージ本文中の初出用語を探し、未説明のものにグロス文を返す（純関数）。
 *
 * `explained` に既にある用語は返さない。1回の呼び出しで最大 {@link MAX_GLOSS_PER_TURN}
 * 個まで（3個以上重なったら {@link COACH_GLOSSARY} の定義順で先頭から採用）。
 */
export function glossFor(
  texts: string[],
  explained: ReadonlySet<string>,
): { term: string; text: string }[] {
  const combined = texts.join("");
  const found: { term: string; text: string }[] = [];
  for (const term of GLOSSARY_TERMS) {
    if (found.length >= MAX_GLOSS_PER_TURN) {
      break;
    }
    if (explained.has(term)) {
      continue;
    }
    if (combined.includes(term)) {
      found.push({ term, text: COACH_GLOSSARY[term]! });
    }
  }
  return found;
}
