import type { FigureIntimate } from "@ephemera/core";
import {
  areaNormals,
  areas,
  type BodyModel,
  type Cage,
  clamp,
  edgesOf,
  inRegion,
  mix,
  movedBy,
  smooth,
} from "./model.ts";
import type { Work } from "./work.ts";

type Point = readonly [number, number];

/** Thin-plate spline kernel, in tenths of a metre. */
function plate(a: Point, b: Point): number {
  const r2 = ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) * 100;
  return r2 < 1e-12 ? 0 : 0.5 * r2 * Math.log(r2);
}

/** Where things are on the template, and how the skin follows the tissue's cage. */
export class Anatomy {
  /** 1 where tissue moves, 0 on head, hands and feet. */
  readonly soft: Float32Array;
  readonly belly: Float32Array;
  readonly breast: Float32Array;
  readonly trunk: Float32Array;
  readonly cage: Cage;
  /** Neighbours of each skin vertex, and each one's share of a local average. */
  private readonly from: Uint32Array;
  private readonly to: Uint32Array;
  private readonly near: Float32Array;
  private bridge: {
    inside: number[];
    blend: number[];
    ring: number[];
    weights: Float32Array;
  } | null = null;

  readonly model: BodyModel;

  constructor(model: BodyModel) {
    this.model = model;
    const { skinCount: n, template: T, skinQuads: Q } = model;
    this.cage = model.cage;
    this.soft = new Float32Array(n);
    this.belly = new Float32Array(n);
    this.breast = new Float32Array(n);
    this.trunk = new Float32Array(n);
    const hidden = inRegion(model, "mouth_sock", "eye_sockets");
    const N = areaNormals(T, Q, n);
    const [still, limbs, shoulders, necks, legs] = [
      movedBy(model, /head|eye|hand|foot|toe/),
      movedBy(model, /arm|elbow/),
      movedBy(model, /shoulder/),
      movedBy(model, /neck/),
      movedBy(model, /leg|knee/),
    ];
    for (let v = 0; v < n; v++) {
      const x = Math.abs(T[3 * v]!);
      const y = T[3 * v + 1]!;
      const z = T[3 * v + 2]!;
      if (hidden(v) || still(v)) continue;
      const limb = limbs(v);
      const leg = legs(v);
      let s = 1 - smooth(1.365, 1.41, y);
      if (limb) s = 1 - smooth(0.37, 0.43, x);
      if (shoulders(v)) s = 1 - smooth(1.4, 1.43, y);
      if (necks(v)) s = 0;
      if (leg) s = smooth(0.15, 0.25, y);
      // The pelvis holds the pelvic floor, and a fascia the top of the armpit.
      s *= 1 - (1 - smooth(0.022, 0.05, x)) * (1 - smooth(0.8, 0.83, y)) * smooth(0.6, 0.7, y);
      s *= smooth(0.022, 0.06, Math.hypot(x - 0.188, y - 1.3, z + 0.005));
      this.soft[v] = s;
      if (!limb && !leg) {
        this.trunk[v] = 1;
        this.belly[v] = smooth(0.88, 0.97, y) * (1 - smooth(1.12, 1.2, y)) * smooth(-0.02, 0.06, z);
      }
      if (z > 0 && !limb && N[3 * v + 2]! > -0.2) {
        const rx = x > 0.1 ? 0.106 : 0.1;
        const r = Math.hypot((x - 0.1) / rx, (y - 1.24) / (y > 1.24 ? 0.13 : 0.12));
        this.breast[v] = 1 - smooth(0.82, 1, r);
      }
    }
    const edges = edgesOf(Q, n);
    this.from = new Uint32Array(n + 1);
    for (const v of edges) this.from[v + 1]!++;
    for (let v = 0; v < n; v++) this.from[v + 1]! += this.from[v]!;
    const at = this.from.slice(0, n);
    this.to = new Uint32Array(edges.length);
    for (let e = 0; e < edges.length; e++) this.to[at[edges[e]!]!++] = edges[e ^ 1]!;
    // Closer neighbours count for more, so uneven mesh spacing does not dent the skin.
    this.near = new Float32Array(this.to.length);
    for (let v = 0; v < n; v++) {
      let sum = 0;
      for (let j = this.from[v]!; j < this.from[v + 1]!; j++) {
        const u = 3 * this.to[j]!;
        const d = Math.hypot(
          T[u]! - T[3 * v]!,
          T[u + 1]! - T[3 * v + 1]!,
          T[u + 2]! - T[3 * v + 2]!,
        );
        this.near[j] = 1 / Math.max(1e-4, d);
        sum += this.near[j]!;
      }
      for (let j = this.from[v]!; j < this.from[v + 1]!; j++) this.near[j]! /= sum;
    }
  }

