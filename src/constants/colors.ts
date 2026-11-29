/**
 * Konva用色定数
 * CSS変数が使えないKonva描画で使用する色を集約
 */
export const BOARD_COLORS = {
  background: "#DEB887",
  grid: "#000000",
  label: "#333333",
  stoneBlack: "#000000",
  stoneWhite: "#ffffff",
  stoneWhiteStroke: "#000000",
  markAccent: "#37abdf",
  markFill: "rgba(95, 222, 236, 0.3)",
  /** マークラベルの縁取り（盤の線や星と重なっても読めるように） */
  markLabelOutline: "#ffffff",
  previewStroke: "#FFD700",
  cursorCorner: "#37abdf",
  starPoint: "#000000",
} as const;
