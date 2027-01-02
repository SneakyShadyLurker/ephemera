import {
  FACE_AXES,
  FACE_TRAITS,
  type FaceAxis,
  type FaceValues,
  FIGURE_GROUPS,
  faceScaleMm,
  faceValues,
  isFaceShape,
  MEASURED_FACE_TRAITS,
  type MeasuredFaceTrait,
} from "@ephemera/core";
import { ageSurface, ageWeights } from "./age.ts";
import { planeRelief, sculpt } from "./carve.ts";
import type { HeadBasis } from "./dense.ts";
import { solve } from "./fit.ts";
import {
  addDirections,
  type BodyModel,
  clamp,
  EXTRA_FACE_MODES,
  EXTRA_FACE_STEP,
  inRegion,
} from "./model.ts";
import { compose, type Person } from "./person.ts";
import { protectSurface } from "./surface.ts";

/*
 * A face of one's own: the average of the person's groups, a variation picked
 * by the seed, and the features the card names, reached the most typical way.
 */

/** Tolerance of a described feature, in its own standard deviations. */
const TOLERANCE = 0.25;
const SURVEY_GAIN = 0.85;
const MAX_MOVE = 3.6;
const SHAPE_TRAITS = FACE_TRAITS.filter(isFaceShape);

/** A long list of individually legal extremes can overwhelm a face.
 * Limit their combined RMS to one slider unit. Count the displayed
 * values, including automatic details, so locking one cannot move it.
 * Only the working copy changes. The seed and stored edits stay intact. */
function shapeControls(
  person: Pick<Person, "face" | "seed" | "faceVariation">,
  shifts?: FaceValues,
  editsOnly = false,
) {
  const details = faceValues(person);
  let sum = 0;
  for (const key of SHAPE_TRAITS) {
    if (editsOnly && person.face[key] === undefined) details[key] = 0;
    sum += (shifts?.[key] ?? details[key]) ** 2;
  }
  const strength = 1 / Math.max(1, Math.sqrt(sum / SHAPE_TRAITS.length));
  if (strength < 1) for (const key of SHAPE_TRAITS) details[key] *= strength;
  return { details, strength };
}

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

/** Linearise each landmark distance along its own 3D direction at rest.
 * The 68 points are barycentric landmarks.
 * Use the lateral jaw and alar extrema rather than the more medial contour
 * points on the chin and nostrils. */
function referenceMeasures(
  model: BodyModel,
  measured: Record<MeasuredFaceTrait, Term[]>,
): Record<FaceAxis, Term[]> {
  const { vertices, landmarkIndices, landmarkWeights } = model.facial;
  const end = (mark: number, sign: number): Term[] =>
    [0, 1, 2].map((k) => {
      const i = 3 * mark + k;
      return [3 * vertices[landmarkIndices[i]!]!, sign * landmarkWeights[i]!];
    });
  const distance = (a: number, b: number, scale = 1): Term[] => {
    const terms = [...end(a, 1), ...end(b, -1)];
    const vector = [0, 1, 2].map((k) =>
      terms.reduce((sum, [i, weight]) => sum + weight * model.template[i + k]!, 0),
    );
    const length = Math.hypot(...vector);
    return terms.flatMap(([i, weight]) =>
      vector.map((v, k): Term => [i + k, (scale * weight * v) / length]),
    );
  };
  return {
    faceWidth: distance(0, 16),
    faceLength: distance(27, 8),
    jawWidth: measured.jawWidth,
    eyeSpacing: distance(39, 42),
    noseWidth: measured.noseWidth,
    noseHeight: distance(27, 33),
    mouthWidth: distance(48, 54),
    eyeWidth: [...distance(36, 39, 0.5), ...distance(42, 45, 0.5)],
    noseProjection: distance(33, 30),
  };
}

type Identity = Pick<
  Person,
  | "age"
  | "seed"
  | "face"
  | "groups"
  | "faceGroups"
  | "faceModel"
  | "male"
  | "faceReference"
  | "faceCoverage"
  | "faceVariation"
  | "faceLocks"
>;
type Direction = { row: Float64Array; delta: number };
const dot = (a: Float64Array, b: ArrayLike<number>) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);

/** Solve correlated changes together so a wider jaw need not widen every feature. */
function adjust(z: Float64Array, changes: Direction[], tolerance: number) {
  const pull = solve(
    changes.map(({ row, delta }, i) => [
      ...changes.map((other, j) => dot(row, other.row) + (i === j ? tolerance ** 2 : 0)),
      delta,
    ]),
  );
  changes.forEach(({ row }, i) => {
    for (let d = 0; d < z.length; d++) z[d]! += pull[i]! * row[d]!;
  });
}

