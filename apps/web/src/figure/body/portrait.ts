import { type DensePortrait, prepareDense, registerHead } from "./dense.ts";
import { solve } from "./fit.ts";
import {
  type BodyModel,
  clamp,
  EXTRA_FACE_MODES,
  EXTRA_FACE_STEP,
  headFade,
  smooth,
} from "./model.ts";
import { protectSurface } from "./surface.ts";
import type { Work } from "./work.ts";

// Zero-based GNM Shape indices. Anatomical left is the viewer's right.
// A named eye centre averages its contour, independent of the direction of gaze.
const locations = {
  leftEye: [42, 43, 44, 45, 46, 47],
  rightEye: [36, 37, 38, 39, 40, 41],
  leftInnerEye: [42],
  rightInnerEye: [39],
  leftOuterEye: [45],
  rightOuterEye: [36],
  leftUpperLid: [43, 44],
  rightUpperLid: [37, 38],
  leftLowerLid: [46, 47],
  rightLowerLid: [40, 41],
  leftBrow: [24],
  rightBrow: [19],
  leftBrowTail: [26],
  rightBrowTail: [17],
  bridge: [27],
  noseTip: [30],
  noseBase: [33],
  leftNostril: [35],
  rightNostril: [31],
  leftMouth: [54],
  rightMouth: [48],
  upperLip: [51],
  lowerLip: [57],
  leftCheek: [15],
  rightCheek: [1],
  leftJaw: [12],
  rightJaw: [4],
  chin: [8],
} as const;
export type PortraitPoint = keyof typeof locations;
type Mark = readonly [x: number, y: number, confidence?: number];
type Group = readonly number[];
type Named = Readonly<Partial<Record<PortraitPoint, Mark>> & { leftEye: Mark; rightEye: Mark }>;

/** Frontal image coordinates in common units, x right and y down.
 * Use named points or the 68-point GNM Shape order with null for missing marks. */
type SparsePortrait = Named | readonly (Mark | null)[];
export type PortraitLandmarks = SparsePortrait | DensePortrait;
const names = Object.keys(locations) as PortraitPoint[];

function sample(
  model: BodyModel,
  group: Group,
  value: (vertex: number, local: number) => number,
): number {
  const { vertices, landmarkIndices, landmarkWeights } = model.facial;
  let sum = 0;
  for (const mark of group) {
    for (let i = 3 * mark; i < 3 * mark + 3; i++) {
      const local = landmarkIndices[i]!;
      sum += landmarkWeights[i]! * value(vertices[local]!, local);
    }
  }
  return sum / group.length;
}

/** Neutral front projection in mm for measuring a fit without a renderer. */
export function projectPortrait68(model: BodyModel, skin: Float32Array) {
  return Array.from(
    { length: 68 },
    (_, i) =>
      [
        1000 * sample(model, [i], (v) => skin[4 * v]!),
        -1000 * sample(model, [i], (v) => skin[4 * v + 1]!),
      ] as const,
  );
}

export function projectPortrait(
  model: BodyModel,
  skin: Float32Array,
): Record<PortraitPoint, readonly [number, number]> {
  const out = {} as Record<PortraitPoint, readonly [number, number]>;
  for (const name of names) {
    out[name] = [
      1000 * sample(model, locations[name], (v) => skin[4 * v]!),
      -1000 * sample(model, locations[name], (v) => skin[4 * v + 1]!),
    ];
  }
  return out;
}

interface Observation {
  group: Group;
  point: Mark;
}

function observations(points: SparsePortrait) {
  if (!points || typeof points !== "object") throw new RangeError("Expected portrait landmarks");
  const active: Observation[] = [];
  const add = (group: Group, point: Mark) => {
    if (
      !Array.isArray(point) ||
      point.length < 2 ||
      point.length > 3 ||
      !Number.isFinite(point[0]) ||
      !Number.isFinite(point[1]) ||
      (point[2] !== undefined && (!Number.isFinite(point[2]) || point[2] < 0 || point[2] > 1))
    ) {
      throw new RangeError("Invalid portrait landmark or confidence");
    }
    if (point[2] !== 0) active.push({ group, point });
  };
  if (Array.isArray(points)) {
    if (points.length !== 68) throw new RangeError("Expected 68 portrait landmarks");
    points.forEach((point, i) => {
      if (point !== null) add([i], point);
    });
  } else {
    for (const name of Object.keys(points))
      if (!Object.hasOwn(locations, name)) throw new RangeError("Unknown portrait landmark");
    for (const name of names) {
      const point = (points as Named)[name];
      if (point !== undefined) add(locations[name], point);
    }
  }
  if (active.length < 5) throw new RangeError("Supply at least five portrait landmarks");
  function eye(contour: Group) {
    const named = active.find(({ group }) => group === contour);
    if (named) return [named];
    const marks = active.filter(({ group }) => group.length === 1 && contour.includes(group[0]!));
    if (marks.length < 2) throw new RangeError("Supply both eye centres or their contours");
    return marks;
  }
  return { active, left: eye(locations.leftEye), right: eye(locations.rightEye) };
}

