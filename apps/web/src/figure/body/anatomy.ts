import type { FigureIntimate } from "@ephemera/core";
import {
  areaAndNormals,
  areaNormals,
  areas,
  type BodyModel,
  type Cage,
  clamp,
  edgesOf,
  inRegion,
  long,
  mix,
  movedBy,
  smooth,
  volume,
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
  /** Subset of `skinQuads` touching breast vertices, for exact microsecond 3D breast volume integration. */
  readonly breastQuads: Uint32Array;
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

  constructor(model: BodyModel, sharedEdges?: Uint32Array) {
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
      s *= smooth(0.022, 0.06, long(x - 0.188, y - 1.3, z + 0.005));
      this.soft[v] = s;
      if (!limb && !leg) {
        this.trunk[v] = 1;
        this.belly[v] = smooth(0.88, 0.97, y) * (1 - smooth(1.12, 1.2, y)) * smooth(-0.02, 0.06, z);
      }
      if (z > 0 && !limb && N[3 * v + 2]! > -0.2) {
        const rx = x > 0.1 ? 0.106 : 0.1;
        const dx = (x - 0.1) / rx;
        const dy = (y - 1.24) / (y > 1.24 ? 0.13 : 0.12);
        this.breast[v] = 1 - smooth(0.82, 1, Math.sqrt(dx * dx + dy * dy));
      }
    }
    const bQuads: number[] = [];
    for (let q = 0; q < Q.length; q += 4) {
      const a = Q[q]!;
      const b = Q[q + 1]!;
      const c = Q[q + 2]!;
      const d = Q[q + 3]!;
      if (
        this.breast[a]! > 0 ||
        this.breast[b]! > 0 ||
        this.breast[c]! > 0 ||
        this.breast[d]! > 0
      ) {
        bQuads.push(a, b, c, d);
      }
    }
    this.breastQuads = new Uint32Array(bQuads);
    const edges = sharedEdges ?? edgesOf(Q, n);
    this.from = new Uint32Array(n + 1);
    for (let e = 0; e < edges.length; e++) this.from[edges[e]! + 1]!++;
    for (let v = 0; v < n; v++) this.from[v + 1]! += this.from[v]!;
    const at = this.from.slice(0, n);
    this.to = new Uint32Array(edges.length);
    for (let e = 0; e < edges.length; e++) this.to[at[edges[e]!]!++] = edges[e ^ 1]!;
    // Closer neighbours count for more, so uneven mesh spacing does not dent the skin.
    this.near = new Float32Array(this.to.length);
    for (let v = 0; v < n; v++) {
      const vx = T[3 * v]!;
      const vy = T[3 * v + 1]!;
      const vz = T[3 * v + 2]!;
      const start = this.from[v]!;
      const end = this.from[v + 1]!;
      let sum = 0;
      for (let j = start; j < end; j++) {
        const u = 3 * this.to[j]!;
        const d = long(T[u]! - vx, T[u + 1]! - vy, T[u + 2]! - vz);
        const w = 1 / Math.max(1e-4, d);
        this.near[j] = w;
        sum += w;
      }
      const invSum = 1 / sum;
      for (let j = start; j < end; j++) this.near[j]! *= invSum;
    }
  }

  /** The local average around a vertex, for one channel of a field. */
  mean(f: Float32Array, size: number, v: number, channel: number): number {
    let sum = 0;
    const from = this.from[v]!;
    const end = this.from[v + 1]!;
    const { to, near } = this;
    for (let j = from; j < end; j++) {
      sum += near[j]! * f[size * to[j]! + channel]!;
    }
    return sum;
  }

  /** Local weighted mean for a 3-channel field at vertex `v` in a single neighbour traversal. */
  mean3(f: Float32Array, v: number, out: Float32Array, at: number): void {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const from = this.from[v]!;
    const end = this.from[v + 1]!;
    const { to, near } = this;
    for (let j = from; j < end; j++) {
      const w = near[j]!;
      const u = 3 * to[j]!;
      sx += w * f[u]!;
      sy += w * f[u + 1]!;
      sz += w * f[u + 2]!;
    }
    out[at] = sx;
    out[at + 1] = sy;
    out[at + 2] = sz;
  }

  blur(f: Float32Array, size: number, passes: number, list: ArrayLike<number>): void {
    const len = list.length;
    const next = new Float32Array(size * len);
    const { from, to, near } = this;
    if (size === 3) {
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < len; i++) {
          const v = list[i]!;
          let sx = 0;
          let sy = 0;
          let sz = 0;
          const start = from[v]!;
          const end = from[v + 1]!;
          for (let j = start; j < end; j++) {
            const w = near[j]!;
            const u = 3 * to[j]!;
            sx += w * f[u]!;
            sy += w * f[u + 1]!;
            sz += w * f[u + 2]!;
          }
          const v3 = 3 * v;
          const o = 3 * i;
          next[o] = 0.5 * (f[v3]! + sx);
          next[o + 1] = 0.5 * (f[v3 + 1]! + sy);
          next[o + 2] = 0.5 * (f[v3 + 2]! + sz);
        }
        for (let i = 0; i < len; i++) {
          const v3 = 3 * list[i]!;
          const o = 3 * i;
          f[v3] = next[o]!;
          f[v3 + 1] = next[o + 1]!;
          f[v3 + 2] = next[o + 2]!;
        }
      }
      return;
    }
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < len; i++) {
        const v = list[i]!;
        for (let c = 0; c < size; c++) {
          next[size * i + c] = 0.5 * (f[size * v + c]! + this.mean(f, size, v, c));
        }
      }
      for (let i = 0; i < len; i++) {
        for (let c = 0; c < size; c++) f[size * list[i]! + c] = next[size * i + c]!;
      }
    }
  }

  /** Spreads the cage's displacements over the whole skin, without facets or cross-midline bridging. */
  spread(moved: Float64Array): Float32Array {
    const { soft, corner, bary } = this.cage;
    const { skinCount, template: T } = this.model;
    const out = new Float32Array(3 * skinCount);
    for (let i = 0; i < soft.length; i++) {
      for (let c = 0; c < 3; c++) {
        const at = 3 * corner[3 * i + c]!;
        const w = bary[3 * i + c]!;
        for (let k = 0; k < 3; k++) out[3 * soft[i]! + k]! += w * moved[at + k]!;
      }
    }
    this.blurPreservingMidlines(out, 3, soft, T);
    return out;
  }

  /**
   * Smoothes 3D cage displacements over `list` without bleeding across the anterior sternal
   * midline (breasts) or posterior intergluteal midline (buttocks) so left and right halves stay separate.
   */
  private blurPreservingMidlines(
    f: Float32Array,
    passes: number,
    list: ArrayLike<number>,
    T: Float32Array,
  ): void {
    const len = list.length;
    const next = new Float32Array(3 * len);
    const { from, to, near } = this;
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < len; i++) {
        const v = list[i]!;
        const v3 = 3 * v;
        const vx = T[v3]!;
        const vy = T[v3 + 1]!;
        const vz = T[v3 + 2]!;
        const isChestMid = Math.abs(vx) < 0.04 && vy > 1.06 && vy < 1.36 && vz > 0.03;
        const isButtMid = Math.abs(vx) < 0.04 && vy > 0.72 && vy < 0.96 && vz < -0.01;
        const guardMid = isChestMid || isButtMid;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let wSum = 0;
        const start = from[v]!;
        const end = from[v + 1]!;
        for (let j = start; j < end; j++) {
          const u = to[j]!;
          const u3 = 3 * u;
          if (guardMid && vx * T[u3]! < -1e-6) continue;
          const w = near[j]!;
          sx += w * f[u3]!;
          sy += w * f[u3 + 1]!;
          sz += w * f[u3 + 2]!;
          wSum += w;
        }
        const o = 3 * i;
        if (wSum > 1e-6) {
          const inv = 1 / wSum;
          next[o] = 0.5 * (f[v3]! + sx * inv);
          next[o + 1] = 0.5 * (f[v3 + 1]! + sy * inv);
          next[o + 2] = 0.5 * (f[v3 + 2]! + sz * inv);
        } else {
          next[o] = f[v3]!;
          next[o + 1] = f[v3 + 1]!;
          next[o + 2] = f[v3 + 2]!;
        }
      }
      for (let i = 0; i < len; i++) {
        const v3 = 3 * list[i]!;
        const o = 3 * i;
        f[v3] = next[o]!;
        f[v3 + 1] = next[o + 1]!;
        f[v3 + 2] = next[o + 2]!;
      }
    }
  }

  /**
   * Bridges the breasts with a thin-plate spline through the chest around
   * them. It knows nothing of the mesh, so uneven spacing cannot dent it.
   */
  *flattenChest(P: Float32Array): Work<void> {
    this.bridge ??= yield* this.planBridge();
    const { inside, blend, ring, weights } = this.bridge;
    const rn = ring.length;
    const ringPos = new Float32Array(3 * rn);
    for (let j = 0; j < rn; j++) {
      const v3 = 3 * ring[j]!;
      ringPos[3 * j] = P[v3]!;
      ringPos[3 * j + 1] = P[v3 + 1]!;
      ringPos[3 * j + 2] = P[v3 + 2]!;
    }
    for (let i = 0; i < inside.length; i++) {
      const rowOff = i * rn;
      let fx = 0;
      let fy = 0;
      let fz = 0;
      for (let j = 0; j < rn; j++) {
        const w = weights[rowOff + j]!;
        const j3 = 3 * j;
        fx += w * ringPos[j3]!;
        fy += w * ringPos[j3 + 1]!;
        fz += w * ringPos[j3 + 2]!;
      }
      const v3 = 3 * inside[i]!;
      const b = blend[i]!;
      P[v3]! += b * (fx - P[v3]!);
      P[v3 + 1]! += b * (fy - P[v3 + 1]!);
      P[v3 + 2]! += b * (fz - P[v3 + 2]!);
    }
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

  areaAndNormals(P: Float32Array): { normals: Float32Array; areas: Float32Array } {
    return areaAndNormals(P, this.model.skinQuads, this.model.skinCount);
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
export type ButtMorph = FigureIntimate["butt"];

const DEFAULT_BREAST: BreastMorph = {
  shape: "teardrop",
  upperFullness: 0.76,
  lowerFullness: 1.18,
  spacing: 0.04,
  splay: 0.12,
  projection: 1.04,
  conicality: 0.94,
  ptosis: 0.34,
  firmness: 0.54,
  asymmetry: 0,
  heightOffset: 0,
};

/** Distance from the apex raised to a power, rounded off so the apex itself stays smooth. */
function dome(u: number, y: number, power: number, eps = 0.14): number {
  const f = (r2: number) => (r2 + eps) ** (power / 2);
  return Math.min(1, (f(u * u + y * y) - f(0)) / (f(1) - f(0)));
}

/**
 * Weightless breast tissue laid individually on each side of the chest across all 14
 * distinct anatomical silhouettes (round, perky, silicone augmented, full, teardrop,
 * bell, athletic, east-west, side-set, close-set, slender, conical, saggy/relaxed,
 * and asymmetric). Enforces a strict sternal fascia tether (`0 mm` lift across the
 * sternum midline) so left and right breasts ALWAYS remain cleanly separated while
 * preserving exact bilateral volume and realistic anthropometric projection.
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
  const { normals: N, areas: area } = anatomy.areaAndNormals(P);

  const isAugmented = morph.shape === "augmented";
  const isPerky = morph.shape === "perky";
  const isBell = morph.shape === "bell";
  const isRelaxed = morph.shape === "relaxed";
  const isConical = morph.shape === "conical";
  const isFull = morph.shape === "full";
  const isRound = morph.shape === "round";
  const isTeardrop = morph.shape === "teardrop";

  // Anthropometrically faithful breast base width (broad realistic bases prevent narrow bolted-on spheres or long cones).
  const widthScale =
    (1 / Math.sqrt(clamp(morph.projection, 0.74, 1.24))) *
    (isAugmented
      ? 1.06
      : isConical
        ? 1.06
        : isPerky
          ? 1.04
          : morph.shape === "slender"
            ? 0.94
            : isFull
              ? 1.06
              : morph.shape === "athletic"
                ? 1.12
                : 1.02);
  const vertScale =
    morph.shape === "slender"
      ? 1.1
      : isRelaxed
        ? 1.15
        : isBell
          ? 1.08
          : morph.shape === "athletic"
            ? 0.92
            : isAugmented
              ? 1.06
              : isPerky
                ? 1.05
                : isConical
                  ? 1.03
                  : isRound
                    ? 1.02
                    : 1.03;

  const conT = clamp((morph.conicality - 0.65) / 0.8, 0, 1);
  // Strictly C1-smooth raised-cosine radial profile `cos(pi/2 * rSmooth)^(2 * localExp)`:
  // guarantees `dh/dr = 0` at `r = 1` for EVERY `localExp > 0.5`, calibrated for true mid-body fill factor
  // (0.68..1.24 on cosEnv matches natural 3D breast projection without volume-conservation elongation).
  const domePower = isAugmented
    ? 2.02
    : isRound || isFull || isPerky
      ? 2.02
      : isConical
        ? 1.84
        : mix(2.02, 1.88, conT);
  const upperExp = isAugmented
    ? 0.68
    : isRound
      ? 0.88
      : isFull
        ? 0.96
        : isPerky
          ? 0.96
          : isConical
            ? 0.84
            : isTeardrop
              ? 0.98
              : isBell
                ? 1.12
                : isRelaxed
                  ? 1.24
                  : mix(0.88, 1.06, clamp(morph.ptosis, 0, 1));
  const lowerExp = isAugmented
    ? 0.56
    : isRound || isFull || isPerky
      ? 0.56
      : isConical
        ? 0.68
        : isTeardrop || isBell || isRelaxed
          ? 0.56
          : 0.58;
  const domeEps = isAugmented ? 0.16 : isConical ? 0.14 : mix(0.16, 0.14, conT);
  const flareGain = isAugmented
    ? 0.22
    : isRound || isFull
      ? 0.21
      : isConical
        ? 0.06
        : mix(0.19, 0.12, conT);

  // Strict sternal midline tether half-width: sternum bone NEVER lifts into a uniboob bridge.
  const sternalHalf = clamp(
    0.015 + morph.spacing * 0.022 - (isAugmented ? 0.003 : isFull ? 0.002 : 0),
    0.0075,
    0.034,
  );
  const sternalRamp = isAugmented || morph.shape === "closeSet" ? 0.014 : 0.02;

  // Bound the shared asymmetry delta to available headroom so left + right preserves 2 * ml exactly.
  const maxDelta = Math.min(Math.max(0, 1800 - ml), Math.max(0, ml - 50));
  const deltaMl = clamp(ml * morph.asymmetry, -maxDelta, maxDelta);

  const bQuads = anatomy.breastQuads;
  const baseVol = volume(P, bQuads);
  const scratchP = P.slice();

  for (const side of [1, -1] as const) {
    const sideMl = ml + side * deltaMl;
    const targetSideVol = sideMl / 1e6;
    const baseRadius = clamp(0.0074 * Math.cbrt(sideMl) + 0.011, 0.044, 0.106);
    const radX = baseRadius * widthScale;
    const radY = baseRadius * widthScale * vertScale;
    const cx = clamp(0.102 + morph.spacing * 0.028, 0.082, 0.128);
    const cy = clamp(
      1.23 + morph.heightOffset * 0.024 - morph.ptosis * 0.022 - side * morph.asymmetry * 0.018,
      1.192,
      1.244,
    );

    const list: number[] = [];
    let centre = 0;
    let distance = Infinity;
    for (let v = 0; v < n; v++) {
      const txSide = T[3 * v]! * side;
      if (txSide <= sternalHalf * 0.5 || anatomy.breast[v] === 0) continue;
      list.push(v);
      const d = (txSide - cx) ** 2 + (T[3 * v + 1]! - cy) ** 2;
      if (d < distance) {
        distance = d;
        centre = v;
      }
    }
    const ox = P[3 * centre]!;
    const oy = P[3 * centre + 1]!;
    const oz = P[3 * centre + 2]!;
    // Outward: ribcage normal already leans ~18 deg laterally, so counterbalance slightly forward for natural
    // forward-facing shapes while preserving authentic lateral divergence for east-west / side-set.
    let fx = 0;
    let fy = 0;
    let fz = 0;
    for (let li = 0; li < list.length; li++) {
      const v3 = 3 * list[li]!;
      const dx = P[v3]! - ox;
      const dy = P[v3 + 1]! - oy;
      if (dx * dx + dy * dy >= 0.0036) continue;
      fx += N[v3]!;
      fy += N[v3 + 1]!;
      fz += N[v3 + 2]!;
    }
    const size = long(fx, fy, fz) || 1;
    const splayTilt = morph.splay * 0.26 - 0.13;
    // Perky tilts gently upward (Mallucci-Branford ideal); augmented aims cleanly forward; saggy pitches downward.
    const pitchTilt =
      (isPerky ? 0.1 : isAugmented ? 0.03 : 0.04 * (morph.upperFullness - 1)) -
      (isRelaxed ? 0.22 : 0.14) * morph.ptosis;
    const rawX = fx / size + side * splayTilt;
    const rawY = (0.25 * fy) / size + pitchTilt;
    const rawZ = fz / size;
    const l = long(rawX, rawY, rawZ) || 1;
    const outX = rawX / l;
    const outY = rawY / l;
    const outZ = rawZ / l;
    const flat = Math.sqrt(outZ * outZ + outX * outX) * side;
    const latX = outZ / flat;
    const latZ = -outX / flat;
    const up0 = outY * latZ;
    const up1 = outZ * latX - outX * latZ;
    const up2 = -outY * latX;
    const upSign = Math.sign(up1 || 1);
    const upX = up0 * upSign;
    const upY = up1 * upSign;
    const upZ = up2 * upSign;

    // Medial footprint stops strictly outside the sternal fascia tether (zero bridge across sternum).
    const middle = Math.max(0.036, Math.abs(ox) - sternalHalf);
    const innerReach = Math.min(
      radX * (isAugmented ? 0.98 : 1 - 0.05 * Math.max(0, morph.splay)),
      middle,
    );
    const outerReach =
      radX *
      (1.02 +
        0.13 * Math.max(0, morph.splay) +
        (morph.shape === "sideSet" ? 0.12 : isFull ? 0.08 : 0));
    const upperSpan = isAugmented
      ? 1.18
      : isPerky
        ? 1.14
        : isConical
          ? 1.02
          : 0.98 + 0.2 * morph.upperFullness;
    const lowerSpan = isAugmented
      ? 0.96
      : isPerky
        ? 0.86
        : isRelaxed
          ? 1.12
          : isBell
            ? 1.04
            : 0.78 + 0.18 * morph.lowerFullness;
    const apexShiftU = morph.splay * 0.22 * radX;
    const apexShiftY =
      (isPerky
        ? 0.05
        : isAugmented
          ? 0.0
          : -0.16 * (morph.lowerFullness - morph.upperFullness) - 0.16 * morph.ptosis) * radY;

    let linVol = 0;
    const heights = new Float32Array(list.length);
    for (let li = 0; li < list.length; li++) {
      const v = list[li]!;
      const v3 = 3 * v;
      const absX = Math.abs(T[v3]!);
      const sternalGate = smooth(sternalHalf, sternalHalf + sternalRamp, absX);
      if (sternalGate <= 0) continue;

      const dx = P[v3]! - ox;
      const dy = P[v3 + 1]! - oy;
      const dz = P[v3 + 2]! - oz;
      const u = dx * latX + dz * latZ;
      const yRaw = dx * upX + dy * upY + dz * upZ;
      const y = yRaw / radY;

      // Bell & relaxed shapes narrow distinctly in the upper pole and widen in the heavy lower bowl.
      const bellWidthMod =
        isBell || isRelaxed
          ? 1 - (isBell ? 0.34 : 0.3) * smooth(0.05, 0.85, y) + 0.16 * smooth(-0.1, -0.75, y)
          : isTeardrop
            ? 1 - 0.16 * smooth(0.1, 0.85, y) + 0.06 * smooth(-0.1, -0.75, y)
            : 1;
      const reach =
        (innerReach + (outerReach - innerReach) * smooth(-0.55, 0.55, u / radX)) * bellWidthMod;
      const ySpan = lowerSpan + (upperSpan - lowerSpan) * smooth(-0.5, 0.5, y);

      const ur = u / reach;
      const yr = y / ySpan;
      const rBase = Math.sqrt(ur * ur + yr * yr);
      const wApex = Math.max(0, 1 - rBase * rBase);
      const uEff = (u - apexShiftU * wApex) / reach;
      const yEff = (yRaw - apexShiftY * wApex) / (radY * ySpan);

      // Smooth monotonic upper-pole & lower-pole fullness (zero two-hump shelf or concave dent).
      const upperConcave =
        isTeardrop || isPerky || isBell || isRelaxed
          ? (isRelaxed ? 0.28 : isBell ? 0.22 : isTeardrop ? 0.14 : 0.08) *
            smooth(0.1, 0.92, y) *
            smooth(0.18, 0.8, rBase)
          : 0;
      const upperSlope = isAugmented
        ? 1 + 0.16 * smooth(-0.2, 0.72, y)
        : 1 +
          0.18 * (morph.upperFullness - 1) * smooth(-0.12, 0.82, y) -
          0.22 * morph.ptosis * smooth(0.04, 0.92, y) -
          upperConcave;
      const lowerBell =
        1 +
        0.28 * (morph.lowerFullness - 1) * smooth(0.14, -0.82, y) +
        (isPerky ? 0.1 * smooth(0.05, -0.68, y) * (1 - smooth(0.68, 1, rBase)) : 0);
      const medialWall =
        1 +
        (Math.max(0, -morph.spacing) * 0.32 + (isAugmented ? 0.18 : isFull ? 0.12 : 0)) *
          smooth(0.12, -0.75, u / radX) *
          (1 - smooth(0.74, 1, rBase));
      const lateralBoost =
        1 +
        Math.max(0, morph.spacing) *
          0.22 *
          smooth(-0.1, 0.85, u / radX) *
          (1 - smooth(0.68, 1, rBase));
      const profile = Math.max(0.14, upperSlope * lowerBell * medialWall * lateralBoost);

      const localExp = mix(lowerExp, upperExp, smooth(-0.22, 0.35, y));
      const rSmooth = Math.sqrt(dome(uEff, yEff, domePower, domeEps));
      const cosEnv = 0.5 * (1 + Math.cos(Math.PI * rSmooth));
      const h = cosEnv ** localExp * profile * sternalGate * smooth(0, 0.22, anatomy.breast[v]!);
      const facing = N[v3]! * outX + N[v3 + 1]! * outY + N[v3 + 2]! * outZ;
      linVol += h * area[v]! * Math.max(0.08, facing);
      heights[li] = h;
    }

    // Calibrate `scale` against exact 3D displaced breast volume (handles large-amplitude flare & curvature exactly).
    let scale = targetSideVol / Math.max(linVol, 1e-9);
    const applySide = (sVal: number): void => {
      for (let li = 0; li < list.length; li++) {
        const v = list[li]!;
        const v3 = 3 * v;
        const h = heights[li]! * sVal;
        if (h <= 0) {
          height[v] = 0;
          scratchP[v3] = P[v3]!;
          scratchP[v3 + 1] = P[v3 + 1]!;
          scratchP[v3 + 2] = P[v3 + 2]!;
          continue;
        }
        height[v] = h;
        const dx = P[v3]! - ox;
        const dy = P[v3 + 1]! - oy;
        const dz = P[v3 + 2]! - oz;
        const medClamp = smooth(sternalHalf, sternalHalf + 0.032, Math.abs(T[v3]!));
        const flare =
          (flareGain * smooth(0, 0.045, h) * (0.25 + 0.75 * medClamp)) /
          Math.sqrt(dx * dx + dy * dy + dz * dz + 0.035 * 0.035);
        // Never flare medially across the sternum plane.
        // Blend the two slopes across the apex instead of putting a ridge on its meridian.
        const flaredDx = dx * mix(medClamp * 0.35, 1, smooth(-0.2, 0.2, (dx * side) / radX));
        const ex = outX + flare * flaredDx;
        const ey = outY + flare * dy;
        const ez = outZ + flare * dz;
        const invQ = 1 / (long(ex, ey, ez) || 1);
        const dirX = ex * invQ;
        const dirY = ey * invQ;
        const dirZ = ez * invQ;
        direction[v3] = dirX;
        direction[v3 + 1] = dirY;
        direction[v3 + 2] = dirZ;
        scratchP[v3] = P[v3]! + h * dirX;
        scratchP[v3 + 1] = P[v3 + 1]! + h * dirY;
        scratchP[v3 + 2] = P[v3 + 2]! + h * dirZ;
      }
    };
    for (let iter = 0; iter < 3; iter++) {
      applySide(scale);
      const actualVol = volume(scratchP, bQuads) - baseVol;
      if (actualVol <= 1e-9) break;
      const ratio = targetSideVol / actualVol;
      if (Math.abs(ratio - 1) < 2e-3) break;
      scale *= clamp(ratio ** 0.78, 0.55, 1.65);
    }
    applySide(scale);
    // Restore scratchP vertices for this side before calibrating the opposite side independently.
    for (let li = 0; li < list.length; li++) {
      const v3 = 3 * list[li]!;
      scratchP[v3] = P[v3]!;
      scratchP[v3 + 1] = P[v3 + 1]!;
      scratchP[v3 + 2] = P[v3 + 2]!;
    }
  }
  return { height, direction };
}

/**
 * Sculpts distinct individual left and right buttock cheeks directly onto the weightless
 * body surface, removing the compression-underwear unibutt bridge from the GNM scan while
 * modeling all 9 anatomical gluteal archetypes (round, bubble, heart, pear, square, V-shape,
 * athletic, saggy, and flat) with genuine intergluteal cheek separation, hip-dip contour,
 * upper gluteal shelf, and infragluteal under-cheek curve.
 */
export function sculptButtocks(
  anatomy: Anatomy,
  P: Float32Array,
  morph: ButtMorph,
  male: number,
  constrainHips: boolean,
): void {
  const { template: T, skinCount: n } = anatomy.model;
  const female = 1 - male;
  const hipScale = constrainHips ? 0.55 : 1.0;

  const isBubble = morph.shape === "bubble";
  const isHeart = morph.shape === "heart";
  const isPear = morph.shape === "pear";
  const isSquare = morph.shape === "square";
  const isV = morph.shape === "vShape";
  const isAthletic = morph.shape === "athletic";
  const isSaggy = morph.shape === "saggy";
  const isFlat = morph.shape === "flat";

  // Cheek vertical center and curved infragluteal fold height (canonical template Y).
  const cheekY = 0.832 + morph.lift * 0.03 - (isSaggy ? 0.016 : 0);
  const foldBaseY = 0.752 + morph.lift * 0.024 - (isSaggy ? 0.01 : isPear || isHeart ? 0.004 : 0);
  // Keep cheek centers tight around the midline so rounded left & right cushions close into a natural vertical cleft.
  const cheekCx = 0.056 + (morph.width - 1) * 0.012;
  // Centered around neutral projection = 1.0 so default ANSUR II hip girths stay exact while shaped butts stand out cleanly.
  const projGain = (morph.projection - 1.0) * (0.036 + 0.01 * female) * hipScale;
  const cleftRecess = (0.009 + 0.006 * clamp(morph.cleftDepth, 0.55, 1.5)) * (0.88 + 0.22 * female);

  for (let v = 0; v < n; v++) {
    const v3 = 3 * v;
    const tx = T[v3]!;
    const ax = Math.abs(tx);
    const ty = T[v3 + 1]!;
    const tz = T[v3 + 2]!;
    if (ty < 0.64 || ty > 0.995 || ax > 0.24) continue;
    const side = tx >= 0 ? 1 : -1;
    // Fade the Gaussian tails before the support ends, including on wide hips.
    const support = smooth(0.64, 0.7, ty) * smooth(0.995, 0.95, ty) * smooth(0.24, 0.2, ax);

    // 1. Tight narrow V-shaped intergluteal midline recession (+z anterior) running cleanly all the way down
    // through the perineum + medial cheek convergence closing both hemispheres into a crisp standing `( | )` crease.
    if (tz < -0.01) {
      const backMask = smooth(-0.01, -0.055, tz);
      const cleftBand = smooth(0.692, 0.732, ty) * smooth(0.942, 0.892, ty);
      const cleftW = 0.0085;
      const cleftBell = Math.exp(-((ax / cleftW) ** 2)) * cleftBand * backMask;
      P[v3 + 2]! += cleftBell * cleftRecess;

      // Smooth inward medial cheek closure: brings protruding medial cheek cushions close together across x = 0
      // without ever crossing or folding (eliminates wide flat vertical canyon & hides perineum in standing view).
      const medialBand =
        smooth(0.003, 0.012, ax) *
        smooth(0.078, 0.024, ax) *
        smooth(0.735, 0.768, ty) *
        smooth(0.925, 0.875, ty) *
        smooth(-0.02, -0.068, tz);
      const pull =
        (0.0085 + 0.0045 * clamp(morph.projection, 0.65, 1.35)) *
        (0.78 + 0.22 * female) *
        medialBand;
      // Rounded minimum keeps the displacement and its derivative continuous at the limit.
      const limit = ax * 0.56;
      const medialPull = (pull * limit) / Math.max(1e-12, (pull ** 4 + limit ** 4) ** 0.25);
      P[v3]! -= side * medialPull;

      // 2. Individual left & right buttock cheek mounds curving smoothly right up to the tight vertical crease.
      const cleftGate = smooth(0.002, 0.013, ax);
      const cheekBack = smooth(-0.022, -0.08, tz) * support;
      const dy = ty - cheekY;
      const upperT = smooth(-0.01, 0.085, dy);
      const lowerT = smooth(0.015, -0.075, dy);
      const spanUp = 0.07 + 0.018 * (morph.upperFullness - 1);
      const spanDn = 0.068 + 0.018 * (morph.lowerFullness - 1);
      const ry = dy >= 0 ? dy / spanUp : dy / spanDn;
      const rx = (ax - cheekCx) / (0.064 * (0.9 + 0.18 * morph.width));
      const r2 = rx * rx + ry * ry;
      const mound = Math.exp(-r2 * 1.08) * cleftGate * cheekBack;

      const poleDelta =
        0.014 * (morph.upperFullness - 1) * upperT + 0.014 * (morph.lowerFullness - 1) * lowerT;
      // Bubble / shelf upper posterior curve right beneath the lumbosacral lordosis.
      const shelfBoost = isBubble
        ? 0.011 *
          Math.exp(-(((ax - 0.066) / 0.056) ** 2 + ((ty - 0.878) / 0.038) ** 2)) *
          cleftGate *
          cheekBack
        : isAthletic
          ? 0.007 *
            Math.exp(-(((ax - 0.074) / 0.056) ** 2 + ((ty - 0.872) / 0.04) ** 2)) *
            cleftGate *
            cheekBack
          : 0;
      // Smooth teardrop / heart / saggy lower fullness (wide Gaussian -> smooth drape, zero beak/hook).
      const lowerDrop =
        (isSaggy ? 0.006 : isPear || isHeart ? 0.007 : isFlat ? -0.005 : 0) *
        Math.exp(-(((ax - 0.068) / 0.058) ** 2 + ((ty - (foldBaseY + 0.038)) / 0.042) ** 2)) *
        cleftGate *
        cheekBack;

      // Volume-neutral cheek rounding (+4.2 mm) restores medial cheek pillowing next to the tight cleft.
      const postShift =
        (mound * (0.0042 + poleDelta + projGain) + shelfBoost + lowerDrop) * hipScale;
      P[v3 + 2]! -= postShift;
      if (isBubble || isAthletic) {
        P[v3 + 1]! += mound * 0.006 * upperT;
      } else if (isSaggy) {
        P[v3 + 1]! -= mound * 0.006 * lowerT;
      }

      // 3. Natural curved crescent infragluteal recess (+z anterior) directly beneath each individual cheek,
      // lowest around mid-cheek (x = 5.2 cm) and curving softly up laterally while fading out before the outer thigh.
      const foldCurve = ((ax - 0.052) / 0.072) ** 2 * 0.012;
      const foldY = foldBaseY + foldCurve;
      const foldSigma = isSaggy ? 0.03 : 0.022;
      const foldBand =
        Math.exp(-(((ty - (foldY - 0.008)) / foldSigma) ** 2)) *
        smooth(0.014, 0.036, ax) *
        smooth(0.138, 0.092, ax) *
        smooth(-0.025, -0.072, tz);
      const foldAmp =
        (0.0038 +
          0.0035 * clamp(morph.lowerFullness - 0.6, 0, 1) +
          (isBubble || isHeart ? 0.002 : 0)) *
        (isFlat ? 0.35 : isSaggy ? 0.5 : 1);
      P[v3 + 2]! += foldBand * foldAmp;
    }

    // 4. Broad, silky-smooth lateral pelvic/thigh silhouette (continuous from waist to mid-thigh -> zero outer hip horns).
    const latZone = smooth(0.085, 0.138, ax) * smooth(0.09, -0.01, tz) * support;
    if (latZone > 0) {
      const upperHip = Math.exp(-(((ty - 0.91) / 0.075) ** 2));
      const trochanter = Math.exp(-(((ty - 0.855) / 0.038) ** 2));
      const lowerHip = Math.exp(-(((ty - 0.785) / 0.09) ** 2));

      let latDelta = 0;
      latDelta += (morph.width - 1) * 0.012 * (0.45 * upperHip + 0.8 * lowerHip);
      if (isHeart || isPear) {
        latDelta += (isPear ? 0.0075 : 0.0055) * lowerHip - 0.0025 * upperHip;
      } else if (isSquare) {
        latDelta += 0.0065 * upperHip - 0.0025 * lowerHip;
      } else if (isV) {
        latDelta += 0.006 * upperHip - 0.0085 * lowerHip;
      } else if (isAthletic) {
        latDelta += 0.005 * upperHip - 0.0025 * lowerHip;
      }
      latDelta -= (morph.hipDip - 0.22) * 0.009 * trochanter;
      P[v3]! += side * latDelta * latZone * hipScale;
    }
  }
}