const groupShares = (groups: number[], male: number) =>
  [1 - male, male].flatMap((sex) => groups.map((amount) => amount * sex));

/** GNM Shape's 64 latent coordinates plus two body and four group shares.
 * One latent draw drives the face, globe and dental geometry. The legacy
 * branch retains the original layer and normalisation exactly. */
export function sampleIdentity(model: BodyModel, person: Identity) {
  const { seed, male } = person;
  const groups = person.faceGroups ?? person.groups;
  const next = random(seed ^ 0x301195ab);
  const { layers, params } = model.facial;
  const group = FIGURE_GROUPS.map((key) => groups[key]);
  const shares = groupShares(group, male);
  const x = Float64Array.from({ length: 70 }, (_, i) => (i < 64 ? normal(next) : 0));
  // Pairwise rotations preserve the draw's length and its standard normal
  // distribution. This distinguishes even similar references without
  // assigning a fixed extra feature to everyone in a sample. Mix the angles
  // before turning. A new measurement never changes the chosen axes.
  if (person.faceVariation) {
    const { masks, weight } = person.faceVariation;
    for (let i = 0; i < 32; i++) {
      const turn = masks.reduce((sum, mask) => sum + ((mask >>> i) & 1 ? 1 : -1), 0);
      const angle = (clamp(turn * weight, -1, 1) * Math.PI) / 4;
      const c = Math.cos(angle),
        s = Math.sin(angle),
        a = x[2 * i]!,
        b = x[2 * i + 1]!;
      x[2 * i] = c * a - s * b;
      x[2 * i + 1] = s * a + c * b;
    }
  }
  const { native } = model.facial;
  const full = person.faceModel === 2;
  const face = new Float64Array(full ? native.steps.length : 100);
  const related = new Float64Array(83);
  // A mixture of conditions is not a mixture of decoder outputs. Reuse
  // one draw, centre each active condition, then blend in physical space.
  for (const [condition, weight] of (full ? shares : [1]).entries()) {
    if (!weight) continue;
    if (full) {
      x.fill(0, 64);
      x[64 + Math.floor(condition / group.length)] = 1;
      x[66 + (condition % group.length)] = 1;
    } else x.set([1 - male, male, ...group], 64);
    let w = 0,
      b = 0;
    let input = x;
    for (const n of [64, 128, 256, 512]) {
      const y = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let total = 0;
        for (let j = 0; j < input.length; j++) total += layers[w++]! * input[j]!;
        y[i] = Math.max(0, total * params[b + i]! + params[b + n + i]!);
      }
      input = y;
      b += 2 * n;
    }
    const last = (matrix: Int8Array, start: number) => {
      let sum = 0;
      for (let j = 0; j < input.length; j++) sum += matrix[start + j]! * input[j]!;
      return sum;
    };
    if (full)
      for (let d = 0; d < face.length; d++)
        face[d]! +=
          weight *
          (last(native.layers, d * 512) * native.steps[d]! -
            native.centres[condition * face.length + d]!);
    for (let i = full ? 100 : 0; i < 183; i++) {
      const point = last(layers, w + i * 512) * params[b + i]! + params[b + 183 + i]!;
      const centre = b + 366 + i;
      const mean = full
        ? params[centre + 183 * condition]!
        : shares.reduce((a, v, j) => a + v * params[centre + j * 183]!, 0);
      const value = (point - mean) / params[centre + 8 * 183]!;
      if (i < 100) face[i] = value;
      else related[i - 100]! += weight * value;
    }
  }
  for (let i = 0; i < face.length; i++)
    face[i] = 2.45 * Math.tanh((face[i]! * (full ? 1.18 : 0.95)) / 2.45);
  for (let i = 0; i < related.length; i++)
    related[i] = 2.45 * Math.tanh((related[i]! * 0.7) / 2.45);
  return { shares, body: face, eyes: related.subarray(0, 3), teeth: related.subarray(3) };
}

/** Remove the same rotation, scale and translation as the model bake. */
function frameAt(
  template: Float32Array,
  v: number,
  frame: Float32Array | Float64Array,
  start: number,
) {
  return (
    template[3 * v]! * frame[start]! +
    template[3 * v + 1]! * frame[start + 1]! +
    template[3 * v + 2]! * frame[start + 2]! +
    frame[start + 3]!
  );
}