export function isDensePortrait(points: unknown): points is DensePortrait {
  return !!points && typeof points === "object" && "kind" in points && points.kind === "gnm";
}

/** Check and snapshot the image coordinates before scheduling either the
 * body solve or any GPU work. Sparse inputs are made eye-relative. */
export function preparePortrait(model: BodyModel, points: PortraitLandmarks) {
  if (isDensePortrait(points)) return prepareDense(model, points);
  const { active, left, right } = observations(points);
  const centre = (marks: Observation[]) => {
    const total = marks.reduce((s, m) => s + (m.point[2] ?? 1), 0);
    const weights = marks.map(({ group, point }) => ({ group, weight: (point[2] ?? 1) / total }));
    const mean = (axis: 0 | 1) =>
      marks.reduce((s, m, i) => s + m.point[axis] * weights[i]!.weight, 0);
    return { x: mean(0), y: mean(1), weights };
  };
  const a = centre(right);
  const b = centre(left);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const span = Math.hypot(dx, dy);
  if (!(span > 0) || !Number.isFinite(span))
    throw new RangeError("Coincident or invalid eye centres");
  const aligned = active.map(({ group, point: [px, py, weight = 1] }) => {
    const x = (px - a.x) / span;
    const y = (py - a.y) / span;
    const u = (dx / span) * x + (dy / span) * y;
    const v = (dy / span) * x - (dx / span) * y;
    if (!Number.isFinite(u + v) || Math.hypot(u, v) > 8)
      throw new RangeError("Invalid portrait proportions");
    return { group, u, v, weight };
  });
  // The GNM template tells us which landmarks belong below the eyes even
  // before the person's head is available. A mirror reverses this direction.
  const height = (group: Group) => sample(model, group, (i) => model.template[3 * i + 1]!);
  const eyeY = a.weights.reduce((s, m) => s + m.weight * height(m.group), 0);
  if (!aligned.some(({ group, v }) => v < -0.15 && height(group) < eyeY - 0.02))
    throw new RangeError("Expected an unmirrored face with a landmark below the eyes");
  return { kind: "sparse" as const, aligned, right: a.weights, left: b.weights };
}
export type PreparedPortrait = ReturnType<typeof preparePortrait>;

/** Reduce the solve to two rows per supplied point. The identity prior keeps
 * unobserved directions at this person's fitted value, including depth. */
function* estimate(rows: number[][], target: number[], confidence: number[]): Work<number[]> {
  const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
  const gram = rows.map((row) => rows.map((other) => dot(row, other)));
  let coefficients = rows[0]!.map(() => 0);
  for (let pass = 0; pass < 6; pass++) {
    // Both coordinates of an uncertain point lose influence together.
    const variance = confidence.map((weight, i) => {
      const dx = target[2 * i]! - dot(rows[2 * i]!, coefficients);
      const dy = target[2 * i + 1]! - dot(rows[2 * i + 1]!, coefficients);
      const scale = pass === 0 ? 9 : 3.5;
      return (1 + (dx * dx + dy * dy) / (scale * scale)) / Math.max(weight, 1e-6);
    });
    const dual = solve(
      gram.map((row, i) => [
        ...row.map((entry, j) => (i === j ? entry + variance[i >> 1]! : entry)),
        target[i]!,
      ]),
    );
    coefficients = coefficients.map((_, k) =>
      rows.reduce((sum, row, i) => sum + row[k]! * dual[i]!, 0),
    );
    yield;
  }
  return coefficients;
}

/**
 * Fit one private copy of a person's neutral standing head, in metres.
 * The only inputs from the portrait are coordinates. Discard the fitted
 * camera and expression so a tilted head or a smile does not become anatomy.
 */
