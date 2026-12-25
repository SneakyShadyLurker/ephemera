import { addDirections, type BodyModel, boneOf, inRegion } from "./model.ts";
import type { Work } from "./work.ts";

export type Measure = "height" | "volume" | "waist" | "hips" | "chest";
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
  private readonly marks: Readonly<Record<"waist" | "hips" | "chest", number>>;
  private readonly top: number;
  private readonly soles: readonly number[];

  private readonly model: BodyModel;

  constructor(model: BodyModel) {
    this.model = model;
    const { template: T, skinCount, skinQuads, n } = model;
    const hidden = inRegion(model, "left_hand", "right_hand", "mouth_sock", "eye_sockets");
    const torso = Uint8Array.from({ length: skinCount }, (_, v) =>
      /arm|elbow|hand/.test(boneOf(model, v)) || hidden(v) ? 0 : 1,
    );
    const seen = new Set<number>();
    const edges: number[] = [];
    for (let i = 0; i < skinQuads.length; i++) {
      const a = skinQuads[i]!;
      const b = skinQuads[(i & ~3) + ((i + 1) & 3)]!;
      const key = Math.min(a, b) * n + Math.max(a, b);
      if (torso[a] === 0 || torso[b] === 0 || seen.has(key)) continue;
      seen.add(key);
      edges.push(a, b);
    }
    this.edges = Uint32Array.from(edges);
    this.marks = {
      waist: this.front(1.055, torso),
      hips: this.front(0.862, torso),
      chest: this.front(1.238, torso),
    };
    let top = 0;
    const soles: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      if (T[3 * v + 1]! > T[3 * top + 1]!) top = v;
      if (T[3 * v + 1]! < 0.004) soles.push(v);
    }
    this.top = top;
    this.soles = soles;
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

  /** A tape around the trunk at a height, bridging hollows the way a tape does. */
  girth(P: Float32Array, y: number): Reading {
    const points: TapePoint[] = [];
    for (let e = 0; e < this.edges.length; e += 2) {
      const a = 3 * this.edges[e]!;
      const b = 3 * this.edges[e + 1]!;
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
        for (let j = 0; j < dense.length; j++) sum += dense[j]! * basis.values[o + j]!;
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
