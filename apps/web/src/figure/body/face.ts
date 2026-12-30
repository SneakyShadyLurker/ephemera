import {
  FACE_TRAITS,
  type FaceTrait,
  type FaceValues,
  FIGURE_GROUPS,
  MEASURED_FACE_TRAITS,
  type MeasuredFaceTrait,
} from "@ephemera/core";
import { planeRelief, sculpt } from "./carve.ts";
import { solve } from "./fit.ts";
import {
  addDirections,
  type BodyModel,
  clamp,
  EXTRA_FACE_MODES,
  EXTRA_FACE_STEP,
  inRegion,
} from "./model.ts";
import type { Person } from "./person.ts";
import { protectSurface } from "./surface.ts";

/*
 * A face of one's own: the average of the person's groups, a variation picked
 * by the seed, and the features the card names, reached the most typical way.
 */

/** Tolerance of a described feature, in its own standard deviations. */
const TOLERANCE = 0.25;

/** One end of a measure: a share of one coordinate of a vertex. */
type Term = readonly [coordinate: number, share: number];

/** Uniform numbers from a seed (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A normal number from two uniform ones. */
export const normal = (next: () => number): number =>
  Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());

/** Where each trait is measured, on the template. */
function measures(model: BodyModel): Record<MeasuredFaceTrait, Term[]> {
  const { template: T, skinCount } = model;
  const inside = inRegion(model, "mouth_sock", "eye_sockets", "ears");
  /** The visible skin vertex nearest to a point, in millimetres. */
  const at = (x: number, y: number, z: number): number => {
    let best = 0;
    let distance = Infinity;
    for (let v = 0; v < skinCount; v++) {
      const dy = 1000 * T[3 * v + 1]! - y;
      if (Math.abs(dy) > 25 || inside(v)) continue;
      const d = (1000 * T[3 * v]! - x) ** 2 + dy ** 2 + (1000 * T[3 * v + 2]! - z) ** 2;
      if (d < distance) {
        distance = d;
        best = v;
      }
    }
    return 3 * best;
  };
  /** Left minus right, or the mean of both, of one coordinate. */
  const width = (x: number, y: number, z: number): Term[] => [
    [at(x, y, z), 1],
    [at(-x, y, z), -1],
  ];
  const both = (x: number, y: number, z: number, axis: 1 | 2, share = 1): Term[] => [
    [at(x, y, z) + axis, share / 2],
    [at(-x, y, z) + axis, -0 + share / 2],
  ];
  const middle = (y: number, z: number, axis: 1 | 2, share = 1): Term => [
    at(0, y, z) + axis,
    share,
  ];
  return {
    faceWidth: [...width(68, 1585, 60), ...width(62, 1550, 60)],
    faceLength: [middle(1622, 138, 1), middle(1484, 118, 1, -1)],
    jawWidth: width(58, 1520, 55),
    chinWidth: width(24, 1492, 125),
    cheekbones: [
      ...width(60, 1575, 95),
      ...both(48, 1572, 115, 2, 1.4),
      ...both(45, 1535, 108, 2, -1.4),
    ],
    noseWidth: width(18, 1562, 138),
    noseLength: [
      middle(1604, 137, 1),
      middle(1558, 151, 1, -1),
      middle(1568, 160, 2, 1.2),
      middle(1553, 145, 2, -1.2),
    ],
    noseTilt: [
      middle(1569, 160, 1),
      middle(1556, 147, 1, -1),
      middle(1585, 150, 2, -0.6),
      middle(1600, 139, 2, 0.3),
    ],
    lips: [
      middle(1542, 147, 1),
      middle(1525, 146, 1, -1),
      middle(1539, 148, 2, 0.7),
      middle(1528, 147, 2, 0.7),
      middle(1515, 141, 2, -0.7),
      middle(1551, 145, 2, -0.7),
    ],
    mouthWidth: width(25, 1533, 131),
    eyeSize: [...both(32, 1610, 128, 1), ...both(32, 1597, 126, 1, -1)],
    eyeTilt: [...both(44, 1604, 116, 1), ...both(17, 1601, 124, 1, -1)],
    foreheadHeight: [middle(1668, 118, 1), middle(1620, 138, 1, -1)],
    browRidge: [...both(28, 1621, 134, 2, 1), ...both(28, 1604, 126, 2, -1)],
    eyeSpacing: width(17, 1601, 124),
    eyeDepth: [...both(32, 1618, 132, 2, 1), ...both(32, 1602, 125, 2, -1)],
    noseBridge: [middle(1590, 145, 2, 1), middle(1606, 137, 2, -1)],
    chinProjection: [middle(1494, 138, 2, 1), middle(1514, 136, 2, -1)],
    lipRatio: [middle(1533, 147, 1, 2), middle(1524, 146, 1, -1), middle(1542, 147, 1, -1)],
    cheekFullness: [...both(42, 1535, 118, 2, 1.2), ...width(48, 1535, 108)],
  };
}

