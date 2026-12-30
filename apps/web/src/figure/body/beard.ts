import type { FigureBeard } from "@ephemera/core";
import { random } from "./face.ts";
import { type BodyModel, clamp, mix, smooth } from "./model.ts";
import { empty, plant, type SkinSurfaceSource, type Strands } from "./plant.ts";
import { across, add, along, unit, type Vec } from "./vec.ts";
import type { Work } from "./work.ts";

/*
 * Facial hair, measured on the template in metres: where it grows, the way its
 * grain runs, and how a barber leaves it.
 */

interface Trim {
  count: number;
  /** Lengths on the chin, along the jaw, on the cheek and over the lip. */
  chin: number;
  jaw: number;
  cheek: number;
  lip: number;
  /** How far from the skin it stands at the root, and at the tip. */
  stand: readonly [number, number];
}

const trims: Partial<Record<FigureBeard, Trim>> = {
  moustache: { count: 8000, chin: 0, jaw: 0, cheek: 0, lip: 0.0125, stand: [0.75, 0.05] },
  goatee: { count: 15_000, chin: 0.021, jaw: 0, cheek: 0, lip: 0.0105, stand: [0.85, 0.2] },
  short: {
    count: 30_000,
    chin: 0.009,
    jaw: 0.0075,
    cheek: 0.0055,
    lip: 0.0062,
    stand: [0.75, 0.3],
  },
  full: { count: 34_000, chin: 0.036, jaw: 0.025, cheek: 0.0125, lip: 0.0125, stand: [0.95, 0.12] },
};
const POINTS = 9;

/** The upper edge of a beard over the cheek, from the sideburn to the corner of the mouth. */
const cheekLine = (z: number): number => {
  const marks = [
    [0.045, 1.588],
    [0.06, 1.58],
    [0.075, 1.5655],
    [0.092, 1.555],
    [0.112, 1.549],
    [0.135, 1.545],
  ] as const;
  const beyond = marks.findIndex(([at]) => at >= z);
  const i = beyond < 0 ? marks.length - 2 : Math.max(0, beyond - 1);
  const [[a, low], [b, high]] = [marks[i]!, marks[i + 1]!];
  return mix(low, high, clamp((z - a) / (b - a), 0, 1));
};

/** How much grows at a place, over the lip and on the chin, jaw and cheek. */
function growth([side, y, z]: Vec, beard: FigureBeard): number {
  const x = Math.abs(side);
  const u = 1000 * x;
  // The red of the lips, with a sharp edge that hair stops short of.
  const above = y - (1.5425 - 0.000_013 * u * u);
  const below = 1.5235 + 0.000_013 * u * u - y;
  const mouth = smooth(0.027, 0.0235, x);
  const bare = mouth * smooth(0.0005, -0.0009, Math.max(above, below));
  const lip =
    smooth(-0.0006, 0.0012, above) *
    smooth(1.559 - 9 * x * x, 1.5545 - 9 * x * x, y) *
    smooth(0.033, 0.024, x) *
    smooth(0.105, 0.12, z) *
    // The groove below the nose stays thin.
    mix(0.35, 1, smooth(0.0012, 0.0045, x));
  if (beard === "moustache") return lip * (1 - bare);
  // From under the lip over the chin, and its two arms up to the moustache.
  const patch = mix(1, 0.4, smooth(0.0045, 0.009, x) * smooth(0.021, 0.015, x));
  const hollow = mix(1, patch, smooth(1.508, 1.514, y) * smooth(1.527, 1.521, y));
  const neck = 1.472 + 0.5 * Math.max(0, 0.1 - z) - 0.006 * Math.exp(-((x / 0.03) ** 2));
  const low = smooth(neck - 0.004, neck + 0.014, y);
  if (beard === "goatee") {
    const chin = smooth(0.035, 0.028, x + 0.35 * Math.max(0, 1.5 - y)) * smooth(1.5265, 1.523, y);
    const arms = smooth(0.0225, 0.0255, x) * smooth(0.0365, 0.0325, x) * smooth(1.553, 1.545, y);
    return Math.max(lip, Math.max(chin, arms) * low * hollow * smooth(0.075, 0.09, z)) * (1 - bare);
  }
  const cheek = smooth(cheekLine(z) + 0.003, cheekLine(z) - 0.007, y);
  const jaw = cheek * low * smooth(0.028, 0.056, z + 0.3 * Math.max(0, 1.55 - y));
  return Math.max(lip, jaw * hollow) * (1 - bare);
}

