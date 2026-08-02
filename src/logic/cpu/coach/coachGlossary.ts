/**
 * 連珠用語のグロス（初学者向け一言説明）
 *
 * docs/coach-mode/07-explanation-views.md（用語パネルの節）。
 *
 * 初学者は「四追い」「活三」などの連珠用語を知らない前提で、解説に登場する
 * 用語を右側の用語パネルに一覧で示す。パネルは受動表示（見るかどうかは
 * プレイヤー次第）なので、セリフの初出判定のような「1局1回」の制限はしない。
 * 説明対象は確立した連珠用語のみ（造語は載せない）。
 */

/**
 * 用語 → パネル向けの短い体言止め説明。確立した連珠用語のみ。
 *
 * セリフ（「〜だよ。」）ではなく、パネルに収まる体言止めで書く。
 */
export const COACH_GLOSSARY: Record<string, string> = {
  活三: "両はしが空いた三。次に止められない四になる",
  達四: "両はしが空いた四。もう止められない",
  四三: "四と活三を同時に作る決め手",
  四追い: "四を連続して打ち五まで行く勝ち筋",
  追い詰め: "三と四を続けて四三で仕留める勝ち筋",
  ミセ手: "次に四三を作ると見せる手",
  両ミセ: "四三の狙いを二つ同時に見せる手",
};

/** 用語の定義順（`termsIn` が返す順）。 */
const GLOSSARY_TERMS = Object.keys(COACH_GLOSSARY);

/**
 * テキスト列に現れる用語をすべて（定義順で）返す（純関数）。
 *
 * パネルは受動表示なので上限は設けない。1局1回のような「説明済み」概念も
 * 持たない（呼び出し側は表示中のセリフから毎回求め直す）。
 */
export function termsIn(texts: string[]): { term: string; text: string }[] {
  const combined = texts.join("");
  const found: { term: string; text: string }[] = [];
  for (const term of GLOSSARY_TERMS) {
    if (combined.includes(term)) {
      found.push({ term, text: COACH_GLOSSARY[term]! });
    }
  }
  return found;
}