  /** The local average around a vertex, for one channel of a field. */
  mean(f: Float32Array, size: number, v: number, channel: number): number {
    let sum = 0;
    for (let j = this.from[v]!; j < this.from[v + 1]!; j++) {
      sum += this.near[j]! * f[size * this.to[j]! + channel]!;
    }
    return sum;
  }

  blur(f: Float32Array, size: number, passes: number, list: ArrayLike<number>): void {
    const next = new Float32Array(size * list.length);
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < list.length; i++) {
        const v = list[i]!;
        for (let c = 0; c < size; c++) {
          next[size * i + c] = 0.5 * (f[size * v + c]! + this.mean(f, size, v, c));
        }
      }
      for (let i = 0; i < list.length; i++) {
        for (let c = 0; c < size; c++) f[size * list[i]! + c] = next[size * i + c]!;
      }
    }
  }

  /** Spreads the cage's displacements over the whole skin, without facets. */
  spread(moved: Float64Array): Float32Array {
    const { soft, corner, bary } = this.cage;
    const out = new Float32Array(3 * this.model.skinCount);
    for (let i = 0; i < soft.length; i++) {
      for (let c = 0; c < 3; c++) {
        const at = 3 * corner[3 * i + c]!;
        const w = bary[3 * i + c]!;
        for (let k = 0; k < 3; k++) out[3 * soft[i]! + k]! += w * moved[at + k]!;
      }
    }
    this.blur(out, 3, 3, soft);
    return out;
  }

  /**
   * Bridges the breasts with a thin-plate spline through the chest around
   * them. It knows nothing of the mesh, so uneven spacing cannot dent it.
   */
  *flattenChest(P: Float32Array): Work<void> {
    this.bridge ??= yield* this.planBridge();
    const { inside, blend, ring, weights } = this.bridge;
    const flat = new Float32Array(3 * inside.length);
    inside.forEach((_, i) => {
      ring.forEach((v, j) => {
        const w = weights[i * ring.length + j]!;
        for (let k = 0; k < 3; k++) flat[3 * i + k]! += w * P[3 * v + k]!;
      });
    });
    inside.forEach((v, i) => {
      for (let k = 0; k < 3; k++) P[3 * v + k]! += blend[i]! * (flat[3 * i + k]! - P[3 * v + k]!);
    });
  }

  /** Each bridged vertex as a fixed weighted sum of the ring around it. */
  private *planBridge(): Work<NonNullable<Anatomy["bridge"]>> {
    const { template: T, skinCount } = this.model;
    const inside: number[] = [];
    const blend: number[] = [];
    const around: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      if (this.trunk[v] === 0 || T[3 * v + 2]! < -0.02) continue;
      const r = Math.hypot((Math.abs(T[3 * v]!) - 0.095) / 0.092, (T[3 * v + 1]! - 1.242) / 0.122);
      if (r < 1) {
        inside.push(v);
        blend.push(1 - smooth(0.86, 1, r));
      } else if (r < 1.24) around.push(v);
    }
    // Unrolled around the trunk, so the side of the chest is not foreshortened.
    const at = (v: number): Point => [
      0.17 * Math.atan2(T[3 * v]!, T[3 * v + 2]! + 0.03),
      T[3 * v + 1]!,
    ];
    const ring = around.filter((_, i) => i % Math.max(1, Math.ceil(around.length / 190)) === 0);
    const points = ring.map(at);
    const n = ring.length;
    const size = n + 3;
    const plane = (p: Point) => [1, 10 * p[0], 10 * p[1]];
    // The spline system beside the identity, turned into its inverse by elimination.
    const A = Array.from({ length: size }, (_, i) => {
      const row = new Float64Array(2 * size);
      const p = points[i];
      for (let j = 0; j < size; j++) {
        const q = points[j];
        if (p && q) row[j] = plate(p, q) + (i === j ? 2e-3 : 0);
        else if (p) row[j] = plane(p)[j - n]!;
        else if (q) row[j] = plane(q)[i - n]!;
      }
      row[size + i] = 1;
      return row;
    });
    for (let c = 0; c < size; c++) {
      if (c % 12 === 0) yield;
      let best = c;
      for (let r = c + 1; r < size; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[best]![c]!)) best = r;
      const pivot = A[best]!;
      A[best] = A[c]!;
      A[c] = pivot;
      const d = pivot[c]!;
      for (let j = c; j < 2 * size; j++) pivot[j]! /= d;
      for (let r = 0; r < size; r++) {
        const row = A[r]!;
        const f = row[c]!;
        if (r === c || f === 0) continue;
        for (let j = c; j < 2 * size; j++) row[j]! -= f * pivot[j]!;
      }
    }
    const weights = new Float32Array(inside.length * n);
    for (const [i, v] of inside.entries()) {
      if (i % 64 === 0) yield;
      const x = at(v);
      const row = [...points.map((q) => plate(x, q)), ...plane(x)];
      for (let j = 0; j < n; j++) {
        let w = 0;
        for (let k = 0; k < size; k++) w += row[k]! * A[k]![size + j]!;
        weights[i * n + j] = w;
      }
    }
    return { inside, blend, ring, weights };
  }

  areas(P: Float32Array): Float32Array {
    return areas(P, this.model.skinQuads, this.model.skinCount);
  }

  normals(P: Float32Array): Float32Array {
    return areaNormals(P, this.model.skinQuads, this.model.skinCount);
  }
}

