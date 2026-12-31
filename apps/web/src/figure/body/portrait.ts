import { type DensePortrait, registerHead } from "./dense.ts";
import { type BodyModel, headFade, smooth } from "./model.ts";
import { protectSurface } from "./surface.ts";

/** Metres any point of the head may move from the person's own. */
const LIMIT = 0.008;

/** The displacement of one person's standing head towards a fitted portrait, in metres. */
export function fitPortrait(
  model: BodyModel,
  skin: Float32Array,
  portrait: DensePortrait,
  edits?: Float32Array,
): Float32Array {
  const { vertices } = model.facial;
  const delta = registerHead(model, skin, portrait);
  // Fade into the neck and scalp before limiting any displacement.
  let peak = 0,
    globePeak = 0;
  const firstEye = model.facial.lining.length;
  for (let i = 0; i < vertices.length; i++) {
    const t = 3 * vertices[i]!;
    const y = model.template[t + 1]!;
    const fade = headFade(y) * smooth(0.022, 0.052, model.template[t + 2]!);
    for (let j = 0; j < 3; j++) {
      if (edits) delta[3 * i + j]! += (edits[t + j]! * portrait.seam[i]!) / 255;
      delta[3 * i + j]! *= fade;
    }
    const r = Math.hypot(delta[3 * i]!, delta[3 * i + 1]!, delta[3 * i + 2]!);
    peak = Math.max(peak, r);
    if (i >= firstEye) globePeak = Math.max(globePeak, r);
  }
  if (!Number.isFinite(peak)) throw new RangeError("Unstable portrait fit");
  if (peak > LIMIT) {
    // An extreme displacement deep inside the mouth must not dilute an
    // unrelated nose, jaw or brow with the procedural identity. Round the
    // transition with a quadratic tangent to the identity and the ceiling.
    // Both globes share one gain, preserving their shape and relative size.
    const half = Math.min(0.0015, peak - LIMIT);
    const start = LIMIT - half;
    const globeGain = globePeak > LIMIT ? LIMIT / globePeak : 1;
    for (let i = 0; i < vertices.length; i++) {
      const k = 3 * i;
      let gain = globeGain;
      if (i < firstEye) {
        const r = Math.hypot(delta[k]!, delta[k + 1]!, delta[k + 2]!);
        if (r <= start) continue;
        gain = r >= LIMIT + half ? LIMIT / r : 1 - (r - start) ** 2 / (4 * half * r);
      }
      for (let j = k; j < k + 3; j++) delta[j]! *= gain;
    }
  }
  protectSurface(model, delta, { skin, seam: portrait.seam, limit: LIMIT });
  return delta;
}
