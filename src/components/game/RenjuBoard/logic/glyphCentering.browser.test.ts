/**
 * 石の数字が、字体に依らず石の中心に来るか（描いた画素で確かめる）
 */
import Konva from "konva";
import { expect, it } from "vitest";

import { glyphCenterShift } from "./glyphCentering";

/** Konva で text を、中心 (100, 100) の箱に描き、黒い画素の縦の中心を返す。 */
function drawnCenterY(text: string, fontFamily: string, shift: number): number {
  const container = document.createElement("div");
  document.body.append(container);
  const stage = new Konva.Stage({ container, width: 200, height: 200 });
  const layer = new Konva.Layer();
  stage.add(layer);
  const fontSize = 100;
  layer.add(
    new Konva.Text({
      x: 0,
      y: 100 - fontSize / 2 + shift,
      width: 200,
      height: fontSize,
      text,
      fontSize,
      fontFamily,
      fontStyle: "bold",
      fill: "#000",
      align: "center",
      verticalAlign: "middle",
    }),
  );
  layer.draw();
  const canvas = layer.getCanvas()._canvas;
  const context = canvas.getContext("2d");
  const ratio = canvas.width / 200;
  const data = context?.getImageData(0, 0, canvas.width, canvas.height).data;
  let top = Infinity;
  let bottom = -1;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if ((data?.[(y * canvas.width + x) * 4 + 3] ?? 0) > 128) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }
  stage.destroy();
  container.remove();
  return (top + bottom + 1) / 2 / ratio;
}

it("字体ごとの数字の上下のずれを打ち消し、石の中心に描く", () => {
  for (const font of ["monospace", "Courier New", "Menlo", "sans-serif"]) {
    for (const text of ["1", "38"]) {
      const shift = glyphCenterShift(text, {
        fontSize: 100,
        fontFamily: font,
        fontStyle: "bold",
      });
      expect(
        Math.abs(drawnCenterY(text, font, shift) - 100),
        `${font} ${text}`,
      ).toBeLessThanOrEqual(1);
    }
  }
});