function nativeSurface(model: BodyModel, head: HeadBasis, z: Float64Array, out: Float32Array) {
  const { vertices, native } = model.facial;
  const frame = new Float64Array(12);
  const delta = new Float32Array(3 * vertices.length);
  for (let d = 0; d < z.length; d++) {
    const gain = z[d]! * head.step;
    if (!gain) continue;
    for (let i = 0; i < 12; i++) frame[i]! += native.frame[12 * d + i]! * z[d]!;
    const start = d * delta.length;
    for (let i = 0; i < delta.length; i++) delta[i]! += head.directions[start + i]! * gain;
  }
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]!;
    for (let k = 0; k < 3; k++)
      out[3 * v + k] =
        ((delta[3 * i + k]! - frameAt(model.template, v, frame, 4 * k)) * head.seam[i]!) / 255;
  }
}

export class Faces {
  private native?: Faces;
  private readonly ageTerms: ReturnType<typeof measures>;
  private readonly head?: HeadBasis;
  private readonly rows: Readonly<Record<MeasuredFaceTrait, Float64Array>>;
  private readonly surveyRows: Readonly<Record<MeasuredFaceTrait, Float64Array>>;
  private readonly gains: Partial<Record<MeasuredFaceTrait, number>> = {};
  private readonly references: {
    axis: FaceAxis;
    row: Float64Array;
    groups: Float64Array;
    scale: number;
  }[];
  private readonly anchors = new Set<number>();

  private readonly model: BodyModel;

  constructor(model: BodyModel, head?: HeadBasis) {
    if (head) this.head = head;
    this.model = model;
    const {
      faces,
      face,
      n,
      facial: { vertices, residual, local },
    } = model;
    const terms = measures(model);
    this.ageTerms = terms;
    // Calibrate each measurement in physical units across *both* packed
    // precisions, then normalise its row to one standard deviation.
    const calibrate = (measure: Term[], anchors?: Set<number>) => {
      const row = new Float64Array(head?.identity ?? faces + EXTRA_FACE_MODES);
      for (const [at, share] of measure) {
        const v = Math.floor(at / 3),
          i = local[v]!;
        if (i < 0) throw new RangeError("Facial anchor is outside the head");
        anchors?.add(v);
        if (head) {
          for (let d = 0; d < head.identity; d++) {
            const offset = head.directions[3 * (d * vertices.length + i) + (at % 3)]! * head.step;
            const frame = frameAt(
              model.template,
              v,
              model.facial.native.frame,
              12 * d + 4 * (at % 3),
            );
            row[d]! += (share * (offset - frame) * head.seam[i]!) / 255;
          }
          continue;
        }
        for (let d = 0; d < faces; d++) row[d]! += share * face.step * face.values[3 * d * n + at]!;
        for (let d = 0; d < EXTRA_FACE_MODES; d++)
          row[faces + d]! +=
            share * EXTRA_FACE_STEP * residual[3 * (d * vertices.length + i) + (at % 3)]!;
      }
      const size = Math.hypot(...row) || 1;
      return { row: row.map((v) => v / size), size };
    };
    this.rows = Object.fromEntries(
      MEASURED_FACE_TRAITS.map((trait) => [trait, calibrate(terms[trait], this.anchors).row]),
    ) as Record<MeasuredFaceTrait, Float64Array>;

    const distances = referenceMeasures(model, terms);
    if (head)
      for (const terms of Object.values(distances))
        for (const [at] of terms) this.anchors.add(Math.floor(at / 3));
    const count = FIGURE_GROUPS.length;
    this.references = FACE_AXES.map((axis) => {
      const { row, size } = calibrate(distances[axis]);
      // Measure how much each of the model's existing group shapes already
      // contributes relative to the equal mix for the same sex.
      const groups = Float64Array.from(
        { length: 2 * count },
        (_, d) =>
          distances[axis].reduce(
            (sum, [at, share]) =>
              sum + share * model.groups.step * model.groups.values[3 * d * n + at]!,
            0,
          ) / size,
      );
      for (const start of [0, count]) {
        const part = groups.subarray(start, start + count);
        const mean = part.reduce((a, b) => a + b) / count;
        for (let i = 0; i < count; i++) part[i]! -= mean;
      }
      return { axis, row, groups, scale: faceScaleMm(axis) / (1000 * size) };
    });
    // Compare the card and the survey on the same landmarks. A long nose
    // changes both height and projection. Eye width and tip projection on
    // their own are local controls handled by sculpt().
    const rows = { ...this.rows };
    for (const { axis, row, scale } of this.references) {
      if (axis === "eyeWidth" || axis === "noseProjection") continue;
      const key = axis === "noseHeight" ? "noseLength" : axis;
      rows[key] =
        axis === "noseHeight"
          ? calibrate([...distances.noseHeight, ...distances.noseProjection]).row
          : row;
      this.gains[key] = Math.min(2, SURVEY_GAIN * scale);
    }
    this.surveyRows = rows;
  }

