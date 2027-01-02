import { type DensePortrait, registerHead } from "./dense.ts";
import { type BodyModel, clamp, mix, smooth } from "./model.ts";
import { protectSurface } from "./surface.ts";

/** Metres any point of the head may move from the person's own. */
const LIMIT = 0.008;

/** Match the visible mandibular border, then continue its motion over
 * the unobserved side of the jaw. Solve for displacements, never smooth
 * the skin itself. The throat, central underside and scalp stay pinned. */
function joinJaw(model: BodyModel, seam: Uint8Array, delta: Float32Array) {
  const {
    template,
    skinQuads,
    facial: { local, vertices },
  } = model;
  const band = new Map<number, number[]>();
  for (let i = 0; i < vertices.length; i++) {
    const t = 3 * vertices[i]!;
    if (
      seam[i] === 255 ||
      Math.abs(template[t]!) < 0.015 ||
      template[t + 1]! < 1.477 ||
      template[t + 1]! > 1.56 ||
      template[t + 2]! < 0.02
    )
      continue;
    band.set(i, []);
  }
  for (let j = 0; j < skinQuads.length; j++) {
    const i = local[skinQuads[j]!]!;
    const near = band.get(i);
    if (!near) continue;
    const u = local[skinQuads[j % 4 === 3 ? j - 3 : j + 1]!]!;
    if (u >= 0) near.push(u);
  }
  // The fitted edge is about four rings from the fixed neck. Relax both
  // directions of each strip without projecting any neck point onto the face.
  const initial = delta.slice();
  for (let pass = 0; pass < 12; pass++)
    for (const [i, near] of band) {
      if (!near.length) continue;
      for (let d = 0; d < 3; d++) {
        let sum = 0;
        for (const u of near) sum += delta[3 * u + d]!;
        delta[3 * i + d] = sum / near.length;
      }
    }
  // Fade once. Repeating the fade during relaxation would pinch the
  // underside inward where the side strips meet the central strips.
  for (const i of band.keys()) {
    const v = 3 * vertices[i]!;
    const weight =
      smooth(1.477, 1.493, template[v + 1]!) *
      smooth(0.015, 0.027, Math.abs(template[v]!)) *
      smooth(0.02, 0.04, template[v + 2]!);
    for (let j = 3 * i; j < 3 * i + 3; j++) delta[j] = mix(initial[j]!, delta[j]!, weight);
    seam[i] = Math.round(mix(seam[i]!, 255, weight));
  }
}

/** A portrait can pull the hidden underside down farther than the chin itself.
 * Carry the fitted chin's displacement back to the fixed throat along each
 * strip of quads. A linear offset in depth preserves the height of each
 * point relative to the line from throat to chin in profile. */
function blendUnderChin(
  { template, skinQuads, facial: { local } }: BodyModel,
  skin: Float32Array,
  seam: Uint8Array,
  delta: Float32Array,
) {
  // On the lower jaw the forward edges span about 5 mm in depth. Edges
  // across the jaw span less than 3 mm. Each interior edge runs both ways.
  const forward = new Map<number, number>();
  for (let i = 0; i < skinQuads.length; i++) {
    const v = skinQuads[i]!;
    const y = template[3 * v + 1]!;
    if (y < 1.475 || y > 1.505 || Math.abs(template[3 * v]!) > 0.04) continue;
    const w = skinQuads[i % 4 === 3 ? i - 3 : i + 1]!;
    if (template[3 * w + 2]! - template[3 * v + 2]! > 0.003 && seam[local[w]!]) forward.set(v, w);
  }

  // The six edges from the seam to the turn of the chin span about 31 mm
  // at the midline. Fade to the sides inside the strips carrying the
  // left and right jaw landmarks, which start 25 mm from the midline.
  const steps = 6;
  for (const neck of forward.keys()) {
    if (seam[local[neck]!] !== 0 || template[3 * neck + 2]! < 0.085) continue;
    const weight = smooth(0.025, 0.013, Math.abs(template[3 * neck]!));
    if (!weight) continue;
    const strip = [neck];
    for (let i = 0; i < steps; i++) {
      const next = forward.get(strip[i]!);
      if (next === undefined) break;
      strip.push(next);
    }
    const chin = strip[steps];
    if (chin === undefined) continue;
    const start = skin[3 * neck + 2]!;
    const span = skin[3 * chin + 2]! - start;
    if (span <= 0) continue;
    const offset = 3 * local[chin]!;
    for (let i = 1; i < steps; i++) {
      const v = strip[i]!;
      const t = clamp((skin[3 * v + 2]! - start) / span, 0, 1);
      for (let j = 0; j < 3; j++) {
        const k = 3 * local[v]! + j;
        const travel = mix(delta[3 * local[neck]! + j]!, delta[offset + j]!, t);
        delta[k] = mix(delta[k]!, travel, weight);
      }
    }
  }
}

/** The displacement of one person's standing head towards a fitted portrait, in metres. */
export function fitPortrait(
  model: BodyModel,
  skin: Float32Array,
  portrait: DensePortrait,
  edits?: Float32Array,
): Float32Array {
  const { vertices } = model.facial;
  // Preserve the full fit through the eight lateral contour landmarks.
  // Use a private mask: the same portrait can be reused on another build.
  const seam = portrait.seam.map((value, i) => {
    const x = Math.abs(model.template[3 * vertices[i]!]!);
    return Math.round(mix(value, Math.min(255, value / 0.43), smooth(0.019, 0.025, x)));
  });
  const delta = registerHead(model, skin, { ...portrait, seam });
  // Fade into the neck and scalp before limiting any displacement.
  let peak = 0,
    globePeak = 0;
  const firstEye = model.facial.lining.length;
  for (let i = 0; i < vertices.length; i++) {
    const t = 3 * vertices[i]!;
    const y = model.template[t + 1]!;
    // The auricle reaches behind the cheek. Fade behind it and above
    // the hairline, leaving the crown and back of the skull unchanged.
    const fade =
      smooth(1.46, 1.482, y) *
      smooth(1.709, 1.684, y) *
      smooth(-0.027, 0.013, model.template[t + 2]!);
    for (let j = 0; j < 3; j++) {
      if (edits) delta[3 * i + j]! += (edits[t + j]! * seam[i]!) / 255;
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
  joinJaw(model, seam, delta);
  blendUnderChin(model, skin, portrait.seam, delta);
  protectSurface(model, delta, { skin, seam, limit: LIMIT });
  return delta;
}
