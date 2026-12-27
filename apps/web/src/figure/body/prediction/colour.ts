import type { Rgb } from "@ephemera/core";
import { untoned } from "../../render/tone.ts";
import { clamp } from "../model.ts";
import { type Box, type Photo, rgb, zoom } from "./detect.ts";
import type { Predict } from "./models.ts";
import type { Colours } from "./types.ts";

const SIDE = 256;
const CONTEXT = 2;
const linear = Float32Array.from({ length: 256 }, (_, i) =>
  i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4,
);
const light = ([r, g, b]: Rgb) => r * 0.2126 + g * 0.7152 + b * 0.0722;

/** Use actual colours near the median brightness. A few glints, eyes,
 * makeup, stray hairs or shaded pixels should not dictate the result. */
function band(samples: Rgb[], middle: number): Rgb {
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
function dye(sample: Rgb): Rgb {
  const radiance = untoned(sample);
  const channel = (i: 0 | 1 | 2) =>
    clamp(
      (radiance[i] - 0.016) / 1.09,
      Math.max(0.003, sample[i] * 0.42),
      Math.min(1, sample[i] * 1.4 + 0.004),
    );
  return [channel(0), channel(1), channel(2)];
}

/** Approximate the inverse of the studio's diffuse skin response under
 * neutral light. No single photograph can disambiguate albedo and lighting.
 * Decline to fit monochrome, badly clipped or strongly coloured light. */
function complexion(sample: Rgb) {
  const [r, g, b] = sample;
  const y = light(sample);
  if (
    y < 0.018 ||
    y > 0.83 ||
    r < 1.035 * g ||
    r < 1.05 * b ||
    b < 0.22 * g ||
    g < 0.24 * r ||
    b > 1.3 * g
  )
    return;
  const pigment = clamp(-Math.log(y / 0.61) / 2.22, 0, 1);
  const tone = pigment ** (1 / 1.35);
  // Rosy and golden differ in green relative to red and blue. A log ratio
  // is invariant to exposure until a channel clips.
  const undertone = clamp(2.4 * (Math.log((g * g) / (r * b)) + 0.18), -1, 1);
  return { tone, undertone, sample };
}

/** The six NHWC logits are background, hair, body skin, face, clothing and
 * accessories. Keep high-confidence pixels near this head, exclusive of
 * any closer neighbour. Sample the cheeks and forehead, away from the mouth. */
export async function colours(
  photo: Photo,
  face: Box,
  heads: readonly Box[],
  predict: Predict,
  roll = 0,
): Promise<Colours> {
  const crop = zoom(face, CONTEXT);
  const pixels = photo.crop(crop, SIDE);
  const [logits] = await predict(Float32Array.from(rgb(pixels, SIDE), (v) => v / 255));
  if (logits?.length !== 6 * SIDE * SIDE) throw new RangeError("Invalid segmentation");
  const skin: Rgb[] = [],
    hair: Rgb[] = [];
  const c = Math.cos(roll),
    s = Math.sin(roll);
  for (let i = 0; i < SIDE * SIDE; i++) {
    if (pixels[4 * i + 3]! < 250) continue;
    const dx = (((i % SIDE) + 0.5) / SIDE - 0.5) * CONTEXT;
    const dy = ((Math.floor(i / SIDE) + 0.5) / SIDE - 0.5) * CONTEXT;
    // Sample in the head's frame even when the subject leans sideways.
    const x = c * dx + s * dy,
      y = c * dy - s * dx;
    const ax = Math.abs(x);
    const cheek = ax > 0.11 && ax < 0.32 && y > 0 && y < 0.18;
    const forehead = ax < 0.21 && y > -0.39 && y < -0.25;
    const nearHair = ax < 0.75 && y > -0.92 && (y < -0.27 || (ax > 0.33 && y < 0.46));
    if (!cheek && !forehead && !nearHair) continue;
    const label = cheek || forehead ? 3 : 1;
    const score = logits[6 * i + label]!;
    let sum = 0;
    for (let k = 0; k < 6; k++) sum += Math.exp(logits[6 * i + k]! - score);
    if (!(sum < 1 / 0.76)) continue;
    const u = face.x + (0.5 + dx) * face.side,
      v = face.y + (0.5 + dy) * face.side;
    if (
      heads.some(
        (other) =>
          other !== face &&
          ((u - other.x) / other.side - 0.5) ** 2 + ((v - other.y) / other.side - 0.5) ** 2 <
            x * x + y * y,
      )
    )
      continue;
    const r = pixels[4 * i]!,
      g = pixels[4 * i + 1]!,
      b = pixels[4 * i + 2]!;
    if (Math.max(r, g, b) > 250) continue;
    (label === 3 ? skin : hair).push([linear[r]!, linear[g]!, linear[b]!]);
  }
  const result: Colours = {};
  if (skin.length >= 200) {
    skin.sort((a, b) => light(a) - light(b));
    const estimate = complexion(band(skin, 0.55));
    if (estimate) result.skin = estimate;
  }
  if (hair.length >= 240) {
    hair.sort((a, b) => light(a) - light(b));
    const sample = band(hair, 0.45);
    result.hair = { sample, root: dye(sample), tip: dye(band(hair, 0.65)) };
  }
  return result;
}
