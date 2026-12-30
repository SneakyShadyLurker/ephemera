import {
  addDirections,
  type BodyModel,
  clamp,
  edgesOf,
  inRegion,
  movedBy,
  volume,
} from "./model.ts";
import type { Work } from "./work.ts";

export type ProportionMeasure = "shoulders" | "legRatio" | "thigh" | "arm" | "glute";
type Tape = "waist" | "hips" | "chest" | "underbust";
type Pelvis =
  | "hipLine"
  | "waistBreadth"
  | "highHipBreadth"
  | "hipBreadth"
  | "lowerHipBreadth"
  | "waistFront"
  | "belly";
export type Measure = "height" | "volume" | "calf" | Tape | ProportionMeasure | Pelvis;
const FRONT = { cos: 1, sin: 0, invD: 0 };
/** Value in metres or cubic metres, with the tolerance it must be met to. */
export type Targets = Partial<Record<Measure, readonly [value: number, sigma: number]>>;

/** Level, upright view. Widths exclude the arms. Each crop supplies its own pixel scale. */
export interface BodyOutline {
  /** Radians from front toward profile. Omit distance (metres) for an orthographic view. */
  yaw: number;
  distance?: number;
  waistY: number;
  hipY: number;
  hipWidth: number;
  samples: readonly (readonly [y: number, width: number])[];
}

/** Detach sparse observations before yielding. The solve is cubic in the number of constraints. */
export function outlineRows(views: readonly BodyOutline[]) {
  const rows = [];
  for (const { yaw, distance, waistY, hipY, hipWidth, samples } of views) {
    if (
      ![yaw, waistY, hipY, hipWidth].every(Number.isFinite) ||
      hipY <= waistY ||
      hipWidth <= 0 ||
      (distance !== undefined && (!Number.isFinite(distance) || distance < 1))
    )
      throw new RangeError("Invalid body outline calibration");
    for (const [y, width] of samples) {
      const level = (y - waistY) / (hipY - waistY);
      const ratio = width / hipWidth;
      if (!(level >= 0 && level <= 2 && ratio >= 0.25 && ratio <= 2) || rows.length >= 24) {
        throw new RangeError("Expected at most 24 outline samples between waist and upper thighs");
      }
      rows.push({
        level,
        ratio,
        hipWidth,
        cos: Math.cos(yaw),
        sin: Math.sin(yaw),
        invD: distance ? 1 / distance : 0,
        sigma: 0.009,
      });
    }
  }
  return rows;
}

export type OutlineRow = ReturnType<typeof outlineRows>[number];

/** Pre-evaluated state carried between sequential `Fitter.fit` stages to skip redundant passes. */
export interface FitSeed {
  readonly z: Float64Array;
  readonly P: Float32Array;
  /** Unscaled volume Jacobian `dV/dz` evaluated over all directions (only when valid within reuse drift). */
  readonly volGrad?: Float64Array | undefined;
  /** Cumulative step displacement since `volGrad` was evaluated. */
  readonly volGradDrift?: number | undefined;
}

export interface FitResult {
  z: Float64Array;
  P: Float32Array;
  volGrad?: Float64Array | undefined;
  volGradDrift?: number | undefined;
}

/** A measure of a shape and how it changes with it, for every coordinate or for those `at` names. */
interface Reading {
  value: number;
  dense?: Float32Array;
  at: number[];
  slope: number[];
}

type TapePoint = readonly [x: number, z: number, a: number, b: number, t: number];

/** One turn of the outline a tape follows, from a run of points sorted along x. */
function chain(points: readonly TapePoint[]): TapePoint[] {
  const run: TapePoint[] = [];
  for (const q of points) {
    while (run.length > 1) {
      const a = run[run.length - 2]!;
      const b = run[run.length - 1]!;
      if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
      run.pop();
    }
    run.push(q);
  }
  run.pop();
  return run;
}

/** Solves a small symmetric system whose last column is the right side, in place. */
export function solve(rows: number[][]): number[] {
  const size = rows.length;
  for (let i = 0; i < size; i++) {
    const row = rows[i]!;
    const pivot = row[i]!;
    for (let j = i; j <= size; j++) row[j]! /= pivot;
    for (let r = 0; r < size; r++) {
      if (r === i) continue;
      const other = rows[r]!;
      const factor = other[i]!;
      for (let j = i; j <= size; j++) other[j]! -= factor * row[j]!;
    }
  }
  return rows.map((row) => row[size]!);
}

/**
 * GNM's residual directions are measured in standard deviations. If a tape
 * would push one beyond the model's usual range, hold it at the boundary and
 * fit the remainder with the other directions. Clipping the final mesh would
 * lose the height, mass and circumference constraints together.
 */
