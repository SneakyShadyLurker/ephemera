import { addDirections, type BodyModel, boneOf, inRegion } from "./model.ts";
import type { Work } from "./work.ts";

export type ProportionMeasure = "shoulders" | "legRatio" | "thigh" | "arm" | "glute" | "belly";
export type Measure = "height" | "volume" | "waist" | "hips" | "chest" | ProportionMeasure;
/** Value in metres or cubic metres, with the tolerance it must be met to. */
export type Targets = Partial<Record<Measure, readonly [value: number, sigma: number]>>;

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
 * Finds the most typical body that has the given measures. Shape directions
 * are independent and of unit variance, so this is a small least-squares
 * problem: the measures are constraints, the statistics fill in the rest.
 */
export class Fitter {
  private readonly edges: Uint32Array;
  private readonly thighEdges: Uint32Array;
  private readonly armEdges: Uint32Array;
  private readonly marks: Readonly<Record<"waist" | "hips" | "chest", number>>;
  private readonly top: number;
  private readonly soles: readonly number[];
  private readonly shoulderLeft: number;
  private readonly shoulderRight: number;
  private readonly crotch: number;
  private readonly thighMark: number;
  private readonly armMid: readonly [number, number, number];
  private readonly armAxis: readonly [number, number, number];
  private readonly armU: readonly [number, number, number];
  private readonly armV: readonly [number, number, number];
  private readonly gluteLeft: number;
  private readonly gluteRight: number;
  private readonly backSpine: number;
  private readonly bellyFront: number;
  private readonly sternumFront: number;
  /** Natural 1-SD physical scale of each regional proportion across GNM's unit-variance basis. */
  readonly proportionSd: Readonly<Record<ProportionMeasure, number>>;

  private readonly model: BodyModel;