  private age(person: Person, out: Float32Array, from?: number) {
    const pins = new Set<number>();
    // Shifts are relative to the aged shape. Locking a shift at zero
    // must not pin a previously mobile part of that surface.
    const fixed: FaceValues = from === undefined ? person.face : {};
    for (const trait of MEASURED_FACE_TRAITS)
      if (fixed[trait] !== undefined)
        for (const [at] of this.ageTerms[trait]) pins.add(Math.floor(at / 3));
    ageSurface(
      this.model,
      out,
      person.age,
      person.seed,
      compose(person).fatPercent,
      ageWeights(this.model, pins),
      fixed,
      from,
    );
  }

  portraitEdits(person: Person) {
    const edits = person.faceLocks && this.edits(person.faceLocks);
    if (person.portraitAge === undefined || person.portraitAge === person.age) return edits;
    const out = edits ?? new Float32Array(3 * this.model.n);
    this.age(person, out, person.portraitAge);
    return out;
  }

  /** A slider moves the already limited head. Keep stated measurements in
   * place and reduce only the available travel of a feature near its limit. */
  private move(z: Float64Array, offsets: Float64Array, face: FaceValues) {
    const changes: Direction[] = [];
    for (const trait of MEASURED_FACE_TRAITS) {
      // The calibrated controls use the physical landmarks below.
      if (this.gains[trait] || face[trait] === undefined) continue;
      const row = this.rows[trait];
      changes.push({ row, delta: -dot(row, offsets) });
    }
    for (const { axis, row, scale } of this.references) {
      const trait = axis === "noseHeight" || axis === "noseProjection" ? "noseLength" : axis;
      const fixed = trait !== "eyeWidth" && face[trait] !== undefined;
      const movement = dot(row, offsets);
      // A reference uses at most 4.5 model or 2.5 survey spreads. Allow
      // deliberate edits further travel, distributed over the whole slider.
      const room = Math.min(7, 3 * scale) - Math.sign(movement) * dot(row, z);
      const travel = fixed ? 0 : Math.min(1, room / Math.max(MAX_MOVE, Math.abs(movement)));
      changes.push({ row, delta: movement * (travel - 1) });
    }
    adjust(offsets, changes, TOLERANCE);
    const scale = 1 / Math.max(1, Math.hypot(...offsets) / 5);
    for (let d = 0; d < z.length; d++) z[d] = clamp(z[d]! + offsets[d]! * scale, -2.8, 2.8);
  }