function fitStep(
  J: Float64Array[],
  error: number[],
  mean: Float64Array,
  spread: Float64Array,
  skeletal: number,
  step: Float64Array,
): void {
  const system = J.map((a, i) => [
    ...J.map((b, j) => a.reduce((sum, v, d) => sum + v * b[d]!, i === j ? 1 : 0)),
    error[i]!,
  ]);
  const fixed = new Uint8Array(mean.length);
  for (;;) {
    const lambda = solve(system.map((row) => row.slice()));
    let worst = -1;
    let limit = 3;
    for (let d = 0; d < mean.length; d++) {
      if (fixed[d]) continue;
      let pull = 0;
      for (let i = 0; i < lambda.length; i++) pull += J[i]![d]! * lambda[i]!;
      step[d] = mean[d]! + pull * spread[d]!;
      if (d >= skeletal && spread[d] !== 0 && Math.abs(step[d]!) > limit) {
        worst = d;
        limit = Math.abs(step[d]!);
      }
    }
    if (worst < 0) return;
    fixed[worst] = 1;
    step[worst] = Math.sign(step[worst]!) * 3;
    const pinned = (step[worst]! - mean[worst]!) / spread[worst]!;
    for (let i = 0; i < J.length; i++) {
      const a = J[i]![worst]!;
      for (let j = 0; j < J.length; j++) system[i]![j]! -= a * J[j]![worst]!;
      system[i]![J.length]! -= a * pinned;
    }
  }
}

/**
 * Finds the most typical body that has the given measures. Shape directions
 * are independent and of unit variance, so this is a small least-squares
 * problem: the measures are constraints, the statistics fill in the rest.
 */
export class Fitter {
  private readonly edges: Uint32Array;
  private readonly lowerEdges: Uint32Array;
  private readonly thighEdges: Uint32Array;
  private readonly calfEdges: Uint32Array;
  private readonly armEdges: Uint32Array;
  private readonly marks: Readonly<Record<Tape, number>>;
  private readonly top: number;
  private readonly soles: readonly number[];
  private readonly shoulderLeft: number;
  private readonly shoulderRight: number;
  private readonly crotch: number;
  private readonly thighMark: number;
  private readonly calfMark: number;
  private readonly armAnchorA: number;
  private readonly armAnchorB: number;
  private readonly armAxis: readonly [number, number, number];
  private readonly armU: readonly [number, number, number];
  private readonly armV: readonly [number, number, number];
  private readonly gluteLeft: number;
  private readonly gluteRight: number;
  private readonly backSpine: number;
  private readonly bellyFront: number;
  /** Natural 1-SD physical scale of each regional proportion across GNM's unit-variance basis. */
  readonly proportionSd: Readonly<Record<ProportionMeasure | "chest" | "underbust", number>>;
  private readonly denseScratch: Float32Array;

  private readonly model: BodyModel;