  constructor(model: BodyModel) {
    this.model = model;
    const { template: T, skinCount, skinQuads, n, joints, jointNames } = model;
    const hidden = inRegion(model, "left_hand", "right_hand", "mouth_sock", "eye_sockets");
    const torso = Uint8Array.from({ length: skinCount }, (_, v) =>
      /arm|elbow|hand/.test(boneOf(model, v)) || hidden(v) ? 0 : 1,
    );
    const leftThigh = Uint8Array.from({ length: skinCount }, (_, v) =>
      T[3 * v]! > 0.015 &&
      T[3 * v + 1]! > 0.56 &&
      T[3 * v + 1]! < 0.78 &&
      /leg/.test(boneOf(model, v))
        ? 1
        : 0,
    );
    const leftArm = Uint8Array.from({ length: skinCount }, (_, v) =>
      T[3 * v]! > 0.16 && /left_arm/.test(boneOf(model, v)) ? 1 : 0,
    );
    const seen = new Set<number>();
    const edges: number[] = [];
    const thighEdges: number[] = [];
    const armEdges: number[] = [];
    for (let i = 0; i < skinQuads.length; i++) {
      const a = skinQuads[i]!;
      const b = skinQuads[(i & ~3) + ((i + 1) & 3)]!;
      const key = Math.min(a, b) * n + Math.max(a, b);
      if (seen.has(key)) continue;
      seen.add(key);
      if (torso[a] !== 0 && torso[b] !== 0) edges.push(a, b);
      if (leftThigh[a] !== 0 && leftThigh[b] !== 0) thighEdges.push(a, b);
      if (leftArm[a] !== 0 && leftArm[b] !== 0) armEdges.push(a, b);
    }
    this.edges = Uint32Array.from(edges);
    this.thighEdges = Uint32Array.from(thighEdges);
    this.armEdges = Uint32Array.from(armEdges);
    this.marks = {
      waist: this.front(1.055, torso),
      hips: this.front(0.862, torso),
      chest: this.front(1.238, torso),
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
    this.crotch = nearest(0, 0.74, 0, (v) => Math.abs(T[3 * v]!) < 0.025 && T[3 * v + 1]! > 0.68);
    this.thighMark = nearest(0.11, 0.67, 0.08, (v) => leftThigh[v] !== 0);
    this.gluteLeft = nearest(0.065, 0.86, -0.13, (v) => torso[v] !== 0 && T[3 * v + 2]! < -0.05);
    this.gluteRight = nearest(-0.065, 0.86, -0.13, (v) => torso[v] !== 0 && T[3 * v + 2]! < -0.05);
    this.backSpine = nearest(0, 0.98, -0.11, (v) => torso[v] !== 0 && T[3 * v + 2]! < -0.04);
    this.bellyFront = nearest(0, 1.03, 0.17, (v) => torso[v] !== 0 && T[3 * v + 2]! > 0.05);
    this.sternumFront = nearest(0, 1.28, 0.16, (v) => torso[v] !== 0 && T[3 * v + 2]! > 0.05);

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
    this.armMid = [0.5 * (a0[0] + a1[0]), 0.5 * (a0[1] + a1[1]), 0.5 * (a0[2] + a1[2])];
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
    const sdOf = (name: ProportionMeasure): number => {
      const r = this.response(this.read(T, name), 1, unit);
      let s = 0;
      for (let d = 0; d < r.length; d++) s += r[d]! * r[d]!;
      return Math.max(0.004, Math.sqrt(s));
    };
    this.proportionSd = {
      shoulders: sdOf("shoulders"),
      legRatio: sdOf("legRatio"),
      thigh: sdOf("thigh"),
      arm: sdOf("arm"),
      glute: sdOf("glute"),
      belly: sdOf("belly"),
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

  /** A tape around a subset of mesh edges at height `y`, bridging hollows like a tailor's tape. */
  girth(P: Float32Array, y: number, edgeList: Uint32Array = this.edges): Reading {
    const points: TapePoint[] = [];
    for (let e = 0; e < edgeList.length; e += 2) {
      const a = 3 * edgeList[e]!;
      const b = 3 * edgeList[e + 1]!;
      const ya = P[a + 1]!;
      const yb = P[b + 1]!;
      if (ya < y === yb < y) continue;
      const t = (y - ya) / (yb - ya);
      points.push([P[a]! + t * (P[b]! - P[a]!), P[a + 2]! + t * (P[b + 2]! - P[a + 2]!), a, b, t]);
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
      const gx = (p[0] - next[0]) / toNext + (p[0] - last[0]) / toLast;
      const gz = (p[1] - next[1]) / toNext + (p[1] - last[1]) / toLast;
      const t = p[4];
      at.push(p[2], p[3]);
      slope.push(gx * (1 - t), 0, gz * (1 - t), gx * t, 0, gz * t);
    });
    return { value, at, slope };
  }

  /** Cross-sectional tape girth around the upper arm, perpendicular to its scan axis. */
  private armGirth(P: Float32Array): Reading {
    const [ax, ay, az] = this.armAxis;
    const [mx, my, mz] = this.armMid;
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
  tape(P: Float32Array, name: "waist" | "hips" | "chest"): number {
    return 100 * this.girth(P, P[3 * this.marks[name] + 1]!).value;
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
    if (name === "belly") {
      const bf = 3 * this.bellyFront;
      const sf = 3 * this.sternumFront;
      return {
        value: P[bf + 2]! - P[sf + 2]!,
        at: [bf, sf],
        slope: [0, 0, 1, 0, 0, -1],
      };
    }
    if (name !== "volume") return this.girth(P, P[3 * this.marks[name] + 1]!);
    const { skinCount, skinQuads: Q } = this.model;
    const dense = new Float32Array(3 * skinCount);
    let six = 0;
    for (let q = 0; q < Q.length; q += 4) {
      for (let s = 0; s < 2; s++) {
        const a = 3 * Q[q]!;
        const b = 3 * Q[q + 1 + s]!;
        const c = 3 * Q[q + 2 + s]!;
        for (let i = 0; i < 3; i++) {
          const j = (i + 1) % 3;
          const k = (i + 2) % 3;
          const da = P[b + j]! * P[c + k]! - P[b + k]! * P[c + j]!;
          six += P[a + i]! * da;
          dense[a + i]! += da / 6;
          dense[b + i]! += (P[c + j]! * P[a + k]! - P[c + k]! * P[a + j]!) / 6;
          dense[c + i]! += (P[a + j]! * P[b + k]! - P[a + k]! * P[b + j]!) / 6;
        }
      }
    }
    return { value: six / 6, dense, at: [], slope: [] };
  }

  /** How a reading changes with each shape direction, in tolerances. */
  private response(reading: Reading, sigma: number, spread: Float64Array): Float64Array {
    const { k, basis, n } = this.model;
    const out = new Float64Array(k);
    for (let d = 0; d < k; d++) {
      const w = (basis.step * spread[d]!) / sigma;
      if (w === 0) continue;
      const o = d * 3 * n;
      let sum = 0;
      if (reading.dense) {
        const { dense } = reading;
        const { values } = basis;
        // Four sums side by side, so that no addition waits for the one before it.
        let [b, c, e] = [0, 0, 0];
        const whole = dense.length & ~3;
        for (let j = 0; j < whole; j += 4) {
          sum += dense[j]! * values[o + j]!;
          b += dense[j + 1]! * values[o + j + 1]!;
          c += dense[j + 2]! * values[o + j + 2]!;
          e += dense[j + 3]! * values[o + j + 3]!;
        }
        for (let j = whole; j < dense.length; j++) sum += dense[j]! * values[o + j]!;
        sum += b + c + e;
      } else {
        for (let j = 0; j < reading.slope.length; j++) {
          sum += reading.slope[j]! * basis.values[o + reading.at[Math.floor(j / 3)]! + (j % 3)]!;
        }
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
  ): Work<{ z: Float64Array; P: Float32Array }> {
    const { k } = this.model;
    const measures = Object.entries(targets) as [Measure, readonly [number, number]][];
    const z = mean.slice();
    for (let pass = 0; ; pass++) {
      const P = this.surface(z);
      if (pass === passes) return { z, P };
      yield;
      const rows = measures.map(([name]) => this.read(P, name));
      const J: Float64Array[] = [];
      for (const [i, reading] of rows.entries()) {
        J.push(this.response(reading, measures[i]![1][1], spread));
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
      const lambda = solve(
        J.map((a, i) => [
          ...J.map((b, j) => a.reduce((sum, v, d) => sum + v * b[d]!, i === j ? 1 : 0)),
          error[i]!,
        ]),
      );
      let largest = 0;
      const step = new Float64Array(k);
      for (let d = 0; d < k; d++) {
        const pull = lambda.reduce((sum, l, i) => sum + J[i]![d]! * l, 0);
        step[d] = mean[d]! + pull * spread[d]! - z[d]!;
        largest = Math.max(largest, Math.abs(step[d]!));
      }
      const gain = Math.min(1, 1.6 / Math.max(largest, 1e-9));
      for (let d = 0; d < k; d++) z[d]! += gain * step[d]!;
      if (largest < 0.004) pass = passes - 1;
    }
  }
}