/** Grows a man's beard; null for a shave or stubble, which the skin itself shows. */
export function* growBeard(
  model: BodyModel,
  skin: Float32Array,
  beard: FigureBeard,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  const trim = trims[beard];
  if (trim === undefined) return null;
  const next = random(seed ^ 0x51f15e);
  const motion = new Float32Array(12 * trim.count);
  const roots = yield* plant(
    model,
    skin,
    trim.count,
    (t) => (t[2] < 0.03 ? 0 : growth(t, beard)),
    next,
    1.44,
    1.6,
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
  const out = empty(roots.length, POINTS, 1);
  out.facialMotion = motion.subarray(0, 12 * roots.length);
  const phase = 6.28 * next();
  for (let i = 0; i < roots.length; i++) {
    if (i % 500 === 0) yield;
    const { p, n, t } = roots[i]!;
    const [x, y, z] = t;
    const side = Math.sign(x) || 1;
    const wide = Math.abs(x);
    const own = next();
    // Which part of the face it belongs to decides its length and grain.
    const lip = smooth(1.531, 1.542, y) * smooth(0.036, 0.028, wide) * smooth(0.1, 0.12, z);
    const chin = smooth(0.045, 0.02, wide) * smooth(0.085, 0.115, z);
    const height = smooth(1.515, 1.56, y);
    const body = mix(mix(trim.jaw || trim.chin, trim.chin, chin), trim.cheek || trim.chin, height);
    const edge = growth(t, beard);
    const length =
      mix(body, trim.lip * (0.75 + 12 * wide), lip) *
      (0.3 + 0.7 * smooth(0.05, 0.75, edge)) *
      (0.72 + 0.36 * next());
    // Neighbours turn the same way, and gather into small tufts as they grow.
    const tuft =
      Math.sin(x * 420 + y * 310 + phase) + 0.7 * Math.sin(x * 260 - y * 530 + z * 190 - phase);
    const flow: Vec = [
      side * mix(0.12, 0.85, lip) + 0.2 * tuft + 0.35 * (next() - 0.5),
      -1,
      mix(0.35 * smooth(0.12, 0.06, z), 0.1, lip) + 0.16 * tuft,
    ];
    const grain = unit(across(flow, n));
    const [from, to] = trim.stand;
    const lean = 0.35 * (next() - 0.5);
    const start = from * mix(1, 0.7, lip) + lean;
    const step = length / (POINTS - 1);
    const curl = 0.25 + 0.4 * own;
    let at: Vec = [...p];
    let way = unit(add(add([0, 0, 0], grain, Math.cos(start)), n, Math.sin(start)));
    for (let s = 0; s < POINTS; s++) {
      const u = s / (POINTS - 1);
      const o = 4 * (i * POINTS + s);
      out.at.set(at, o);
      out.at[o + 3] = u;
      const angle = mix(start, to, u) + curl * Math.sin(own * 40 + u * length * 380) * 0.35;
      let towards = add(add([0, 0, 0], grain, Math.cos(angle)), n, Math.sin(angle));
      // Long hair hangs, and the point of a beard comes together under the chin.
      const weight = smooth(0.006, 0.03, u * length);
      towards = add(towards, [-0.28 * side * smooth(0.01, 0.05, wide), -0.75, 0], weight);
      way = unit(along(way, unit(towards), 0.5));
      at = add(at, way, step);
    }
    out.own.set(
      [own, 1, clamp(0.5 + 0.28 * tuft, 0, 1), out.own[4 * i + 3]! * (0.8 + 0.45 * next())],
      4 * i,
    );
  }
  return out;
}
