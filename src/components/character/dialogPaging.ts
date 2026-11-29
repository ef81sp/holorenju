/**
 * 小型の吹き出しのページ送り（純関数）
 *
 * 盤面拡大モードの右の列は狭いので、長いセリフは決まった行数ずつに区切って見せる。
 */

/** 中身の高さと 1 ページの高さから、ページ数を求める。 */
export function pageCountOf(contentHeight: number, pageHeight: number): number {
  if (pageHeight <= 0) {
    return 1;
  }
  // 計測の端数（1px 未満）でページを増やさない。
  return Math.max(1, Math.ceil((contentHeight - 1) / pageHeight));
}

/**
 * 送る操作の結果。
 *
 * 続きのページがあれば次のページへ。最後のページでは、次のセリフがあればそちらへ
 * 送り（`continued`）、無ければ先頭のページへ戻る。
 */
export function advancePage(
  page: number,
  pageCount: number,
  canContinue: boolean,
): { page: number; continued: boolean } {
  if (page < pageCount - 1) {
    return { page: page + 1, continued: false };
  }
  if (canContinue) {
    return { page, continued: true };
  }
  return { page: 0, continued: false };
}