type Identity = Pick<Person, "seed" | "face" | "groups" | "male">;

/** GNM Shape's 64 latent coordinates plus two body and four group shares.
 * First 100 outputs are Body coefficients. The same draw produces the eye
 * and dental shape. No runtime model download or per-frame evaluation. */
export function sampleIdentity(model: BodyModel, { seed, male, groups }: Identity) {
  const next = random(seed ^ 0x301195ab);
  const { layers, params } = model.facial;
  const group = FIGURE_GROUPS.map((key) => groups[key]);
  const shares = [1 - male, male].flatMap((sex) => group.map((amount) => amount * sex));
  let x = Float64Array.from({ length: 70 }, (_, i) => (i < 64 ? normal(next) : 0));
  x.set([1 - male, male, ...group], 64);
  let w = 0,
    b = 0;
  for (const n of [64, 128, 256, 512, 183]) {
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let total = 0;
      for (let j = 0; j < x.length; j++) total += layers[w++]! * x[j]!;
      const value = total * params[b + i]! + params[b + n + i]!;
      y[i] = n === 183 ? value : Math.max(0, value);
    }
    x = y;
    b += 2 * n;
  }
  for (let i = 0; i < x.length; i++) {
    let mean = 0;
    for (let j = 0; j < shares.length; j++) mean += shares[j]! * params[b + j * x.length + i]!;
    const spread = params[b + 8 * x.length + i]!;
    const value = (x[i]! - mean) / spread;
    // Keep correlations, temper decoder outliers, and leave the card
    // sufficient room to move even a strongly sampled feature.
    x[i] = 2.45 * Math.tanh((value * (i < 100 ? 0.95 : 0.7)) / 2.45);
  }
  return { shares, body: x.subarray(0, 100), eyes: x.subarray(100, 103), teeth: x.subarray(103) };
}

export class Faces {
  private readonly rows: Readonly<Record<MeasuredFaceTrait, Float64Array>>;
  private readonly anchors = new Set<number>();

  private readonly model: BodyModel;

  constructor(model: BodyModel) {
    this.model = model;
    const {
      faces,
      face,
      n,
      facial: { vertices, residual },
    } = model;
    const terms = measures(model);
    const local = new Int32Array(n).fill(-1);
    vertices.forEach((v, j) => {
      local[v] = j;
    });
    // Calibrate each measurement in physical units across *both* packed
    // precisions, then normalise its row to one standard deviation.
    this.rows = Object.fromEntries(
      MEASURED_FACE_TRAITS.map((trait) => {
        const row = new Float64Array(faces + EXTRA_FACE_MODES);
        for (const [at, share] of terms[trait]) {
          const v = Math.floor(at / 3),
            i = local[v]!;
          if (i < 0) throw new RangeError("Facial anchor is outside the head");
          this.anchors.add(v);
          for (let d = 0; d < faces; d++)
            row[d]! += share * face.step * face.values[3 * d * n + at]!;
          for (let d = 0; d < EXTRA_FACE_MODES; d++)
            row[faces + d]! +=
              share * EXTRA_FACE_STEP * residual[3 * (d * vertices.length + i) + (at % 3)]!;
        }
        const size = Math.hypot(...row) || 1;
        return [trait, row.map((v) => v / size)];
      }),
    ) as Record<MeasuredFaceTrait, Float64Array>;
  }