  constructor(model: BodyModel, sharedEdges?: Uint32Array) {
    this.model = model;
    const { template: T, skinCount, skinQuads, joints, jointNames } = model;
    this.denseScratch = new Float32Array(3 * skinCount);
    const hidden = inRegion(model, "left_hand", "right_hand", "mouth_sock", "eye_sockets");
    const reaching = movedBy(model, /arm|elbow|hand/);
    const walking = movedBy(model, /leg/);
    const lifting = movedBy(model, /left_arm/);
    const torso = Uint8Array.from({ length: skinCount }, (_, v) =>
      reaching(v) || hidden(v) ? 0 : 1,
    );
    const leftThigh = Uint8Array.from({ length: skinCount }, (_, v) =>
      T[3 * v]! > 0.015 && T[3 * v + 1]! > 0.56 && T[3 * v + 1]! < 0.78 && walking(v) ? 1 : 0,
    );
    const leftArm = Uint8Array.from({ length: skinCount }, (_, v) =>
      T[3 * v]! > 0.16 && lifting(v) ? 1 : 0,
    );
    const all = sharedEdges ?? edgesOf(skinQuads, skinCount);
    const edges: number[] = [];
    const lower: number[] = [];
    const ribs = this.front(1.145, torso);
    const waist = this.front(1.055, torso);
    const cut = (T[3 * ribs + 1]! + T[3 * waist + 1]!) / 2;
    const thighEdges: number[] = [];
    const calfEdges: number[] = [];
    const armEdges: number[] = [];
    for (let e = 0; e < all.length; e += 2) {
      const a = all[e]!;
      const b = all[e + 1]!;
      if (torso[a] !== 0 && torso[b] !== 0) {
        edges.push(a, b);
        // A hanging breast can cross the waist and hip tapes. Keep the
        // trunk edges under the ribs for those tapes and the pelvic fit.
        if (T[3 * a + 1]! < cut || T[3 * b + 1]! < cut) lower.push(a, b);
      }
      if (leftThigh[a] !== 0 && leftThigh[b] !== 0) thighEdges.push(a, b);
      if (T[3 * a]! > 0 && T[3 * b]! > 0 && T[3 * a + 1]! < 0.5 && T[3 * b + 1]! < 0.5)
        calfEdges.push(a, b);
      if (leftArm[a] !== 0 && leftArm[b] !== 0) armEdges.push(a, b);
    }
    this.edges = Uint32Array.from(edges);
    this.lowerEdges = Uint32Array.from(lower);
    this.thighEdges = Uint32Array.from(thighEdges);
    this.calfEdges = Uint32Array.from(calfEdges);
    this.armEdges = Uint32Array.from(armEdges);
    this.marks = {
      waist,
      hips: this.front(0.862, torso),
      chest: this.front(1.238, torso),
      underbust: ribs,
    };
    const nearest = (x: number, y: number, z: number, ok?: (v: number) => boolean): number => {
      let best = 0;
      let dist = Infinity;
      for (let v = 0; v < skinCount; v++) {
        if (ok && !ok(v)) continue;
        const d = (T[3 * v]! - x) ** 2 + (T[3 * v + 1]! - y) ** 2 + (T[3 * v + 2]! - z) ** 2;
        if (d < dist) {
          dist = d;
          best = v;
        }
      }
      return best;
    };
    this.shoulderLeft = nearest(0.225, 1.365, -0.01, (v) => T[3 * v]! > 0.16);
    this.shoulderRight = nearest(-0.225, 1.365, -0.01, (v) => T[3 * v]! < -0.16);
    this.crotch = nearest(0, 0.74, 0, (v) => Math.abs(T[3 * v]!) < 0.005 && T[3 * v + 1]! > 0.68);
    this.thighMark = nearest(0.11, 0.67, 0.08, (v) => leftThigh[v] !== 0);
    this.calfMark = nearest(0.11, 0.35, -0.08);
    this.gluteLeft = nearest(0.065, 0.86, -0.13, (v) => torso[v] !== 0 && T[3 * v + 2]! < -0.05);
    this.gluteRight = nearest(-0.065, 0.86, -0.13, (v) => torso[v] !== 0 && T[3 * v + 2]! < -0.05);
    this.backSpine = nearest(0, 0.98, -0.11, (v) => torso[v] !== 0 && T[3 * v + 2]! < -0.04);
    this.bellyFront = this.front(0.94, torso);

    const joint = (name: string): readonly [number, number, number] => {
      const j = jointNames.indexOf(name);
      return j < 0 ? [0, 0, 0] : [joints[3 * j]!, joints[3 * j + 1]!, joints[3 * j + 2]!];
    };
    const a0 = joint("left_arm");
    const a1 = joint("left_elbow");
    const adx = a1[0] - a0[0];
    const ady = a1[1] - a0[1];
    const adz = a1[2] - a0[2];
    const alen = Math.hypot(adx, ady, adz) || 1;
    const ax = adx / alen;
    const ay = ady / alen;
    const az = adz / alen;
    this.armAxis = [ax, ay, az];
    const midX = 0.5 * (a0[0] + a1[0]);
    const midY = 0.5 * (a0[1] + a1[1]);
    const midZ = 0.5 * (a0[2] + a1[2]);
    // Pair of opposing skin vertices at mid-humerus so the slice tracks each body's actual arm length.
    this.armAnchorA = nearest(midX, midY + 0.05, midZ, (v) => leftArm[v] !== 0);
    this.armAnchorB = nearest(midX, midY - 0.05, midZ, (v) => leftArm[v] !== 0);
    // Orthonormal cross-section basis (armU, armV) perpendicular to armAxis.
    const ux0 = 0;
    const uy0 = -az;
    const uz0 = ay;
    const ulen = Math.hypot(ux0, uy0, uz0) || 1;
    const ux = ux0 / ulen;
    const uy = uy0 / ulen;
    const uz = uz0 / ulen;
    this.armU = [ux, uy, uz];
    this.armV = [ay * uz - az * uy, az * ux - ax * uz, ax * uy - ay * ux];

    let top = 0;
    const soles: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      if (T[3 * v + 1]! > T[3 * top + 1]!) top = v;
      if (T[3 * v + 1]! < 0.004) soles.push(v);
    }
    this.top = top;
    this.soles = soles;

