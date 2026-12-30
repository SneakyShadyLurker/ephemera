import type { Rgb } from "@ephemera/core";
import { clamp } from "../model.ts";
import { detailsOf } from "./appearance.ts";
import { type Box, type Photo, rgb, zoom } from "./detect.ts";
import type { Measurement } from "./landmarks.ts";
import type { Predict } from "./models.ts";
import { band, dye, light, linear } from "./samples.ts";
import type { Colours } from "./types.ts";

const SIDE = 256;
const CONTEXT = 2;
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
  evidence?: { head: Measurement; mean: Float32Array },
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
  if (evidence) {
    const probability = (x: number, y: number, label: number) => {
      const u = Math.floor(((x - crop.x) * SIDE) / crop.side),
        v = Math.floor(((y - crop.y) * SIDE) / crop.side);
      if (!(u >= 0 && u < SIDE && v >= 0 && v < SIDE)) return 0;
      const j = 6 * (v * SIDE + u);
      let total = 0;
      for (let k = 0; k < 6; k++) total += Math.exp(logits[j + k]! - logits[j + label]!);
      return 1 / total;
    };
    const details = detailsOf(photo, evidence.head, evidence.mean, probability);
    if (details) result.details = details;
  }
  return result;
}
