/**
 * 石の上の文字を、字の形の上下の中心で石の中心に合わせる
 *
 * Konva の Text は verticalAlign: "middle" で、字体の箱（"M" の fontBoundingBox。
 * ディセンダーの分を含む高さ）の中心を合わせる。数字にはディセンダーが無いので、
 * 字体によって上下にずれる（同じ大きさで、字体により上に 5% から下に 2% ほど）。
 * 実際の字の形の上端・下端を測り、そのずれを打ち消す量を返す。
 *
 * 前提: Text の lineHeight・padding は既定値で、height は fontSize と同じ。
 * Konva.legacyTextRendering が true のとき（textBaseline: middle で描く）は補正しない。
 * 字体は総称（monospace など、システムの字体）なので、読み込み待ちは要らない。
 * Web フォントに替えるときは、document.fonts.ready の後に cache を捨てること。
 */
import Konva from "konva";

interface GlyphFont {
  fontSize: number;
  fontFamily: string;
  fontStyle: string;
}

/** 測るときの大きさ。補正量は大きさに比例するので、この大きさで測って縮める */
const MEASURE_SIZE = 100;
/** fontBoundingBox が無い環境で Konva が使う値（MEASURE_SIZE のとき） */
const KONVA_FALLBACK_ASCENT = 91;
const KONVA_FALLBACK_DESCENT = 21;

/** 測るための canvas（初めて測るときに作る。作れない環境では null） */
let context: CanvasRenderingContext2D | null | undefined = undefined;
/** 字体と文字 → MEASURE_SIZE での補正量 */
const cache = new Map<string, number>();

function measure(text: string, font: GlyphFont): number {
  if (context === undefined) {
    context =
      typeof document === "undefined"
        ? null
        : document.createElement("canvas").getContext("2d");
  }
  if (!context) {
    return 0;
  }
  context.font = `${font.fontStyle} ${MEASURE_SIZE}px ${font.fontFamily}`;
  context.textBaseline = "alphabetic";
  const box = context.measureText("M");
  const glyph = context.measureText(text);
  // Konva と同じく、字体の箱が測れなければ決め打ちの値を使う
  const boxAscent = box.fontBoundingBoxAscent ?? KONVA_FALLBACK_ASCENT;
  const boxDescent = box.fontBoundingBoxDescent ?? KONVA_FALLBACK_DESCENT;
  // Konva は字体の箱の中心を合わせる。字の形の中心はそこから
  // (箱の上 − 箱の下)/2 − (字の上 − 字の下)/2 だけ上にある
  const shift =
    (glyph.actualBoundingBoxAscent - glyph.actualBoundingBoxDescent) / 2 -
    (boxAscent - boxDescent) / 2;
  return Number.isFinite(shift) ? shift : 0;
}

/**
 * Konva の Text の y に足す量（px）。正なら下へずらす。
 * 測れない環境（canvas が無い、字の形を測れない）では 0。
 */
export function glyphCenterShift(text: string, font: GlyphFont): number {
  if (Konva.legacyTextRendering) {
    return 0;
  }
  const key = `${font.fontStyle}|${font.fontFamily}|${text}`;
  let shift = cache.get(key);
  if (shift === undefined) {
    shift = measure(text, font);
    cache.set(key, shift);
  }
  return (shift * font.fontSize) / MEASURE_SIZE;
}