  private fit(face: FaceValues, z: Float64Array, shifts?: FaceValues) {
    // Each normalised measurement row is also its unit displacement
    // direction. Add shifts before enforcing named card measurements.
    // A zero lock contributes nothing, even with other locks in place.
    if (shifts)
      for (const key of MEASURED_FACE_TRAITS) {
        const shift = shifts[key];
        if (!shift) continue;
        const row = this.rows[key];
        for (let d = 0; d < z.length; d++) z[d]! += shift * row[d]!;
      }
    const wanted = MEASURED_FACE_TRAITS.flatMap((trait) =>
      face[trait] === undefined ? [] : [{ row: this.rows[trait], value: face[trait] }],
    );
    const dot = (a: Float64Array, b: Float64Array) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);
    const pull = solve(
      wanted.map(({ row, value }, i) => [
        ...wanted.map((other, j) => dot(row, other.row) + (i === j ? TOLERANCE ** 2 : 0)),
        value - dot(row, z),
      ]),
    );
    wanted.forEach(({ row }, i) => {
      for (let d = 0; d < z.length; d++) z[d]! += pull[i]! * row[d]!;
    });
    const {
      faces,
      face: directions,
      n,
      facial: { vertices, residual },
    } = this.model;
    const out = new Float32Array(3 * n);
    for (let d = 0; d < z.length; d++) z[d] = clamp(z[d]!, -2.8, 2.8);
    addDirections(out, directions, z.subarray(0, faces));
    const fine = new Float32Array(3 * vertices.length);
    for (let d = 0; d < EXTRA_FACE_MODES; d++) {
      const factor = z[d + faces]! * EXTRA_FACE_STEP;
      if (factor === 0) continue;
      const base = d * fine.length;
      for (let j = 0; j < fine.length; j++) fine[j]! += factor * residual[base + j]!;
    }
    for (let i = 0; i < vertices.length; i++)
      for (let c = 0; c < 3; c++) out[3 * vertices[i]! + c]! += fine[3 * i + c]!;
    return out;
  }

  /** Materialise a single stable draw in neutral space, before posing. */
  shape(person: Identity, shifts?: FaceValues): Float32Array {
    const { body, shares, eyes } = sampleIdentity(this.model, person);
    const out = this.fit(person.face, body, shifts);
    addDirections(out, this.model.groups, shares);
    const {
      skinCount,
      n,
      facial: { ocular },
    } = this.model;
    const count = 3 * (n - skinCount);
    for (let k = 0; k < eyes.length; k++)
      for (let j = 0; j < count; j++) out[3 * skinCount + j]! += eyes[k]! * ocular[k * count + j]!;
    sculpt(this.model, person, out);
    protectSurface(this.model, out);
    return out;
  }

  /** With a portrait the registered surface is the baseline. Only apply
   * explicitly locked offsets over it, never another random face. */
  edits(face: FaceValues) {
    const changes = this.fit({}, new Float64Array(this.model.faces + EXTRA_FACE_MODES), face);
    const selected = new Set<FaceTrait>(FACE_TRAITS.filter((key) => face[key] !== undefined));
    sculpt(this.model, { face, seed: 0 }, changes, selected);
    return changes;
  }

  detail(person: Pick<Person, "face" | "seed">, skin: Float32Array) {
    return planeRelief(this.model, person, skin, this.anchors);
  }
}
