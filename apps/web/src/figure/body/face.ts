import { FACE_TRAITS, type FaceTrait, FIGURE_GROUPS } from "@ephemera/core";
import { solve } from "./fit.ts";
import {
  addDirections,
  areaNormals,
  type BodyModel,
  EXTRA_FACE_MODES,
  EXTRA_FACE_STEP,
  inRegion,
  smooth,
} from "./model.ts";
import type { Person } from "./person.ts";

/*
 * A face of one's own: the average of the person's groups, a variation picked
 * by the seed, and the features the card names, reached the most typical way.
 */

/** How far apart the average faces stand from what they share; past 1 reads clearer at a distance. */
const GROUP_GAIN = 1.25;
/** Standard deviations of a face nobody described. */
const VARIATION = 0.62;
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
function measures(model: BodyModel): Record<FaceTrait, Term[]> {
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

export class Faces {
  private readonly rows: Readonly<Record<FaceTrait, Float64Array>>;

  private readonly model: BodyModel;
  private readonly normals: Float32Array;
  private readonly anchors = new Set<number>();

  constructor(model: BodyModel) {
    this.model = model;
    this.normals = areaNormals(model.template, model.skinQuads, model.skinCount);
    const { faces, face, n } = model;
    const terms = measures(model);
    for (const list of Object.values(terms)) {
      for (const [coordinate] of list) this.anchors.add(Math.floor(coordinate / 3));
    }
    // Each trait as a unit vector over the face directions, so a step is one standard deviation.
    this.rows = Object.fromEntries(
      FACE_TRAITS.map((trait) => {
        const row = Float64Array.from({ length: faces }, (_, d) =>
          terms[trait].reduce((sum, [at, share]) => sum + share * face.values[d * 3 * n + at]!, 0),
        );
        const size = Math.hypot(...row) || 1;
        return [trait, row.map((value) => value / size)];
      }),
    ) as Record<FaceTrait, Float64Array>;
  }

  /** The weights of the face directions for a person. */
  weights({ seed, face }: Pick<Person, "seed" | "face">): Float64Array {
    const next = random(seed);
    const z = Float64Array.from({ length: this.model.faces }, () => VARIATION * normal(next));
    const wanted = FACE_TRAITS.flatMap((trait) =>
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
    return z;
  }

  /** What the person's face adds to every vertex of the template's head. */
  shape(person: Pick<Person, "seed" | "face" | "groups" | "male">): Float32Array {
    const out = new Float32Array(3 * this.model.n);
    addDirections(out, this.model.face, this.weights(person));
    const shares = [1 - person.male, person.male].flatMap((sex) =>
      FIGURE_GROUPS.map((group) => GROUP_GAIN * sex * person.groups[group]),
    );
    addDirections(out, this.model.groups, shares);
    return out;
  }

  /**
   * Version 1 identities keep their exact seed stream, trait solve, anchors and
   * fitted cage. The independent fine modes affect only surface relief, bounded
   * to 0.18 mm. Tangential motion would slide features off the saved landmarks.
   */
  detail(seed: number): Float32Array {
    const {
      facial: { vertices, residual, chart },
      template,
    } = this.model;
    const next = random(seed ^ 0x7d231a85);
    const n = chart.length / 3;
    const delta = new Float32Array(3 * n);
    for (let d = 0; d < EXTRA_FACE_MODES; d++) {
      const scale = EXTRA_FACE_STEP * normal(next);
      const start = d * 3 * vertices.length;
      for (let i = 0; i < delta.length; i++) delta[i]! += residual[start + i]! * scale;
    }
    const relief = new Float32Array(n);
    const fixed = inRegion(this.model, "eye_sockets", "mouth_sock", "upper_lip", "lower_lip");
    for (let i = 0; i < n; i++) {
      const v = vertices[i]!;
      if (fixed(v) || this.anchors.has(v)) continue;
      const t = 3 * v;
      const along =
        delta[3 * i]! * this.normals[t]! +
        delta[3 * i + 1]! * this.normals[t + 1]! +
        delta[3 * i + 2]! * this.normals[t + 2]!;
      relief[i] = 0.00018 * Math.tanh(along / 0.00052) * smooth(1.46, 1.5, template[t + 1]!);
    }
    return relief;
  }
}
