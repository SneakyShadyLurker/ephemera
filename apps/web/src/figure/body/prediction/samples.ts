import type { Rgb } from "@ephemera/core";
import { untoned } from "../../render/tone.ts";
import { clamp } from "../model.ts";

export const linear = Float32Array.from({ length: 256 }, (_, i) =>
  i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4,
);
export const light = ([r, g, b]: Rgb) => r * 0.2126 + g * 0.7152 + b * 0.0722;

/** Use actual colours near the median brightness. A few glints, eyes,
 * makeup, stray hairs or shaded pixels should not dictate the result. */
export function band(samples: Rgb[], middle: number): Rgb {
  const values = samples.slice(
    Math.floor(samples.length * (middle - 0.1)),
    Math.ceil(samples.length * (middle + 0.1)),
  );
  const median = (k: number) => values.map((p) => p[k]!).sort((a, b) => a - b)[values.length >> 1]!;
  return [median(0), median(1), median(2)];
}

/** A photograph already includes light scattered by the fibres. Undo the
 * studio's tone curve and allow for the sheen and diffuse gain at the
 * crown in HairLighting. Bound the correction so a clipped channel or
 * coloured light cannot turn a dark lock black or bleach a dyed one. */
export function dye(sample: Rgb): Rgb {
  const radiance = untoned(sample);
  const channel = (i: 0 | 1 | 2) =>
    clamp(
      (radiance[i] - 0.016) / 1.09,
      Math.max(0.003, sample[i] * 0.42),
      Math.min(1, sample[i] * 1.4 + 0.004),
    );
  return [channel(0), channel(1), channel(2)];
}
