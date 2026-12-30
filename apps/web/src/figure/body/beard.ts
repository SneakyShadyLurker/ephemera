import type { FigureBeard } from "@ephemera/core";
import { random } from "./face.ts";
import { type BodyModel, clamp, long, smooth } from "./model.ts";
import { empty, plant, type SkinSurfaceSource, type Strands } from "./plant.ts";
import type { Vec } from "./vec.ts";
import type { Work } from "./work.ts";

/** How much beard grows at a point of the template, by its cut. */
const BEARD_AREAS: Partial<
  Record<FigureBeard, { length: number; area: (x: number, y: number) => number }>
> = {
  moustache: { length: 0.013, area: (x, y) => (y > 1.543 && y < 1.555 && x < 0.03 ? 1 : 0) },
  goatee: {
    length: 0.02,
    area: (x, y) =>
      x < 0.028 && (y < 1.519 || y > 1.543) && y > 1.482 && y < 1.555
        ? 1
        : x < 0.034 && x > 0.027 && y > 1.5 && y < 1.545
          ? 0.8
          : 0,
  },
  short: { length: 0.0062, area: () => 1 },
  full: { length: 0.032, area: () => 1 },
};

/** Grows a man's beard; null for a shave or stubble, which the skin itself shows. */
export function* growBeard(
  model: BodyModel,
  skin: Float32Array,
  beard: FigureBeard,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  const cut = BEARD_AREAS[beard];
  if (cut === undefined) return null;
  const next = random(seed ^ 0x51f15e);
  const count = beard === "full" ? 24_000 : beard === "short" ? 18_000 : 7000;
  const motion = new Float32Array(12 * count);
  const lips = (x: number, y: number) => x < 0.027 && y > 1.5235 && y < 1.5435;
  const beardDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.02 || lips(x, y) || (x < 0.019 && y > 1.5545)) return 0;
    // Anatomically sculpted cheek line: dips gracefully from sideburn/zygoma down toward mouth corner
    // then rises cleanly over a continuous upper-lip mustache, with tight feathered cheek & neck fade.
    const mouthCornerDip = 0.022 * Math.exp(-(((x - 0.045) / 0.024) ** 2));
    const mustachePeak = 0.009 * Math.exp(-((x / 0.022) ** 2));
    const cheekLine =
      1.552 +
      mustachePeak -
      mouthCornerDip +
      0.24 * Math.max(0, x - 0.045) +
      0.48 * Math.max(0, 0.05 - z);
    // Natural chin-to-neck contour fading softly under the mandibular edge.
    const jaw = 1.474 + 0.52 * Math.max(0, 0.1 - z) - 0.008 * Math.exp(-((x / 0.032) ** 2));
    const underLipGap =
      1 -
      0.72 *
        smooth(0.024, 0.009, x) *
        smooth(1.524, 1.515, y) *
        smooth(1.503, 1.512, y) *
        (1 - Math.exp(-((x / 0.007) ** 2)));
    return (
      cut.area(x, y) *
      underLipGap *
      smooth(cheekLine + 0.008, cheekLine - 0.014, y) *
      smooth(jaw - 0.006, jaw + 0.024, y)
    );
  };
  const roots = yield* plant(
    model,
    skin,
    count,
    beardDensityAt,
    next,
    1.44,
    1.58,
    surface,
    (root, quad, weights) => {
      for (let k = 0; k < 3; k++) {
        const action = model.facial.actions[k]!;
        for (let j = 0; j < 4; j++) {
          const v = model.skinQuads[quad + j]!;
          for (let axis = 0; axis < 3; axis++)
            motion[12 * root + 4 * k + axis]! += weights[j]! * action[3 * v + axis]!;
        }
      }
    },
  );
  const points = 8;
  const invPts = 1 / (points - 1);
  const swirlFreq = 6 + 20 * cut.length * 10;
  const out = empty(roots.length, points, 0.96);
  out.facialMotion = motion.subarray(0, 12 * roots.length);
  const outAt = out.at;
  const outOwn = out.own;
  for (let i = 0; i < roots.length; i++) {
    if (i % 500 === 0) yield;
    const { p, n, t } = roots[i]!;
    // Taper hair length smoothly along the feathered cheek & neck margins so beard blends organically into skin.
    const borderWeight = beardDensityAt(t);
    const edgeTaper = 0.22 + 0.78 * clamp(borderWeight, 0, 1);
    const length = cut.length * edgeTaper * (0.65 + 0.45 * next()) * (t[1] > 1.54 ? 0.58 : 1);
    const own = next();
    const step = length * invPts;
    // Neighbouring follicles have a common grain with some individual
    // scatter. Sweep the moustache away from the philtrum and over the lip.
    const upperLip = smooth(1.532, 1.546, t[1]) * smooth(0.037, 0.022, Math.abs(t[0]));
    const grain =
      Math.sin(t[0] * 332 + t[1] * 136) * 0.16 + Math.sin(t[0] * 108 - t[1] * 231) * 0.13;
    const sideBias =
      Math.tanh(t[0] * 200) * (0.47 * upperLip - 0.1) + grain + Math.sin(own * 73) * 0.19;
    const baseAt = 4 * i * points;
    let ax = p[0];
    let ay = p[1];
    let az = p[2];
    const nx = n[0] * 0.42;
    const ny = n[1] * 0.55 - 0.8;
    const nz = n[2] * (0.32 + 0.24 * own + 0.12 * upperLip);
    for (let s = 0; s < points; s++) {
      const f = s * invPts;
      const o = baseAt + 4 * s;
      outAt[o] = ax;
      outAt[o + 1] = ay;
      outAt[o + 2] = az;
      outAt[o + 3] = f;
      const swirl = 0.35 * Math.sin(own * 40 + f * swirlFreq * (0.7 + 0.6 * own));
      const dx = nx + swirl * 0.68 + sideBias;
      const dy = ny - 0.4 * f;
      const dz = nz + 0.3 * Math.cos(own * 60 + 5 * f) * 0.4;
      const invL = step / (long(dx, dy, dz) || 1);
      ax += dx * invL;
      ay += dy * invL;
      az += dz * invL;
    }
    const o4 = 4 * i;
    outOwn[o4] = own;
    outOwn[o4 + 1] = 0.55 + 0.45 * own;
    outOwn[o4 + 2] = next();
    outOwn[o4 + 3]! *= 0.72 + 0.48 * outOwn[o4 + 2]!;
  }
  return out;
}
