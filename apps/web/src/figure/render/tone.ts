import type { Rgb } from "@ephemera/core";
import type { Backdrop } from "./studio.ts";

/*
 * What the darkroom's toning (`Darkroom`, step `show`) makes of a colour, and
 * the way back: the backdrop is lit like everything else, so for it to come
 * out in the page's own colours it has to start from what tones to them.
 */

type Matrix = readonly [Rgb, Rgb, Rgb];
const times = (m: Matrix, [r, g, b]: Rgb): Rgb =>
  m.map((row) => row[0] * r + row[1] * g + row[2] * b) as unknown as Rgb;
const each = (c: Rgb, f: (v: number, i: number) => number): Rgb => c.map(f) as unknown as Rgb;

const TO_REC2020: Matrix = [
  [0.6274, 0.3293, 0.0433],
  [0.0691, 0.9195, 0.0113],
  [0.0164, 0.088, 0.8956],
];
const FROM_REC2020: Matrix = [
  [1.6605, -0.5876, -0.0728],
  [-0.1246, 1.1329, -0.0083],
  [-0.0182, -0.1006, 1.1187],
];
const INSET: Matrix = [
  [0.856627153315983, 0.0951212405381588, 0.0482516061458583],
  [0.137318972929847, 0.761241990602591, 0.101439036467562],
  [0.11189821299995, 0.0767994186031903, 0.811302368396859],
];
const OUTSET: Matrix = [
  [1.1271005818144368, -0.11060664309660323, -0.016493938717834573],
  [-0.1413297634984383, 1.157823702216272, -0.016493938717834257],
  [-0.14132976349843826, -0.11060664309660294, 1.2519364065950405],
];

/** AgX as three.js fits it, then the darkroom's own saturation and gamma: linear in, linear out. */
export function toned(colour: Rgb): Rgb {
  const inset = times(
    INSET,
    times(
      TO_REC2020,
      each(colour, (v) => v * 1.12),
    ),
  );
  const curved = each(inset, (v) => {
    const x = Math.min(1, Math.max(0, (Math.log2(Math.max(v, 1e-10)) + 12.47393) / 16.5));
    const x2 = x * x;
    const x4 = x2 * x2;
    return (
      15.5 * x4 * x2 -
      40.14 * x4 * x +
      31.96 * x4 -
      6.868 * x2 * x +
      0.4298 * x2 +
      0.1191 * x -
      0.00232
    );
  });
  const back = each(times(OUTSET, curved), (v) => Math.max(0, v) ** 2.2);
  const out = each(times(FROM_REC2020, back), (v) => Math.min(1, Math.max(0, v)));
  const grey = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
  return each(out, (v) => Math.max(0, grey + 1.2 * (v - grey)) ** 1.09);
}

/** The light that tones to a colour, found by correcting a guess. */
export function untoned(wanted: Rgb): Rgb {
  let light = wanted;
  for (let i = 0; i < 40; i++) {
    const now = toned(light);
    light = each(light, (v, k) =>
      Math.min(12, Math.max(1e-4, (v * ((wanted[k] ?? 0) + 1e-4)) / ((now[k] ?? 0) + 1e-4))),
    );
  }
  return light;
}

const linear = (byte: number): number => {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const blend = (a: Rgb, b: Rgb, share: number): Rgb =>
  each(a, (v, k) => v + ((b[k] ?? 0) - v) * share);

/** The studio in the page's colours: lit in the middle, falling back to the page towards the edge. */
export function backdropOf(canvas: Rgb, ink: Rgb, dark: boolean): Backdrop {
  const [page, text] = [each(canvas, linear), each(ink, linear)];
  const middle = dark ? blend(page, text, 0.13) : blend(page, [0.8, 0.8, 0.8], 0.25);
  const rim = dark ? blend(page, text, 0.012) : blend(page, text, 0.3);
  return { centre: untoned(middle), edge: untoned(rim) };
}

/** Any CSS colour of the page as sRGB bytes, by painting one pixel with it. */
function bytesOf(css: string): Rgb {
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  if (context === null) return [128, 128, 128];
  context.fillStyle = css;
  context.fillRect(0, 0, 1, 1);
  const [r = 128, g = 128, b = 128] = context.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** The backdrop for the colours an element stands in now. */
export function backdropAt(element: Element): Backdrop {
  const style = getComputedStyle(element);
  const canvas = bytesOf(style.backgroundColor);
  const ink = bytesOf(style.color);
  const light = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return backdropOf(canvas, ink, light(canvas) < light(ink));
}