export interface Mound {
  /** Outward height per skin vertex, in metres. */
  height: Float32Array;
  /** The direction each vertex rises in. */
  direction: Float32Array;
}

export type BreastMorph = FigureIntimate["breasts"];

const DEFAULT_BREAST: BreastMorph = {
  shape: "teardrop",
  upperFullness: 0.84,
  lowerFullness: 1.12,
  spacing: 0.02,
  splay: 0.12,
  projection: 1.0,
  conicality: 0.96,
  ptosis: 0.34,
  asymmetry: 0,
  heightOffset: 0,
};

/** Distance from the apex raised to a power, rounded off so the apex itself stays smooth. */
function dome(u: number, y: number, power: number, eps = 0.14): number {
  const f = (r2: number) => (r2 + eps) ** (power / 2);
  return Math.min(1, (f(u * u + y * y) - f(0)) / (f(1) - f(0)));
}

/**
 * Weightless breast tissue laid on the chest across distinct anatomical silhouettes
 * (round, teardrop, bell, athletic, east-west, side-set, close-set, slender, conical,
 * relaxed, and asymmetric), preserving bilateral volume while sculpting authentic
 * upper/lower pole fullness, intermammary spacing, lateral splay, and dome profile.
 */
export function breasts(
  anatomy: Anatomy,
  P: Float32Array,
  ml: number,
  morph: BreastMorph = DEFAULT_BREAST,
): Mound {
  const { model } = anatomy;
  const { skinCount: n, template: T } = model;
  const height = new Float32Array(n);
  const direction = new Float32Array(3 * n);
  const N = anatomy.normals(P);
  const area = anatomy.areas(P);

  const widthScale = 1 / Math.sqrt(clamp(morph.projection, 0.72, 1.42));
  const vertScale =
    morph.shape === "slender"
      ? 1.12
      : morph.shape === "relaxed"
        ? 1.1
        : morph.shape === "athletic"
          ? 0.94
          : morph.shape === "round"
            ? 1.03
            : 1.0;
  const conT = clamp((morph.conicality - 0.65) / 0.8, 0, 1);
  const domePower = mix(2.45, 1.38, conT);
  const domeExp = mix(0.86, 1.52, conT);
  const domeEps = mix(0.18, 0.055, conT);
  const flareGain = mix(0.24, 0.11, conT) + (morph.shape === "round" ? 0.04 : 0);

  // Bound the shared asymmetry delta to available headroom so left + right preserves 2 * ml exactly.
  const maxDelta = Math.min(Math.max(0, 1800 - ml), Math.max(0, ml - 50));
  const deltaMl = clamp(ml * morph.asymmetry, -maxDelta, maxDelta);

  for (const side of [1, -1] as const) {
    const sideMl = ml + side * deltaMl;
    const baseRadius = Math.max(0.052, 0.0102 * Math.cbrt(sideMl));
    const radX = baseRadius * widthScale;
    const radY = baseRadius * widthScale * vertScale;
    const cx = clamp(0.1 + morph.spacing * 0.024, 0.082, 0.118);
    const cy = clamp(
      1.226 + morph.heightOffset * 0.022 - morph.ptosis * 0.014 - side * morph.asymmetry * 0.018,
      1.202,
      1.246,
    );

    const list: number[] = [];
    let centre = 0;
    let distance = Infinity;
    for (let v = 0; v < n; v++) {
      if (T[3 * v]! * side <= 0.002 || anatomy.breast[v] === 0) continue;
      list.push(v);
      const d = (T[3 * v]! * side - cx) ** 2 + (T[3 * v + 1]! - cy) ** 2;
      if (d < distance) {
        distance = d;
        centre = v;
      }
    }
    const o = [P[3 * centre]!, P[3 * centre + 1]!, P[3 * centre + 2]!] as const;
    // Outward: chest surface direction turned by natural lateral splay and vertical pitch.
    const f = [0, 0, 0] as [number, number, number];
    for (const v of list) {
      if (Math.hypot(P[3 * v]! - o[0], P[3 * v + 1]! - o[1]) >= 0.06) continue;
      for (let k = 0; k < 3; k++) f[k]! += N[3 * v + k]!;
    }
    const size = Math.hypot(...f) || 1;
    const splayTilt = 0.05 + morph.splay * 0.24;
    const pitchTilt = 0.08 * (morph.upperFullness - 1) - 0.14 * morph.ptosis;
    const raw = [
      f[0] / size + side * splayTilt,
      (0.25 * f[1]) / size + pitchTilt,
      f[2] / size,
    ] as const;
    const l = Math.hypot(...raw) || 1;
    const out = [raw[0] / l, raw[1] / l, raw[2] / l] as const;
    const flat = Math.hypot(out[2], out[0]) * side;
    const lateral = [out[2] / flat, 0, -out[0] / flat] as const;
    const up = [
      out[1] * lateral[2],
      out[2] * lateral[0] - out[0] * lateral[2],
      -out[1] * lateral[0],
    ].map((v, _, all) => v * Math.sign(all[1]! || 1)) as [number, number, number];

    const middle = Math.abs(o[0]) - (morph.spacing < -0.15 ? 0.003 : 0.008);
    const innerReach = Math.min(radX * (1 - 0.06 * Math.max(0, morph.splay)), middle);
    const outerReach =
      radX * (1.04 + 0.14 * Math.max(0, morph.splay) + (morph.shape === "sideSet" ? 0.1 : 0));
    const upperSpan = 1.06 + 0.26 * morph.upperFullness;
    const lowerSpan = 0.72 + 0.22 * morph.lowerFullness;
    const apexShiftU = morph.splay * 0.24 * radX;
    const apexShiftY =
      (-0.14 * (morph.lowerFullness - morph.upperFullness) - 0.14 * morph.ptosis) * radY;

    let volume = 0;
    const heights = list.map((v) => {
      const d = [0, 1, 2].map((k) => P[3 * v + k]! - o[k]!) as [number, number, number];
      const u = d[0] * lateral[0] + d[2] * lateral[2];
      const yRaw = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
      const y = yRaw / radY;
      const reach = innerReach + (outerReach - innerReach) * smooth(-0.6, 0.6, u / radX);
      const ySpan = lowerSpan + (upperSpan - lowerSpan) * smooth(-0.55, 0.55, y);

      const rBase = Math.hypot(u / reach, y / ySpan);
      const wApex = Math.max(0, 1 - rBase * rBase);
      const uEff = (u - apexShiftU * wApex) / reach;
      const yEff = (yRaw - apexShiftY * wApex) / (radY * ySpan);

      const upperSlope =
        1 +
        0.28 * (morph.upperFullness - 1) * smooth(-0.1, 0.85, y) -
        0.24 * morph.ptosis * smooth(0.05, 0.95, y);
      const lowerBell = 1 + 0.3 * (morph.lowerFullness - 1) * smooth(0.15, -0.85, y);
      const medialBoost =
        1 +
        Math.max(0, -morph.spacing) *
          0.35 *
          smooth(0.1, -0.8, u / radX) *
          (1 - smooth(0.65, 1, rBase));
      const lateralBoost =
        1 +
        Math.max(0, morph.spacing) *
          0.24 *
          smooth(-0.1, 0.85, u / radX) *
          (1 - smooth(0.65, 1, rBase));
      const profile = Math.max(0.15, upperSlope * lowerBell * medialBoost * lateralBoost);

      const h =
        (1 - dome(uEff, yEff, domePower, domeEps)) ** domeExp *
        profile *
        smooth(0, 0.25, anatomy.breast[v]!);
      const facing = N[3 * v]! * out[0] + N[3 * v + 1]! * out[1] + N[3 * v + 2]! * out[2];
      volume += h * area[v]! * Math.max(0.05, facing);
      return h;
    });
    const scale = sideMl / 1e6 / Math.max(volume, 1e-9);
    list.forEach((v, i) => {
      const h = heights[i]! * scale;
      height[v] = h;
      const d = [0, 1, 2].map((k) => P[3 * v + k]! - o[k]!);
      const flare = (flareGain * smooth(0, 0.05, h)) / Math.hypot(Math.hypot(...d), 0.035);
      const e = [0, 1, 2].map((k) => out[k]! + flare * d[k]!);
      const q = Math.hypot(...e) || 1;
      for (let k = 0; k < 3; k++) direction[3 * v + k] = e[k]! / q;
    });
  }
  return { height, direction };
}
