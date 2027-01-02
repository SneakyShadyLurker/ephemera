import type { FaceValues } from "@ephemera/core";
import { areaNormals, type BodyModel, smooth } from "./model.ts";

/** Separate progressions for loss of upper cheek volume, descent of
 * the lower cheek, fine folding and later, deeper creases. The same
 * person's regional timing stays fixed through changes of age. */
export function facialAge(years: number, seed: number) {
  let state = seed ^ 0x7d26c34b;
  function draw() {
    state = Math.imul(state ^ (state >>> 16), 0x7feb352d);
    state = Math.imul(state ^ (state >>> 15), 0x846ca68b);
    return ((state ^ (state >>> 16)) >>> 0) / 0x100000000;
  }
  const course = (from: number, to: number) =>
    smooth(from, to, years + (draw() - 0.5) * 8) * (0.72 + 0.56 * draw());
  return {
    youth: 1 - smooth(18, 34, years),
    volume: course(26, 73),
    descent: course(35, 80),
    fine: course(23, 64),
    deep: course(41, 77),
  };
}

/** A soft pin around measurements avoids moving a landmark with its
 * surrounding tissue or dimpling a single vertex. */
export function ageWeights(model: BodyModel, anchors: ReadonlySet<number>) {
  const {
    template: t,
    facial: { vertices, lining },
  } = model;
  return Float32Array.from(lining, (inside, i) => {
    const j = 3 * vertices[i]!;
    if (inside || t[j + 1]! < 1.49 || t[j + 1]! > 1.68 || t[j + 2]! < 0.038) return 0;
    let dist = 0.019 ** 2;
    for (const v of anchors) {
      const k = 3 * v;
      dist = Math.min(
        dist,
        (t[j]! - t[k]!) ** 2 + (t[j + 1]! - t[k + 1]!) ** 2 + (t[j + 2]! - t[k + 2]!) ** 2,
      );
    }
    return smooth(0, 0.019, Math.sqrt(dist));
  });
}

/** Move soft tissue over the fixed bony landmarks. For a fitted face
 * use only the change since fitting, so it has no second age at rest. */
export function ageSurface(
  model: BodyModel,
  delta: Float32Array,
  years: number,
  seed: number,
  fat: number,
  weights: Float32Array,
  fixed: FaceValues,
  from?: number,
) {
  const lipsLocked = fixed.lips !== undefined || fixed.lipRatio !== undefined;
  const browLocked = fixed.browHeight !== undefined || fixed.browTail !== undefined;
  const now = facialAge(years, seed);
  const was = from === undefined ? undefined : facialAge(from, seed);
  const youth = now.youth - (was?.youth ?? 0);
  const volume = now.volume - (was?.volume ?? 0);
  const descent = now.descent - (was?.descent ?? 0);
  const fullness = smooth(12, 46, fat);
  const loss = volume * (1.25 - 0.6 * fullness);
  const sag = descent * (0.71 + 0.64 * fullness);
  const normals = areaNormals(
    model.template.map((x, i) => x + delta[i]!),
    model.skinQuads,
    model.skinCount,
  );
  const {
    template,
    facial: { vertices, lining },
  } = model;
  for (let i = 0; i < lining.length; i++) {
    const support = weights[i]!;
    const j = 3 * vertices[i]!;
    const x = template[j]! * 1000,
      u = Math.abs(x),
      h = template[j + 1]! * 1000,
      d = template[j + 2]! * 1000;
    if (h < 1490 || h > 1680 || d < 38) continue;
    // Compress both sides of the lip contact and the inner lining
    // together around the neutral seam. Keep the corners in place.
    if (!lipsLocked && u < 26 && Math.abs(h - 1533) < 21 && d > 120) {
      const field = smooth(26, 12, u) * smooth(21, 9, Math.abs(h - 1533)) * smooth(120, 139, d);
      delta[j + 1]! += 0.001 * (h - 1533) * field * (0.055 * youth - 0.16 * volume);
    }
    if (!support) continue;
    const lateral = smooth(15, 35, u) * smooth(81, 62, u) * smooth(38, 88, d);
    const lobe = (cx: number, cy: number, rx: number, ry: number) =>
      Math.exp(-(((u - cx) / rx) ** 2 + ((h - cy) / ry) ** 2));
    const tether = smooth(18, 27, u + (h - 1560) * 0.36);
    const cheek = lobe(39, 1568, 25, 22) * lateral * smooth(1598, 1581, h) * tether;
    // Keep the orbital rim outside the hollow. The outer brow descends
    // along the skin, tapering to zero above the highest lid vertex
    // (1607.8 mm). The mobile hood is added in the expression pass.
    const temple =
      fixed.hollowTemples === undefined ? lobe(62, 1624, 13, 23) * lateral * smooth(49, 58, u) : 0;
    const brow = browLocked
      ? 0
      : lobe(47, 1618 - 0.35 * (u - 47), 14, 11) *
        smooth(34, 43, u) *
        smooth(1609.5, 1617, h) *
        smooth(78, 108, d);
    const lower = lobe(44, 1523, 18, 24) * lateral * smooth(1490, 1508, h);
    const hollow = lobe(51, 1545, 13, 16) * lateral;
    const preJowl = lobe(30, 1512, 8, 14) * smooth(1490, 1507, h) * smooth(80, 115, d);
    const outward =
      (1.55 * youth - 2.25 * loss) * cheek +
      (0.65 * youth - 1.95 * loss) * temple +
      sag * (1.8 * lower - 0.78 * preJowl) -
      1.5 * loss * hollow;
    const slide = 0.65 * youth * cheek - sag * (2.45 * cheek + 2.9 * lower) - 1.95 * descent * brow;
    // Project the vertical slide onto the local tangent plane.
    const normal = outward - slide * normals[j + 1]!;
    for (let k = 0; k < 3; k++)
      delta[j + k]! += support * 0.001 * (normal * normals[j + k]! + (k === 1 ? slide : 0));
  }
}
