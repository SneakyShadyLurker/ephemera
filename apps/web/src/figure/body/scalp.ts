import { type BodyModel, clamp, mix, smooth } from "./model.ts";
import type { Vec } from "./vec.ts";

/*
 * Where hair grows on a head. Everything here is measured on the template,
 * in metres, so it fits every head that is made from it.
 */

/** The middle of the skull, the whorl its hair turns around, and the top of it. */
export const SKULL: Vec = [0, 1.609, 0.033];
export const WHORL: Vec = [0.011, 1.698, -0.012];
export const CROWN = 1.708;

/**
 * The hairline as heights by the angle around the head from the front: the
 * forehead, the corner and the point of the temple, down the sideburn, over
 * the ear, behind it and along the nape.
 */
const LINE: readonly (readonly [angle: number, height: number])[] = [
  [0, 1.67],
  [12, 1.6715],
  [26, 1.673],
  [38, 1.668],
  [46, 1.654],
  [52, 1.64],
  [57, 1.6275],
  [62, 1.614],
  [66, 1.594],
  [69, 1.576],
  [73, 1.5675],
  [79, 1.569],
  [84, 1.588],
  [90, 1.605],
  [97, 1.6105],
  [104, 1.606],
  [111, 1.592],
  [117, 1.575],
  [124, 1.558],
  [132, 1.546],
  [145, 1.536],
  [160, 1.53],
  [180, 1.527],
];

/** Degrees between two heights of the table that both the roots and the skin's shader read. */
export const HAIRLINE_STEP = 2;
export const HAIRLINE: readonly number[] = Array.from(
  { length: 180 / HAIRLINE_STEP + 1 },
  (_, n) => {
    const angle = n * HAIRLINE_STEP;
    const i = clamp(LINE.findIndex(([at]) => at >= angle) - 1, 0, LINE.length - 2);
    const at = (k: number) => LINE[clamp(k, 0, LINE.length - 1)]!;
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const span = x2 - x1;
    const t = (angle - x1) / span;
    // Cubic between the marks, with the slope the neighbours suggest.
    const a = ((y2 - y0) / (x2 - x0)) * span;
    const b = ((y3 - y1) / (x3 - x1)) * span;
    const [t2, t3] = [t * t, t * t * t];
    return (
      y1 * (2 * t3 - 3 * t2 + 1) + a * (t3 - 2 * t2 + t) + y2 * (3 * t2 - 2 * t3) + b * (t3 - t2)
    );
  },
);

/** Degrees around the head from the front, the same to either side. */
export const bearing = (x: number, z: number): number =>
  (Math.atan2(Math.abs(x), z - 0.03) * 180) / Math.PI;

/** Metres inside the hairline, measured across it wherever it runs steeply. */
export function insideHair(x: number, y: number, z: number): number {
  const at = bearing(x, z) / HAIRLINE_STEP;
  const i = Math.min(HAIRLINE.length - 2, Math.floor(at));
  const [low, high] = [HAIRLINE[i]!, HAIRLINE[i + 1]!];
  const run = Math.max(0.03, Math.hypot(x, z - 0.03)) * HAIRLINE_STEP * (Math.PI / 180);
  return (y - mix(low, high, at - i)) / Math.hypot(1, (high - low) / run);
}

/** The hairline a person has: irregular, with a peak in the middle, and `recession` at the temples. */
export function margin([x, y, z]: Vec, recession: number): number {
  const side = Math.abs(x);
  const temples = smooth(0, 0.048, side) * smooth(0.087, 0.055, side);
  return (
    insideHair(x, y, z) +
    0.0011 * Math.sin(243 * x + 155 * z) +
    0.0008 * Math.sin(611 * x - 397 * y) +
    smooth(0.05, 0.11, z) * (0.0025 * smooth(0.023, 0, side) - recession * (0.38 + temples))
  );
}

/** A part bends a little on its way from the hairline back to the whorl, where it ends. */
export const partAt = (part: number, z: number): number =>
  mix(WHORL[0], part, smooth(WHORL[2], 0.045, z)) +
  0.0014 * Math.sin(61 * z) +
  0.0005 * Math.sin(198 * z);

/** Where someone's head stands beside the template's: it is moved and scaled, never turned. */
export class Head {
  readonly scale: number;
  private readonly own: Vec;
  private readonly template: Vec;

  constructor(model: BodyModel, skin: Float32Array) {
    const T = model.template;
    const own: Vec = [0, 0, 0];
    const template: Vec = [0, 0, 0];
    const skull: number[] = [];
    for (let v = 0; v < model.skinCount; v++) if (T[3 * v + 1]! > 1.56) skull.push(v);
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        own[k]! += skin[4 * v + k]! / skull.length;
        template[k]! += T[3 * v + k]! / skull.length;
      }
    }
    let both = 0;
    let alone = 0;
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        const t = T[3 * v + k]! - template[k]!;
        both += t * (skin[4 * v + k]! - own[k]!);
        alone += t * t;
      }
    }
    this.scale = both / alone;
    this.own = own;
    this.template = template;
  }

  toBody(t: Vec): Vec {
    return t.map((v, k) => this.own[k]! + this.scale * (v - this.template[k]!)) as Vec;
  }

  toTemplate(p: Vec): Vec {
    return p.map((v, k) => this.template[k]! + (v - this.own[k]!) / this.scale) as Vec;
  }
}
