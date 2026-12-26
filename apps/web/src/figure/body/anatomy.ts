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
  const { normals: N, areas: area } = anatomy.areaAndNormals(P);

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
    const ox = P[3 * centre]!;
    const oy = P[3 * centre + 1]!;
    const oz = P[3 * centre + 2]!;
    // Outward: chest surface direction turned by natural lateral splay and vertical pitch.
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
    const splayTilt = 0.05 + morph.splay * 0.24;
    const pitchTilt = 0.08 * (morph.upperFullness - 1) - 0.14 * morph.ptosis;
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

    const middle = Math.abs(ox) - (morph.spacing < -0.15 ? 0.003 : 0.008);
    const innerReach = Math.min(radX * (1 - 0.06 * Math.max(0, morph.splay)), middle);
    const outerReach =
      radX * (1.04 + 0.14 * Math.max(0, morph.splay) + (morph.shape === "sideSet" ? 0.1 : 0));
    const upperSpan = 1.06 + 0.26 * morph.upperFullness;
    const lowerSpan = 0.72 + 0.22 * morph.lowerFullness;
    const apexShiftU = morph.splay * 0.24 * radX;
    const apexShiftY =
      (-0.14 * (morph.lowerFullness - morph.upperFullness) - 0.14 * morph.ptosis) * radY;

    let volume = 0;
    const heights = new Float32Array(list.length);
    for (let li = 0; li < list.length; li++) {
      const v = list[li]!;
      const v3 = 3 * v;
      const dx = P[v3]! - ox;
      const dy = P[v3 + 1]! - oy;
      const dz = P[v3 + 2]! - oz;
      const u = dx * latX + dz * latZ;
      const yRaw = dx * upX + dy * upY + dz * upZ;
      const y = yRaw / radY;
      const reach = innerReach + (outerReach - innerReach) * smooth(-0.6, 0.6, u / radX);
      const ySpan = lowerSpan + (upperSpan - lowerSpan) * smooth(-0.55, 0.55, y);

      const ur = u / reach;
      const yr = y / ySpan;
      const rBase = Math.sqrt(ur * ur + yr * yr);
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
      const facing = N[v3]! * outX + N[v3 + 1]! * outY + N[v3 + 2]! * outZ;
      volume += h * area[v]! * Math.max(0.05, facing);
      heights[li] = h;
    }
    const scale = sideMl / 1e6 / Math.max(volume, 1e-9);
    for (let li = 0; li < list.length; li++) {
      const v = list[li]!;
      const v3 = 3 * v;
      const h = heights[li]! * scale;
      height[v] = h;
      const dx = P[v3]! - ox;
      const dy = P[v3 + 1]! - oy;
      const dz = P[v3 + 2]! - oz;
      const flare =
        (flareGain * smooth(0, 0.05, h)) / Math.sqrt(dx * dx + dy * dy + dz * dz + 0.035 * 0.035);
      const ex = outX + flare * dx;
      const ey = outY + flare * dy;
      const ez = outZ + flare * dz;
      const invQ = 1 / (long(ex, ey, ez) || 1);
      direction[v3] = ex * invQ;
      direction[v3 + 1] = ey * invQ;
      direction[v3 + 2] = ez * invQ;
    }
  }
  return { height, direction };
}