    // Precompute natural 1-SD physical scale of each regional measure on GNM's unit-variance basis.
    const unit = new Float64Array(model.k).fill(1);
    const sdOf = (name: keyof typeof this.proportionSd): number => {
      const r = this.response(this.read(T, name), 1, unit);
      let s = 0;
      for (let d = 0; d < r.length; d++) s += r[d]! * r[d]!;
      return Math.max(0.004, Math.sqrt(s));
    };
    this.proportionSd = {
      chest: sdOf("chest"),
      underbust: sdOf("underbust"),
      shoulders: sdOf("shoulders"),
      legRatio: sdOf("legRatio"),
      thigh: sdOf("thigh"),
      arm: sdOf("arm"),
      glute: sdOf("glute"),
    };
  }

  /** The vertex on the body's front nearest to a height of the template. */
  front(y: number, within?: Uint8Array): number {
    const { template: T, skinCount } = this.model;
    let best = 0;
    let distance = Infinity;
    for (let v = 0; v < skinCount; v++) {
      if (T[3 * v + 2]! < 0 || within?.[v] === 0) continue;
      const d = T[3 * v]! ** 2 + (T[3 * v + 1]! - y) ** 2;
      if (d < distance) {
        distance = d;
        best = v;
      }
    }
    return best;
  }

  surface(z: Float64Array): Float32Array {
    const out = this.model.template.slice();
    addDirections(out, this.model.basis, z);
    return out;
  }

  /** The height the soles stand at. */
  floor(P: Float32Array): number {
    return this.soles.reduce((sum, v) => sum + P[3 * v + 1]!, 0) / this.soles.length;
  }

  private section(P: Float32Array, y: number, edgeList: Uint32Array, reference = P): TapePoint[] {
    const points: TapePoint[] = [];
    for (let e = 0; e < edgeList.length; e += 2) {
      const a = 3 * edgeList[e]!;
      const b = 3 * edgeList[e + 1]!;
      const ya = reference[a + 1]!;
      const yb = reference[b + 1]!;
      if (ya < y === yb < y) continue;
      const t = (y - ya) / (yb - ya);
      points.push([P[a]! + t * (P[b]! - P[a]!), P[a + 2]! + t * (P[b + 2]! - P[a + 2]!), a, b, t]);
    }
    return points;
  }

  /** A tape around a subset of mesh edges at height `y`, bridging hollows like a tailor's tape. */
  girth(P: Float32Array, y: number, edgeList: Uint32Array = this.edges): Reading {
    return this.tapeHull(this.section(P, y, edgeList));
  }

  private tapeHull(points: TapePoint[]): Reading {
    points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const hull = [...chain(points), ...chain(points.toReversed())];
    const at: number[] = [];
    const slope: number[] = [];
    let value = 0;
    hull.forEach((p, i) => {
      const next = hull[(i + 1) % hull.length]!;
      const last = hull[(i + hull.length - 1) % hull.length]!;
      const toNext = Math.hypot(p[0] - next[0], p[1] - next[1]) || 1;
      const toLast = Math.hypot(p[0] - last[0], p[1] - last[1]) || 1;
      value += toNext;
      const gx = (p[0] - next[0]) / toNext + (p[0] - last[0]) / toLast;
      const gz = (p[1] - next[1]) / toNext + (p[1] - last[1]) / toLast;
      const t = p[4];
      at.push(p[2], p[3]);
      slope.push(gx * (1 - t), 0, gz * (1 - t), gx * t, 0, gz * t);
    });
    return { value, at, slope };
  }

  /** Width of a horizontal section in camera space, including foreshortening. */
  private width(
    P: Float32Array,
    level: number,
    { cos, sin, invD }: Pick<OutlineRow, "cos" | "sin" | "invD">,
  ): Reading {
    const waist = 3 * this.marks.waist;
    const hip = 3 * this.marks.hips;
    const y = P[waist + 1]! * (1 - level) + P[hip + 1]! * level;
    const project = ([x, z]: TapePoint) => (x * cos + z * sin) / (1 - (z * cos - x * sin) * invD);
    let lo = Infinity,
      hi = -Infinity;
    let left: TapePoint | undefined, right: TapePoint | undefined;
    for (const p of this.section(P, y, this.lowerEdges)) {
      const u = project(p);
      if (u < lo) {
        lo = u;
        left = p;
      }
      if (u > hi) {
        hi = u;
        right = p;
      }
    }
    if (!left || !right || hi <= lo) throw new RangeError("Empty body section");
    const at: number[] = [];
    const slope: number[] = [];
    const edge = ([x, z, a, b, t]: TapePoint, u: number, sign: number) => {
      const w = sign / (1 - (z * cos - x * sin) * invD);
      const dx = w * (cos - u * sin * invD);
      const dz = w * (sin + u * cos * invD);
      // The cut follows the landmarks as both endpoints of the crossing edge move.
      // Limit the projected slope to 2:1 so a nearly horizontal edge cannot dominate the fit.
      const du = dx * (P[b]! - P[a]!) + dz * (P[b + 2]! - P[a + 2]!);
      const dy = clamp(du / (P[b + 1]! - P[a + 1]!), -2, 2);
      at.push(a, b, waist, hip);
      slope.push(
        dx * (1 - t),
        -dy * (1 - t),
        dz * (1 - t),
        dx * t,
        -dy * t,
        dz * t,
        0,
        dy * (1 - level),
        0,
        0,
        dy * level,
        0,
      );
    };
    edge(left, lo, -1);
    edge(right, hi, 1);
    return { value: hi - lo, at, slope };
  }

  /** Width relative to the hip in the same view. Different crops need no common focal length. */
  private outline(P: Float32Array, row: OutlineRow): Reading {
    const span = this.width(P, row.level, row);
    const hip = this.width(P, 1, row);
    const value = span.value / hip.value;
    return {
      value,
      at: [...span.at, ...hip.at],
      slope: [
        ...span.slope.map((d) => d / hip.value),
        ...hip.slope.map((d) => (-value * d) / hip.value),
      ],
    };
  }

  outlineErrors(P: Float32Array, rows: readonly OutlineRow[]): number[] {
    return rows.map((row) => (this.outline(P, row).value - row.ratio) * row.hipWidth);
  }

  /** Cross-sectional tape girth around the upper arm, perpendicular to its scan axis at this body's mid-humerus. */
  private armGirth(P: Float32Array): Reading {
    const [ax, ay, az] = this.armAxis;
    const ia = 3 * this.armAnchorA;
    const ib = 3 * this.armAnchorB;
    const mx = 0.5 * (P[ia]! + P[ib]!);
    const my = 0.5 * (P[ia + 1]! + P[ib + 1]!);
    const mz = 0.5 * (P[ia + 2]! + P[ib + 2]!);
    const [ux, uy, uz] = this.armU;
    const [vx, vy, vz] = this.armV;
    const plane = mx * ax + my * ay + mz * az;
    const points: TapePoint[] = [];
    for (let e = 0; e < this.armEdges.length; e += 2) {
      const a = 3 * this.armEdges[e]!;
      const b = 3 * this.armEdges[e + 1]!;
      const da = P[a]! * ax + P[a + 1]! * ay + P[a + 2]! * az - plane;
      const db = P[b]! * ax + P[b + 1]! * ay + P[b + 2]! * az - plane;
      if (da < 0 === db < 0) continue;
      const t = -da / (db - da);
      const px = P[a]! + t * (P[b]! - P[a]!);
      const py = P[a + 1]! + t * (P[b + 1]! - P[a + 1]!);
      const pz = P[a + 2]! + t * (P[b + 2]! - P[a + 2]!);
      points.push([px * ux + py * uy + pz * uz, px * vx + py * vy + pz * vz, a, b, t]);
    }
    points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const hull = [...chain(points), ...chain(points.toReversed())];
    const at: number[] = [];
    const slope: number[] = [];
    let value = 0;
    hull.forEach((p, i) => {
      const next = hull[(i + 1) % hull.length]!;
      const last = hull[(i + hull.length - 1) % hull.length]!;
      const toNext = Math.hypot(p[0] - next[0], p[1] - next[1]) || 1;
      const toLast = Math.hypot(p[0] - last[0], p[1] - last[1]) || 1;
      value += toNext;
      const gu = (p[0] - next[0]) / toNext + (p[0] - last[0]) / toLast;
      const gv = (p[1] - next[1]) / toNext + (p[1] - last[1]) / toLast;
      const gx = gu * ux + gv * vx;
      const gy = gu * uy + gv * vy;
      const gz = gu * uz + gv * vz;
      const t = p[4];
      at.push(p[2], p[3]);
      slope.push(gx * (1 - t), gy * (1 - t), gz * (1 - t), gx * t, gy * t, gz * t);
    });
    return { value, at, slope };
  }

  /** Measures any named body constraint on `P` in metres (or cubic metres for `volume`). */
  measure(P: Float32Array, name: Measure): number {
    return this.read(P, name).value;
  }

  /** A tape at one of the body's own marks, in centimetres. */
  tape(P: Float32Array, name: Tape): number {
    return 100 * this.measure(P, name);
  }

  /** Fullest horizontal tape in the chest band, in centimetres, after settling.
   * Include the free pole even if it has dropped below the original band. */
  chest(P: Float32Array, height?: Float32Array): number {
    const y = P[3 * this.marks.chest + 1]!;
    const step = (y - P[3 * this.marks.waist + 1]!) / 16;
    let peak = 0;
    for (let i = -6; i <= 4; i++) peak = Math.max(peak, this.girth(P, y + i * step).value);
    if (height) {
      let front = 0;
      let pole = y;
      for (let v = 0; v < height.length; v++) {
        if (height[v]! > 0 && P[3 * v + 2]! > front) {
          front = P[3 * v + 2]!;
          pole = P[3 * v + 1]!;
        }
      }
      if (pole < y - 6 * step) {
        for (let i = 0; i < 6; i++) {
          peak = Math.max(peak, this.girth(P, pole + (i * (y - 6 * step - pole)) / 6).value);
        }
      }
    }
    return 100 * peak;
  }

  height(P: Float32Array): number {
    return P[3 * this.top + 1]! - this.floor(P);
  }

  private read(P: Float32Array, name: Measure): Reading {
    if (name === "height") {
      const share = 1 / this.soles.length;
      return {
        value: this.height(P),
        at: [3 * this.top, ...this.soles.map((v) => 3 * v)],
        slope: [0, 1, 0, ...this.soles.flatMap(() => [0, -share, 0])],
      };
    }
    if (name === "shoulders") {
      const l = 3 * this.shoulderLeft;
      const r = 3 * this.shoulderRight;
      return { value: P[l]! - P[r]!, at: [l, r], slope: [1, 0, 0, -1, 0, 0] };
    }
    if (name === "legRatio") {
      const share = 1 / this.soles.length;
      const c = 3 * this.crotch;
      return {
        value: P[c + 1]! - this.floor(P),
        at: [c, ...this.soles.map((v) => 3 * v)],
        slope: [0, 1, 0, ...this.soles.flatMap(() => [0, -share, 0])],
      };
    }
    if (name === "thigh") return this.girth(P, P[3 * this.thighMark + 1]!, this.thighEdges);
    if (name === "calf") return this.girth(P, P[3 * this.calfMark + 1]!, this.calfEdges);
    if (name === "arm") return this.armGirth(P);
    if (name === "glute") {
      const gl = 3 * this.gluteLeft;
      const gr = 3 * this.gluteRight;
      const bk = 3 * this.backSpine;
      return {
        value: P[bk + 2]! - 0.5 * (P[gl + 2]! + P[gr + 2]!),
        at: [bk, gl, gr],
        slope: [0, 0, 1, 0, 0, -0.5, 0, 0, -0.5],
      };
    }
    if (name === "waistBreadth") return this.width(P, 0, FRONT);
    if (name === "highHipBreadth") return this.width(P, 0.5, FRONT);
    if (name === "hipBreadth") return this.width(P, 1, FRONT);
    if (name === "lowerHipBreadth") return this.width(P, 1.4, FRONT);
    if (name === "belly" || name === "waistFront") {
      const lower = 3 * (name === "belly" ? this.bellyFront : this.marks.waist);
      const upper = 3 * (name === "belly" ? this.marks.waist : this.marks.underbust);
      return {
        value: P[lower + 2]! - P[upper + 2]!,
        at: [lower, upper],
        slope: [0, 0, 1, 0, 0, -1],
      };
    }
    if (name === "hipLine") return this.girth(P, P[3 * this.marks.hips + 1]!, this.lowerEdges);
    if (name === "hips") {
      // The reference hip row anchors outlines, but a tape goes around
      // the fullest part of the seat. Follow its peak down to the crotch
      // without picking up the spread of the thighs below it.
      const hip = P[3 * this.marks.hips + 1]!;
      const step = (hip - P[3 * this.crotch + 1]!) / 5;
      let peak = this.girth(P, hip + step, this.lowerEdges);
      for (let i = 0; i <= 5; i++) {
        const ring = this.girth(P, hip - i * step, this.lowerEdges);
        if (ring.value > peak.value) peak = ring;
      }
      return peak;
    }
    if (name === "underbust") {
      // Carry the same ring of ribs through the fit. A moving horizontal
      // slice can suddenly include the scan's overhanging breast instead.
      const T = this.model.template;
      return this.tapeHull(this.section(P, T[3 * this.marks.underbust + 1]!, this.edges, T));
    }
    if (name !== "volume")
      return this.girth(
        P,
        P[3 * this.marks[name] + 1]!,
        name === "chest" ? this.edges : this.lowerEdges,
      );
    const { skinQuads: Q } = this.model;
    const dense = this.denseScratch;
    dense.fill(0);
    let six = 0;
    for (let q = 0; q < Q.length; q += 4) {
      const a = 3 * Q[q]!;
      const ax = P[a]!;
      const ay = P[a + 1]!;
      const az = P[a + 2]!;
      const q1 = 3 * Q[q + 1]!;
      const q2 = 3 * Q[q + 2]!;
      const q3 = 3 * Q[q + 3]!;
      // Triangle (a, q1, q2)
      let bx = P[q1]!;
      let by = P[q1 + 1]!;
      let bz = P[q1 + 2]!;
      let cx = P[q2]!;
      let cy = P[q2 + 1]!;
      let cz = P[q2 + 2]!;
      let d0 = by * cz - bz * cy;
      let d1 = bz * cx - bx * cz;
      let d2 = bx * cy - by * cx;
      six += ax * d0 + ay * d1 + az * d2;
      dense[a]! += d0;
      dense[a + 1]! += d1;
      dense[a + 2]! += d2;
      dense[q1]! += cy * az - cz * ay;
      dense[q1 + 1]! += cz * ax - cx * az;
      dense[q1 + 2]! += cx * ay - cy * ax;
      dense[q2]! += ay * bz - az * by;
      dense[q2 + 1]! += az * bx - ax * bz;
      dense[q2 + 2]! += ax * by - ay * bx;
      // Triangle (a, q2, q3)
      bx = cx;
      by = cy;
      bz = cz;
      cx = P[q3]!;
      cy = P[q3 + 1]!;
      cz = P[q3 + 2]!;
      d0 = by * cz - bz * cy;
      d1 = bz * cx - bx * cz;
      d2 = bx * cy - by * cx;
      six += ax * d0 + ay * d1 + az * d2;
      dense[a]! += d0;
      dense[a + 1]! += d1;
      dense[a + 2]! += d2;
      dense[q2]! += cy * az - cz * ay;
      dense[q2 + 1]! += cz * ax - cx * az;
      dense[q2 + 2]! += cx * ay - cy * ax;
      dense[q3]! += ay * bz - az * by;
      dense[q3 + 1]! += az * bx - ax * bz;
      dense[q3 + 2]! += ax * by - ay * bx;
    }
    const sixth = 1 / 6;
    for (let i = 0; i < dense.length; i++) dense[i]! *= sixth;
    return { value: six * sixth, dense, at: [], slope: [] };
  }

  /** Unscaled gradient `dV/dz` for every direction with non-zero `spread`, cache-blocked four directions at a time. */
  private volumeGradient(dense: Float32Array, spread: Float64Array): Float64Array {
    const { k, basis, n } = this.model;
    const { values, step } = basis;
    const stride = 3 * n;
    const skinLen = dense.length;
    const out = new Float64Array(k);
    const active: number[] = [];
    for (let d = 0; d < k; d++) if (spread[d]! !== 0) active.push(d);
    const count = active.length;
    const BLOCK = 2048;
    for (let j0 = 0; j0 < skinLen; j0 += BLOCK) {
      const j1 = Math.min(skinLen, j0 + BLOCK);
      let i = 0;
      for (; i + 3 < count; i += 4) {
        const d0 = active[i]!;
        const d1 = active[i + 1]!;
        const d2 = active[i + 2]!;
        const d3 = active[i + 3]!;
        const o0 = d0 * stride;
        const o1 = d1 * stride;
        const o2 = d2 * stride;
        const o3 = d3 * stride;
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        let s3 = 0;
        for (let j = j0; j < j1; j++) {
          const dv = dense[j]!;
          s0 += dv * values[o0 + j]!;
          s1 += dv * values[o1 + j]!;
          s2 += dv * values[o2 + j]!;
          s3 += dv * values[o3 + j]!;
        }
        out[d0]! += s0;
        out[d1]! += s1;
        out[d2]! += s2;
        out[d3]! += s3;
      }
      for (; i < count; i++) {
        const d0 = active[i]!;
        const o0 = d0 * stride;
        let s0 = 0;
        for (let j = j0; j < j1; j++) s0 += dense[j]! * values[o0 + j]!;
        out[d0]! += s0;
      }
    }
    for (let i = 0; i < count; i++) out[active[i]!]! *= step;
    return out;
  }

  /** How a reading changes with each shape direction, in tolerances. */
  private response(reading: Reading, sigma: number, spread: Float64Array): Float64Array {
    const { k, basis, n } = this.model;
    if (reading.dense) {
      const grad = this.volumeGradient(reading.dense, spread);
      const invSigma = 1 / sigma;
      for (let d = 0; d < k; d++) grad[d] = grad[d]! * spread[d]! * invSigma;
      return grad;
    }
    const out = new Float64Array(k);
    const { values, step } = basis;
    const stride = 3 * n;
    for (let d = 0; d < k; d++) {
      const w = (step * spread[d]!) / sigma;
      if (w === 0) continue;
      const o = d * stride;
      let sum = 0;
      for (let j = 0; j < reading.slope.length; j++) {
        sum += reading.slope[j]! * values[o + reading.at[Math.floor(j / 3)]! + (j % 3)]!;
      }
      out[d] = sum * w;
    }
    return out;
  }

  /**
   * `mean` is where the statistics sit for this person; `spread` scales how
   * far each direction may move from it, 1 being one standard deviation.
   */
  *fit(
    targets: Targets,
    mean: Float64Array,
    spread: Float64Array,
    passes = 6,
    seed?: FitSeed,
    outlines: readonly OutlineRow[] = [],
  ): Work<FitResult> {
    const { k, n, skinCount, template, basis, skinQuads } = this.model;
    const skinLen = 3 * skinCount;
    const fullLen = 3 * n;
    const measures = Object.entries(targets) as [Measure | OutlineRow, readonly [number, number]][];
    // Keep silhouettes softer than stated tapes. Independent views can disagree.
    for (const row of outlines) measures.push([row, [row.ratio, row.sigma]]);
    const z = mean.slice();
    const dz = new Float64Array(k);

    let allFree = true;
    for (let d = 0; d < k; d++) {
      if (spread[d]! === 0) {
        allFree = false;
        break;
      }
    }

    // Maintain `P` incrementally over skin vertices during iterations (eyes only added once on return).
    const P = new Float32Array(fullLen);
    let volGrad: Float64Array | undefined;
    let volGradAllFree = false;
    let volGradDrift = Infinity;
    if (seed !== undefined) {
      P.set(seed.P.subarray(0, skinLen));
      let same = true;
      for (let d = 0; d < k; d++) {
        dz[d] = z[d]! - seed.z[d]!;
        if (Math.abs(dz[d]!) >= 1e-5) same = false;
      }
      if (!same) addDirections(P, basis, dz, 0, skinLen);
      else if (seed.volGrad !== undefined && (seed.volGradDrift ?? Infinity) < 0.18) {
        volGrad = seed.volGrad;
        volGradAllFree = true;
        volGradDrift = seed.volGradDrift ?? 0;
      }
    } else {
      P.set(template.subarray(0, skinLen));
      addDirections(P, basis, z, 0, skinLen);
    }

    const step = new Float64Array(k);

    for (let pass = 0; ; pass++) {
      if (pass === passes) {
        // Carry the seed's local identity offsets through to both globes.
        P.set((seed?.P ?? template).subarray(skinLen, fullLen), skinLen);
        if (seed) for (let d = 0; d < k; d++) dz[d] = z[d]! - seed.z[d]!;
        addDirections(P, basis, seed ? dz : z, skinLen, fullLen);
        const exportGrad = volGrad !== undefined && volGradAllFree && volGradDrift < 0.18;
        return {
          z,
          P,
          volGrad: exportGrad ? volGrad : undefined,
          volGradDrift: exportGrad ? volGradDrift : undefined,
        };
      }
      yield;
      const reuseVol = volGrad !== undefined && volGradDrift < 0.18;
      const rows: Reading[] = [];
      const J: Float64Array[] = [];
      for (const [name, [, sigma]] of measures) {
        const reading =
          typeof name !== "string"
            ? this.outline(P, name)
            : name === "volume" && reuseVol
              ? { value: volume(P, skinQuads), at: [], slope: [] }
              : this.read(P, name);
        rows.push(reading);
        if (name === "volume") {
          if (!reuseVol) {
            volGrad = this.volumeGradient(reading.dense!, spread);
            volGradAllFree = allFree;
            volGradDrift = 0;
          }
          const scaled = new Float64Array(k);
          const invSigma = 1 / sigma;
          for (let d = 0; d < k; d++) scaled[d] = volGrad![d]! * spread[d]! * invSigma;
          J.push(scaled);
        } else {
          J.push(this.response(reading, sigma, spread));
        }
        yield;
      }
      const error = rows.map((reading, i) => {
        const [value, sigma] = measures[i]![1];
        let e = (value - reading.value) / sigma;
        for (let d = 0; d < k; d++) {
          if (spread[d]! !== 0) e += (J[i]![d]! * (z[d]! - mean[d]!)) / spread[d]!;
        }
        return e;
      });
      fitStep(J, error, mean, spread, this.model.skeletal, step);
      let largest = 0;
      for (let d = 0; d < k; d++) {
        step[d]! -= z[d]!;
        const mag = Math.abs(step[d]!);
        if (mag > largest) largest = mag;
      }
      const gain = Math.min(1, 1.6 / Math.max(largest, 1e-9));
      for (let d = 0; d < k; d++) {
        const delta = gain * step[d]!;
        dz[d] = delta;
        z[d]! += delta;
      }
      volGradDrift += gain * largest;
      addDirections(P, basis, dz, 0, skinLen);
      if (largest < 0.004) pass = passes - 1;
    }
  }
}