function* fitSparse(
  model: BodyModel,
  skin: Float32Array,
  portrait: Exclude<PreparedPortrait, DensePortrait>,
  lids: number,
): Work<Float32Array> {
  const { aligned, left, right } = portrait;
  const { vertices, residual, actions } = model.facial;
  const neutral = (group: Group, axis: number) =>
    1000 *
    sample(model, group, (v) => {
      const i = 3 * v + axis;
      return Math.fround(skin[i]! + lids * model.closed.step * model.closed.values[i]!);
    });
  // Apply the same confidence weights to both centres. A poorly located
  // eyelid point should not rotate or rescale every other observation.
  const centre = (marks: typeof right, axis: number) =>
    marks.reduce((s, m) => s + m.weight * neutral(m.group, axis), 0);
  const cx = centre(right, 0),
    cy = centre(right, 1),
    cz = centre(right, 2);
  const ex = centre(left, 0) - cx,
    ey = centre(left, 1) - cy;
  const rows: number[][] = [],
    target: number[] = [],
    confidence: number[] = [];
  for (const { group, u, v, weight } of aligned) {
    const observed = [u * ex - v * ey + cx, u * ey + v * ex + cy];
    const z = neutral(group, 2) - cz;
    confidence.push(weight);
    for (let axis = 0; axis < 2; axis++) {
      const row = Array.from(
        { length: model.faces },
        (_, k) =>
          1000 *
          model.face.step *
          sample(model, group, (i) => model.face.values[3 * (model.n * k + i) + axis]!),
      );
      for (let k = 0; k < EXTRA_FACE_MODES; k++)
        row.push(
          1000 *
            EXTRA_FACE_STEP *
            sample(model, group, (_, i) => residual[3 * (vertices.length * k + i) + axis]!),
        );
      // Weak-perspective camera corrections and small out-of-plane rotations.
      row.push(
        axis === 0 ? 50 : 0,
        axis === 1 ? 50 : 0,
        30 * (axis === 0 ? u : v),
        30 * (axis === 0 ? -v : u),
        axis === 0 ? 0.08 * z : 0,
        axis === 1 ? 0.08 * z : 0,
      );
      for (const action of actions)
        row.push(500 * sample(model, group, (i) => action[3 * i + axis]!));
      row.push(
        300 * model.closed.step * sample(model, group, (i) => model.closed.values[3 * i + axis]!),
      );
      rows.push(row);
      target.push(observed[axis]! - neutral(group, axis));
    }
  }
  yield;
  const coefficients = yield* estimate(rows, target, confidence);
  const delta = new Float32Array(3 * vertices.length);
  for (let k = 0; k < model.faces + EXTRA_FACE_MODES; k++) {
    const weight = clamp(coefficients[k]!, -2, 2);
    const base = k < model.faces;
    const step = weight * (base ? model.face.step : EXTRA_FACE_STEP);
    for (let i = 0; i < vertices.length; i++) {
      const offset = base
        ? 3 * (k * model.n + vertices[i]!)
        : 3 * ((k - model.faces) * vertices.length + i);
      const source = base ? model.face.values : residual;
      for (let j = 0; j < 3; j++) delta[3 * i + j]! += step * source[offset + j]!;
    }
    if (k % 8 === 7) yield;
  }
  return delta;
}

export function* fitPortrait(
  model: BodyModel,
  skin: Float32Array,
  portrait: PreparedPortrait,
  lids: number,
  edits?: Float32Array,
): Work<Float32Array> {
  const { vertices } = model.facial;
  const delta =
    portrait.kind === "gnm"
      ? registerHead(model, skin, portrait)
      : yield* fitSparse(model, skin, portrait, lids);
  // Fade into the neck and scalp before limiting any displacement.
  let peak = 0,
    globePeak = 0;
  const firstEye = model.facial.lining.length;
  for (let i = 0; i < vertices.length; i++) {
    const t = 3 * vertices[i]!;
    const y = model.template[t + 1]!;
    const fade = headFade(y) * smooth(0.022, 0.052, model.template[t + 2]!);
    for (let j = 0; j < 3; j++) {
      if (edits && portrait.kind === "gnm")
        delta[3 * i + j]! += (edits[t + j]! * portrait.seam[i]!) / 255;
      delta[3 * i + j]! *= fade;
    }
    const r = Math.hypot(delta[3 * i]!, delta[3 * i + 1]!, delta[3 * i + 2]!);
    peak = Math.max(peak, r);
    if (i >= firstEye) globePeak = Math.max(globePeak, r);
  }
  if (!Number.isFinite(peak)) throw new RangeError("Unstable portrait fit");
  const limit = portrait.kind === "gnm" ? 0.008 : 0.005;
  if (portrait.kind !== "gnm") {
    if (peak > limit) for (let i = 0; i < delta.length; i++) delta[i]! *= limit / peak;
    return delta;
  }
  if (peak > limit) {
    // An extreme displacement deep inside the mouth must not dilute an
    // unrelated nose, jaw or brow with the procedural identity. Round the
    // transition with a quadratic tangent to the identity and the ceiling.
    // Both globes share one gain, preserving their shape and relative size.
    const half = Math.min(0.0015, peak - limit);
    const start = limit - half;
    const globeGain = globePeak > limit ? limit / globePeak : 1;
    for (let i = 0; i < vertices.length; i++) {
      const k = 3 * i;
      let gain = globeGain;
      if (i < firstEye) {
        const r = Math.hypot(delta[k]!, delta[k + 1]!, delta[k + 2]!);
        if (r <= start) continue;
        gain = r >= limit + half ? limit / r : 1 - (r - start) ** 2 / (4 * half * r);
      }
      for (let j = k; j < k + 3; j++) delta[j]! *= gain;
    }
  }
  protectSurface(model, delta, { skin, seam: portrait.seam, limit });
  return delta;
}