  private fit(
    face: FaceValues,
    z: Float64Array,
    strength: number,
    shifts?: FaceValues,
    surveyed = false,
  ) {
    const rows = surveyed ? this.surveyRows : this.rows;
    const units = (trait: MeasuredFaceTrait, input: number) => {
      const value = input * strength;
      const gain = surveyed ? this.gains[trait] : undefined;
      if (!gain) return value;
      const amount = gain * value;
      // Keep small corrections linear and ease into the end of the range.
      const excess = Math.abs(amount) - 2;
      const tail = MAX_MOVE - 2;
      return excess <= 0 ? amount : Math.sign(value) * (2 + tail * Math.tanh(excess / tail));
    };
    // A relative edit moves the fitted face, so keep it separate from
    // the sampled coefficients while limiting a generated head.
    const offsets = surveyed && shifts ? new Float64Array(z.length) : undefined;
    if (shifts)
      for (const key of MEASURED_FACE_TRAITS) {
        const shift = shifts[key];
        if (!shift) continue;
        const row = rows[key],
          amount = surveyed ? (shift / 2.5) * units(key, 2.5) : units(key, shift);
        const target = offsets ?? z;
        for (let d = 0; d < z.length; d++) target[d]! += amount * row[d]!;
      }
    const wanted = MEASURED_FACE_TRAITS.flatMap((trait) => {
      const value = face[trait],
        row = rows[trait];
      return value === undefined ? [] : [{ row, delta: units(trait, value) - dot(row, z) }];
    });
    adjust(z, wanted, TOLERANCE);
    const {
      faces,
      face: directions,
      n,
      facial: { vertices, residual },
    } = this.model;
    const out = new Float32Array(3 * n);
    for (let d = 0; d < z.length; d++) z[d] = clamp(z[d]!, -2.8, 2.8);
    if (surveyed) {
      // Correlated controls can add up even when each one is in range.
      // Limit the combined distance across modes and along each of
      // the nine physical measurements, keeping the shape coherent.
      // Keep the same RMS limit per mode as the original 100-mode head.
      let stretch = Math.max(1, Math.hypot(...z) / (1.2 * Math.sqrt(z.length)));
      for (const { row, scale } of this.references) {
        stretch = Math.max(stretch, Math.abs(dot(row, z)) / Math.min(4.5, 2.5 * scale));
      }
      if (stretch > 1) for (let d = 0; d < z.length; d++) z[d]! /= stretch;
      if (offsets) this.move(z, offsets, face);
    }
    if (this.head) {
      nativeSurface(this.model, this.head, z, out);
      return out;
    }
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

  private nativeFaces(): Faces {
    if (!this.model.headBasis) throw new RangeError("Missing native head basis");
    this.native ??= new Faces(this.model, this.model.headBasis);
    return this.native;
  }

  /** Materialise a single stable draw in neutral space, before posing. */
  shape(person: Person, portrait = false): Float32Array {
    if (portrait) {
      // Only the anatomical mean continues into the throat and scalp.
      // A second sampled identity would leak through every tapered vertex.
      const base = new Float32Array(3 * this.model.n);
      addDirections(
        base,
        this.model.groups,
        groupShares(
          FIGURE_GROUPS.map((key) => person.groups[key]),
          person.male,
        ),
      );
      return base;
    }
    if (person.faceModel === 2 && !this.head) return this.nativeFaces().shape(person);
    const { body, shares, eyes } = sampleIdentity(this.model, person);
    const { faceReference, face } = person;
    if (faceReference) {
      // Move the centre of the distribution, never pull a person's draw
      // back towards a mean. Card constraints and manual shifts come last.
      const changes = this.references.flatMap(({ axis, row, groups, scale }) => {
        const target = faceReference[axis];
        if (target === undefined) return [];
        const coverage = person.faceCoverage?.[axis];
        const measured = coverage
          ? groupShares(
              FIGURE_GROUPS.map((key) => coverage[key]),
              person.male,
            )
          : shares;
        // Survey spreads and model spreads are different in millimetres.
        // Transfer most of the measured contrast with room for individual
        // variation. A half-sampled axis gets half the displacement budget.
        const limit = 3.25 * (coverage ? measured.reduce((a, b) => a + b, 0) : 1);
        const delta = clamp(SURVEY_GAIN * (target * scale - dot(groups, measured)), -limit, limit);
        return [{ row, delta }];
      });
      adjust(body, changes, TOLERANCE);
    }
    const shifts = person.faceLocks;
    const { details, strength } = shapeControls(person, shifts);
    const out = this.fit(face, body, strength, shifts, !!person.faceVariation);
    addDirections(out, this.model.groups, shares);
    const {
      skinCount,
      n,
      facial: { ocular },
    } = this.model;
    const count = 3 * (n - skinCount);
    for (let k = 0; k < eyes.length; k++)
      for (let j = 0; j < count; j++) out[3 * skinCount + j]! += eyes[k]! * ocular[k * count + j]!;
    sculpt(this.model, details, out);
    if (this.head) this.age(person, out);
    protectSurface(this.model, out);
    return out;
  }

  /** With a portrait the registered surface is the baseline. Only apply
   * explicitly locked offsets over it, never another random face. */
  edits(face: FaceValues) {
    const { details, strength } = shapeControls({ face, seed: 0 }, undefined, true);
    const changes = this.fit(
      {},
      new Float64Array(this.model.faces + EXTRA_FACE_MODES),
      strength,
      face,
    );
    sculpt(this.model, details, changes, true);
    return changes;
  }

  detail(person: Pick<Person, "face" | "seed" | "faceModel">, skin: Float32Array) {
    const basis = person.faceModel === 2 && !this.head ? this.nativeFaces() : this;
    return planeRelief(this.model, person, skin, basis.anchors);
  }
}
