import { FIGURE_RANGE, type FigureIntimate } from "@ephemera/core";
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
import { CHEST, CLEFT, foldLevel, HIP, section } from "./sections.ts";
import type { Work } from "./work.ts";

type Point = readonly [number, number];

/** Thin-plate spline kernel, in tenths of a metre. */
function plate(a: Point, b: Point): number {
  const r2 = ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) * 100;
  return r2 < 1e-12 ? 0 : 0.5 * r2 * Math.log(r2);
}

/** Skin averaging is separate from movement transfer. A tissue displacement
 * must not pull the other side of a fold through the anchored midline.
 * Keep the full ring for strain, surface fitting and geometric normals. */
export function skinNeighbours(model: BodyModel, sharedEdges?: Uint32Array) {
  const { skinCount: n, template: T } = model;
  const edges = sharedEdges ?? edgesOf(model.skinQuads, n);
  const from = new Uint32Array(n + 1);
  for (let e = 0; e < edges.length; e++) from[edges[e]! + 1]!++;
  for (let v = 0; v < n; v++) from[v + 1]! += from[v]!;
  const at = from.slice(0, n);
  const to = new Uint32Array(edges.length);
  for (let e = 0; e < edges.length; e++) to[at[edges[e]!]!++] = edges[e ^ 1]!;
  const near = new Float32Array(to.length);
  const motion = new Float32Array(to.length);
  // The scanned centre line wanders by up to 1.5 mm. It follows the
  // bone and its own neighbours. Either side can follow that line.
  const seam = 0.0015;
  for (let v = 0; v < n; v++) {
    const x = T[3 * v]!,
      y = T[3 * v + 1]!,
      z = T[3 * v + 2]!;
    const paired =
      Math.abs(x) < 0.04 &&
      ((y > 1.06 && y < 1.36 && z > 0.03) || (y > 0.72 && y < 0.96 && z < -0.01));
    const start = from[v]!,
      end = from[v + 1]!;
    let sum = 0,
      same = 0;
    for (let j = start; j < end; j++) {
      const u = 3 * to[j]!;
      const w = 1 / Math.max(1e-4, long(T[u]! - x, T[u + 1]! - y, T[u + 2]! - z));
      near[j] = w;
      sum += w;
      if (paired && Math.abs(T[u]!) > seam && (Math.abs(x) <= seam || x * T[u]! < 0)) continue;
      motion[j] = w;
      same += w;
    }
    for (let j = start; j < end; j++) {
      near[j]! /= sum;
      motion[j] = same ? motion[j]! / same : near[j]!;
    }
  }
  return { from, to, near, motion };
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
  private readonly motion: Float32Array;
  private bridge: {
    inside: number[];
    blend: number[];
    expansion: number[];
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
        const dx = Math.max(0, x - 0.1) / 0.106;
        const dy = (y - 1.24) / (y > 1.24 ? 0.155 : 0.12);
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
    const neighbours = skinNeighbours(model, sharedEdges);
    this.from = neighbours.from;
    this.to = neighbours.to;
    this.near = neighbours.near;
    this.motion = neighbours.motion;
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

  blur(
    f: Float32Array,
    size: number,
    passes: number,
    list: ArrayLike<number>,
    weights = this.near,
  ): void {
    const len = list.length;
    const next = new Float32Array(size * len);
    const { from, to } = this;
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
            const w = weights[j]!;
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
    const { skinCount } = this.model;
    const out = new Float32Array(3 * skinCount);
    for (let i = 0; i < soft.length; i++) {
      for (let c = 0; c < 3; c++) {
        const at = 3 * corner[3 * i + c]!;
        const w = bary[3 * i + c]!;
        for (let k = 0; k < 3; k++) out[3 * soft[i]! + k]! += w * moved[at + k]!;
      }
    }
    this.blur(out, 3, 3, soft, this.motion);
    return out;
  }

  /**
   * Bridges the breasts with a thin-plate spline through the chest around
   * them. It knows nothing of the mesh, so uneven spacing cannot dent it.
   */
  *flattenChest(P: Float32Array, girthIncrease = 0): Work<void> {
    this.bridge ??= yield* this.planBridge();
    const { inside, blend, expansion, ring, weights } = this.bridge;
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
      P[v3 + 2]! += b * (fz + girthIncrease * expansion[i]! - P[v3 + 2]!);
    }
  }

  /** Each bridged vertex as a fixed weighted sum of the ring around it. */
  private *planBridge(): Work<NonNullable<Anatomy["bridge"]>> {
    const { template: T, skinCount } = this.model;
    const inside: number[] = [];
    const blend: number[] = [];
    const expansion: number[] = [];
    const around: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      if (this.trunk[v] === 0 || T[3 * v + 2]! < -0.02) continue;
      // Bridge the whole anterior chest. Two disjoint ellipses let the
      // scan's existing bust between them become part of the rib wall.
      const x = Math.abs(T[3 * v]!);
      const y = (T[3 * v + 1]! - 1.242) / 0.122;
      const r = Math.hypot(Math.max(0, x - 0.095) / 0.092, y);
      if (r < 1) {
        inside.push(v);
        blend.push(1 - smooth(0.86, 1, r));
        // The perimeter alone misses expansion of the anterior arc in
        // a broad measured chest. Approximate the radial increase as
        // extra circumference / (2π), tapering smoothly to the edge.
        expansion.push(0.17 * (1 - (x / 0.187) ** 4) ** 2 * smooth(1, 0, y * y));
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
    return { inside, blend, expansion, ring, weights };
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
  /** Blend from the flat chest to the smallest standard volume. */
  development: number;
  /** Weight per unit attachment area relative to the reference load, left and right. */
  loadScale: readonly [number, number];
  /** Outward height per skin vertex, in metres. */
  height: Float32Array;
  /** The direction each vertex rises in. */
  direction: Float32Array;
}

export type BreastMorph = FigureIntimate["breasts"];
export type ButtMorph = FigureIntimate["butt"];

export const FLAT_LANDMARK: Point = [0.1202, 1.2633];
/** Subpixel tolerance for coincident contact faces, in metres per side. */
export const CONTACT_EPSILON = 0.00005;
/** Minimum half-width of the skin fixed to the sternum, in template metres. */
export const STERNAL_HALF = 0.007;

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

/**
 * Continuous ribcage frame. Weighting by surface area avoids both sampling
 * bias near the centre and a jump when a landmark moves across a mesh edge.
 */
function chestFrame(
  list: number[],
  P: Float32Array,
  T: Float32Array,
  N: Float32Array,
  area: Float32Array,
  side: number,
  cx: number,
  cy: number,
) {
  let total = 0;
  let ox = 0,
    oy = 0,
    oz = 0;
  let fx = 0,
    fy = 0,
    fz = 0;
  for (const v of list) {
    const i = 3 * v;
    const d2 = (T[i]! * side - cx) ** 2 + (T[i + 1]! - cy) ** 2;
    const w = area[v]! * Math.exp(-d2 / 0.00036);
    total += w;
    ox += w * P[i]!;
    oy += w * P[i + 1]!;
    oz += w * P[i + 2]!;
    const far = area[v]! * Math.exp(-d2 / 0.0018);
    fx += far * N[i]!;
    fy += far * N[i + 1]!;
    fz += far * N[i + 2]!;
  }
  const size = long(fx, fy, fz) || 1;
  return {
    ox: ox / total,
    oy: oy / total,
    oz: oz / total,
    nx: fx / size,
    ny: fy / size,
    nz: fz / size,
  };
}

/** Attachment between arm and chest in the open-arm template. The same
 * gradual transition limits both mobile volume and the opposing tether. */
export function axillaryFascia(ax: number, y: number, z: number): number {
  return (
    smooth(0.135, 0.186, ax) *
    smooth(0.225, 0.202, ax) *
    smooth(1.215, 1.3, y) *
    smooth(1.42, 1.35, y) *
    smooth(0.104, 0.05, z)
  );
}

/** Fullness and support shared by the free pole and its landmark. */
function upperSupport(morph: BreastMorph): number {
  return smooth(0.82, 1.24, morph.upperFullness) * morph.firmness;
}

/** Fit one unloaded surface per side. All distances are in metres, volume in ml per side. */
export function breasts(
  anatomy: Anatomy,
  P: Float32Array,
  ml: number,
  morph: BreastMorph = DEFAULT_BREAST,
  fatDepth?: Float32Array,
): Mound {
  const { skinCount: n, template: T } = anatomy.model;
  const height = new Float32Array(n);
  const direction = new Float32Array(3 * n);
  // The editor also accepts volumes between zero and the first cup size.
  // Grow out of the flat attachment instead of changing roots at 1 mL.
  const development = smooth(0, FIGURE_RANGE.breast[0], ml);
  const loadScale: [number, number] = [1, 1];
  if (ml <= 0) return { height, direction, development, loadScale };
  const placement = smooth(0, 2 * FIGURE_RANGE.breast[0], ml);
  const { normals: N, areas: area } = anatomy.areaAndNormals(P);
  const { shape, projection, splay, spacing, ptosis, upperFullness, lowerFullness, conicality } =
    morph;
  const profile = CHEST[shape];
  const implant = shape === "augmented";
  // The fuller, firmer pole curves back toward its attachment. Keep
  // the longer, sloping upper section of softer reference profiles.
  const dome = upperSupport(morph);
  const widthScale = profile.width / Math.cbrt(projection);
  const taper = clamp((conicality - 0.65) / 0.8, 0, 1);
  const sternalHalf = clamp(0.008 + spacing * 0.023, STERNAL_HALF, 0.024);
  const sternalRamp = implant || shape === "closeSet" ? 0.014 : 0.018;
  const bQuads = anatomy.breastQuads;
  const baseVol = volume(P, bQuads);
  const scratchP = P.slice();

  for (const side of [1, -1] as const) {
    // Split around the requested mean. Clipping each side independently would erase
    // the asymmetry at the upper and lower ends of the volume range.
    const sideMl = ml * (1 + side * morph.asymmetry);
    const targetSideVol = sideMl / 1e6;
    // With increasing load the apex descends in the gravity solve. Keep the
    // unloaded pole inside the thoracic attachment, clear of the lower tether.
    const load = smooth(340, 1500, sideMl);
    const suspension = load * ptosis;
    // Keep the superior attachment high as the mobile volume grows. A soft
    // lower pole can rotate under the ribs instead of growing the footprint
    // equally far down the abdomen. The actual drop is solved under gravity.
    const drape = implant
      ? 0
      : development * (0.45 + 0.55 * smooth(80, 900, sideMl)) * (1 - 0.36 * morph.firmness);
    const cx = mix(FLAT_LANDMARK[0], 0.099 + spacing * 0.035, placement);
    const cy = mix(
      FLAT_LANDMARK[1],
      1.231 +
        morph.heightOffset * 0.033 -
        ptosis * (0.018 - 0.009 * suspension) -
        side * morph.asymmetry * 0.025,
      placement,
    );
    const list: number[] = [];
    for (let v = 0; v < n; v++) {
      if (T[3 * v]! * side > sternalHalf && anatomy.breast[v]! > 0) list.push(v);
    }
    const { ox, oy, oz, nx, ny, nz } = chestFrame(list, P, T, N, area, side, cx, cy);
    // Scale the root with the fitted thorax. The reference dimensions in
    // docs/FIGURE.md are lengths on the chest, not front-view widths.
    // Larger volumes grow more in projection as the chest wall fills up.
    const frame = clamp(Math.abs(ox) / (0.78 * cx), 0.78, 1.35);
    // The attachment runs out of space on the ribs, the free surface does
    // not. Roll the growth of the root off smoothly with the fitted frame.
    const excess = Math.max(0.15, sideMl / 365) - 1;
    const size = 1 + excess / Math.hypot(1, Math.max(0, excess) / (1.3 * frame ** 1.5));
    const rootX = 0.08 * size ** 0.23 * widthScale * Math.sqrt(frame);
    const rootY = (0.068 * size ** 0.26 * profile.length * frame ** 0.25) / projection ** 0.18;
    const radius = Math.cbrt((0.75 * targetSideVol) / Math.PI);
    const depth = Math.max(0, targetSideVol - 0.000365) / (Math.PI * rootX * rootY);
    // Each 5 cm of extra mean depth adds about 465 Pa of load at the root.
    const stress = Math.hypot(1, depth / 0.05);
    loadScale[side === 1 ? 0 : 1] = stress;
    const mobile = 1 - 1 / (stress * stress);
    const round = dome * smooth(90, 300, sideMl) * (1 - mobile);
    const radX = rootX * (1 - 0.07 * round);
    const radY = rootY * (1 - 0.07 * round);
    // Once the free radius exceeds the template chest width,
    // the draped rim needs to leave the wall more normally or it can
    // sweep right across the next column before clearing the ribs.
    const extension = Math.max(0, radius / 0.31 - 1);
    const anchor = implant ? 0 : 0.5 * smooth(0, 1, extension);
    const breadth = (0.47 - 0.09 * taper) * widthScale ** 0.65;
    const length = ((0.32 + 0.05 * ptosis) * profile.length ** 0.75) / Math.sqrt(projection);
    // Outward splay leaves the two sides room to expand. With closely
    // spaced roots, more of the free pole grows towards its neighbour.
    const inward = smooth(0.9, -0.5, spacing + splay);
    const offset = (radius / (Math.abs(ox) + radius)) * (1 - inward * (0.25 + 0.55 / stress));
    // Keep the ribcage tangent independent of the direction of projection.
    // In particular a lateral footprint need not face outwards.
    const latX = (side * nz) / Math.hypot(nz, nx);
    const latZ = (-side * nx) / Math.hypot(nz, nx);
    const upX = side * ny * latZ;
    const upY = Math.hypot(nz, nx);
    const upZ = -side * ny * latX;
    const yaw = (0.56 - 0.22 * drape) * Math.atan2(nx, nz) + side * (0.36 * splay - 0.052);
    const pitch = (profile.pitch * 0.64 - 0.095 * ptosis) * (1 - 0.5 * suspension) + 0.12 * ny;
    const outX = Math.sin(yaw) * Math.cos(pitch);
    const outY = Math.sin(pitch);
    const outZ = Math.cos(yaw) * Math.cos(pitch);

    const innerReach = Math.min(
      radX,
      Math.max(0.035, Math.abs(ox) - sternalHalf) * (1 + 0.28 * drape + 0.17 * round),
    );
    const outerReach = radX * (1.025 + 0.1 * splay + 0.06 * Math.max(0, spacing));
    const upperSpan =
      1.13 + 0.15 * (upperFullness - 1) + mix(0.07 * round, 0.38 * (1.45 - morph.firmness), drape);
    const lowerSpan = 0.945 + 0.17 * (lowerFullness - 1) - 0.06 * drape;
    const apexShiftU = splay * 0.13 * radX;
    const apexShiftY =
      (profile.offset + 0.074 * round - 0.035 * ptosis - 0.07 * drape * (1 - ptosis)) *
      radY *
      (1 - 0.55 * suspension);
    // Fit a hemisphere of the requested volume. Turn it in this side's
    // projection frame, keeping the longer upper attachment and letting
    // the loaded free sweep take over as the root runs out of space.
    const cap = Math.cbrt(2) * radius;
    // Narrow the transverse and vertical axes as projection rises.
    // Balance their area with the inverse scale in the forward axis.
    const equator = cap * widthScale * 1.09;
    const tall = (cap * profile.length) / projection ** 0.18;
    const depthScale = projection ** (1 / 3 + 0.18);
    const medial = 0.14 * cap * inward;
    let linVol = 0;
    for (const v of list) {
      const v3 = 3 * v;
      const dx = P[v3]! - ox;
      const dy = P[v3 + 1]! - oy;
      const dz = P[v3 + 2]! - oz;
      const u = dx * latX + dz * latZ;
      const yRaw = dx * upX + dy * upY + dz * upZ;
      const y = yRaw / radY;
      const width = 1 + profile.taper * (0.46 * smooth(0.06, -0.74, y) - smooth(-0.06, 0.82, y));
      const reach = mix(innerReach, outerReach, smooth(-0.6, 0.6, u / radX)) * width;
      const span = radY * mix(lowerSpan, upperSpan, smooth(-0.38, 0.38, y));
      const wApex = Math.max(0, 1 - (u / reach) ** 2 - (yRaw / span) ** 2);
      const xNorm = (u - apexShiftU * wApex) / reach;
      const yNorm = (yRaw - apexShiftY * wApex) / span;
      const r2 = xNorm * xNorm + yNorm * yNorm;
      if (r2 >= 1) continue;
      const r = Math.sqrt(r2);
      // Taper the longer superior span continuously around the sides,
      // keeping the zero slopes at the common peak and attachment.
      const arc = r + drape * yNorm * smooth(0, 0.22, yNorm) * (1 - r);
      const vertical = section(yNorm > 0 ? profile.upper : profile.lower, arc);
      const across = section(profile.across, arc);
      const outer = smooth(-0.55, 0.45, xNorm);
      const lateral = across + outer * (0.42 + 0.16 * load) * across * (1 - across);
      const diagonal = (yNorm * yNorm) / Math.max(r2, 1e-12);
      const pole = mix(lowerFullness, upperFullness, smooth(-0.22, 0.22, yNorm));
      const relief = mix(lateral, vertical, diagonal) ** (1 + 0.21 * (conicality - 0.94));
      const fullness = 1 + 0.24 * (pole - 1) * smooth(0, 0.66, Math.abs(yNorm));
      const tether = smooth(sternalHalf, sternalHalf + sternalRamp, Math.abs(T[v3]!));
      // Thin the lateral tail as it meets the anterior axillary fold.
      // A wide root must not project the full lobe onto the arm anchors.
      const fascia = axillaryFascia(Math.abs(T[v3]!), T[v3 + 1]!, T[v3 + 2]!);
      const axillary = smooth(0.025, 0.104, T[v3 + 2]!) * (1 - fascia);
      const mask = tether * anatomy.breast[v]! * axillary;
      // Spread the volume around the ribs. A nearly parallel extrusion
      // leaves a narrow stalk, especially when the sternum clips one side.
      // Fan most across the chest and gently around the lower curve.
      const fan = (mix(0.59, 0.37, taper) + 0.08 * load) / Math.sqrt(0.19 + r2);
      const horizontal = fan * xNorm * mix(0.65 + 0.32 * drape, 1, outer);
      const verticalFan = fan * yNorm * mix(0.56 + 0.31 * drape, 0.19, smooth(-0.3, 0.3, yNorm));
      const ex = outX + horizontal * latX + verticalFan * upX;
      const ey = outY + verticalFan * upY;
      const ez = outZ + horizontal * latZ + verticalFan * upZ;
      // Sweep a rounded pole outside the footprint. Its widest section
      // moves out as it grows to leave room for the opposite side. Bring
      // the back of the sweep into the same attachment as the scan curve.
      const free = mobile * smooth(0, 0.2, relief);
      const angle = Math.PI * r;
      const ring = Math.sin(angle);
      const radial = r > 0 ? ring / r : Math.PI;
      const forward = mix(0.5 + 0.5 * Math.cos(angle), relief, 0.32) * fullness;
      const acrossFree = breadth * (radial * xNorm * width + offset * (r < 0.5 ? 1 : ring));
      const upFree = length * radial * yNorm * pole ** 0.35;
      const raised = (relief * fullness) / long(ex, ey, ez);
      const dxFree = side * acrossFree + forward * (outX - side * 0.18) * 0.42;
      // At the fold, leave the ribcage almost normally before wrapping
      // around the underside. A tangent here would turn the wall inside out.
      const bend =
        (1 - 0.36 * mobile * smooth(1.195, 1.128, T[v3 + 1]!)) *
        (1 - anchor * smooth(0.25, 0, relief));
      const dxBase = mix(raised * ex, dxFree, free) * bend;
      const dyBase = mix(raised * ey, upFree + forward * (outY - 0.065 * ptosis), free) * bend;
      const dzBase = mix(raised * ez, forward * outZ, free);
      // Wrap the underside toward its own root. Preserve the length of
      // the sweep until it meets the wall, then leave a positive gap for
      // the two layers. On deep columns limit the arc before it doubles
      // back through the next column. The volume fit below sees the turn.
      // The fat over the ribs occupies part of the fold. A sharp turn
      // on that deeper base would fold the inner layer through itself.
      const base = Math.hypot(1, (fatDepth?.[v] ?? 0) / (0.75 * radius));
      const roll =
        (drape * smooth(0.18, 0.82, -yNorm)) / (base * Math.hypot(1, (stress * stress - 1) / 5));
      let dyOut = dyBase * Math.cos(roll) - dzBase * Math.sin(roll);
      let dzOut = Math.max(0.14 * dzBase, dzBase * Math.cos(roll) + dyBase * Math.sin(roll));
      const returnMedial = smooth(0.24, 0.77, -xNorm) * smooth(0.5, 0.06, spacing);
      let dxOut = dxBase - (side * (0.43 + 0.12 * drape) * returnMedial * dzOut) / stress;
      if (round > 0) {
        // The equator falls at 70% of the root radius. Past it the
        // surface curves back under the pole before blending into skin.
        const sweep = 2.25;
        const theta = sweep * r;
        const arcScale = (r > 0 ? Math.sin(theta) / r : sweep) * (1 - 0.12 * taper * (1 - r2));
        const east = side * (equator * arcScale * xNorm * width + apexShiftU - medial);
        const north = tall * arcScale * yNorm * pole ** 0.18 + apexShiftY;
        const crown = cap * depthScale * Math.cos(theta) * fullness;
        const join = round * smooth(1, 0.5, r);
        const front = crown * Math.cos(pitch) - north * outY;
        dxOut = mix(dxOut, (east * Math.cos(yaw) + front * Math.sin(yaw) - dx) / cap, join);
        dyOut = mix(dyOut, (north * Math.cos(pitch) + crown * outY - dy) / cap, join);
        const depth = 0.29 * cap + front * Math.cos(yaw) - east * Math.sin(yaw) - dz;
        dzOut = mix(dzOut, Math.max(0.1 * dzOut, depth / cap), join);
      }
      const lengthOut = long(dxOut, dyOut, dzOut);
      direction[v3] = mask * dxOut;
      direction[v3 + 1] = mask * dyOut;
      direction[v3 + 2] = mask * dzOut;
      const facing = N[v3]! * dxOut + N[v3 + 1]! * dyOut + N[v3 + 2]! * dzOut;
      linVol += mask * area[v]! * Math.max(0.08 * lengthOut, facing);
    }
    // Calibrate against the actual 3D volume, including lateral spread.
    let scale = Math.min(targetSideVol / Math.max(linVol, 1e-9), 2 * radius);
    // Resolve large overlaps in the volume fit, leaving the elastic
    // indentation to the contact solve. Excess inward growth is redistributed
    // over the free surface by measuring the displaced volume at every trial.
    // The elastic travel at the sternum returns to the scale of the
    // attachment even as the mobile volume keeps growing.
    const indentation = (0.045 * radius) / Math.hypot(1, 2 * extension);
    const applySide = (sVal: number): void => {
      for (const v of list) {
        const v3 = 3 * v;
        const x = P[v3]! + sVal * direction[v3]!;
        scratchP[v3] = side * x < 0 ? indentation * Math.tanh(x / indentation) : x;
        scratchP[v3 + 1] = P[v3 + 1]! + sVal * direction[v3 + 1]!;
        scratchP[v3 + 2] = P[v3 + 2]! + sVal * direction[v3 + 2]!;
      }
    };
    // The projected area estimates only the linear part of the swept volume.
    let last = 0;
    let lastVol = 0;
    for (let iter = 0; iter < 12; iter++) {
      applySide(scale);
      const actual = volume(scratchP, bQuads) - baseVol;
      if (Math.abs(actual - targetSideVol) < Math.max(1e-9, targetSideVol * 1e-7)) break;
      const slope = (actual - lastVol) / (scale - last);
      last = scale;
      lastVol = actual;
      scale = clamp(
        scale + (targetSideVol - actual) / Math.max(slope, 1e-8),
        0.5 * scale,
        1.75 * scale,
      );
    }
    // Resolve the measured displacement into height and direction. Clear
    // this side before fitting the other one against the same flat chest.
    for (const v of list) {
      const v3 = 3 * v;
      const dx = scratchP[v3]! - P[v3]!;
      const dy = scratchP[v3 + 1]! - P[v3 + 1]!;
      const dz = scratchP[v3 + 2]! - P[v3 + 2]!;
      const h = long(dx, dy, dz);
      height[v] = h;
      if (h > 0) {
        direction[v3] = dx / h;
        direction[v3 + 1] = dy / h;
        direction[v3 + 2] = dz / h;
      }
      scratchP[v3] = P[v3]!;
      scratchP[v3 + 1] = P[v3 + 1]!;
      scratchP[v3 + 2] = P[v3 + 2]!;
    }
  }
  return { height, direction, development, loadScale };
}

/**
 * Locate an areolar landmark on the settled surface, then carry it in material
 * coordinates. Seeking the unloaded height maximum puts every style at almost
 * the ribcage angle and makes a downturned landmark point straight ahead.
 * A soft support point averages over adjacent faces instead of snapping to
 * whichever coarse vertex happens to win.
 */
export function breastLandmark(
  anatomy: Anatomy,
  surface: Float32Array,
  area: Float32Array,
  mound: Mound,
  side: 1 | -1,
  morph: BreastMorph = DEFAULT_BREAST,
): Point | null {
  const { template: T, skinCount } = anatomy.model;
  const yaw = side * (0.285 + 0.76 * morph.splay + 0.06 * morph.spacing);
  const pitch =
    CHEST[morph.shape].pitch - 0.09 * (morph.ptosis - 0.25) + 0.065 * upperSupport(morph);
  const nx = Math.sin(yaw) * Math.cos(pitch);
  const ny = Math.sin(pitch);
  const nz = Math.cos(yaw) * Math.cos(pitch);
  const projection = (i: number) => surface[i]! * nx + surface[i + 1]! * ny + surface[i + 2]! * nz;
  let peak = 0;
  for (let v = 0; v < skinCount; v++) {
    if (T[3 * v]! * side > 0) peak = Math.max(peak, mound.height[v]!);
  }
  if (peak < 0.0001) return null;
  // A tilted axis can project the ribcage beyond a shallow dome. Limit
  // the search to that side's relief, with a smooth edge so the landmark
  // cannot jump as the footprint changes.
  const floor = 0.45 * peak;
  let best = -Infinity;
  for (let v = 0; v < skinCount; v++) {
    if (T[3 * v]! * side > 0 && mound.height[v]! > floor) best = Math.max(best, projection(3 * v));
  }
  let x = 0,
    y = 0,
    sum = 0;
  const width = 0.0014 + 0.031 * peak;
  for (let v = 0; v < skinCount; v++) {
    const i = 3 * v;
    const h = mound.height[v]!;
    if (T[i]! * side <= 0 || h <= floor) continue;
    const w =
      area[v]! *
      smooth(floor, 0.7 * peak, h) *
      (h / peak) ** 2 *
      Math.exp((projection(i) - best) / width);
    x += T[i]! * w;
    y += T[i + 1]! * w;
    sum += w;
  }
  return sum > 0
    ? [
        mix(side * FLAT_LANDMARK[0], x / sum, mound.development),
        mix(FLAT_LANDMARK[1], y / sum, mound.development),
      ]
    : null;
}

/** Transfer rear breadth and sagittal relief relative to the fitted pelvis. */
export function sculptButtocks(
  anatomy: Anatomy,
  P: Float32Array,
  morph: ButtMorph,
  male: number,
  tapeConfidence: number,
  hipCm: number,
): void {
  const { template: T, skinCount: n } = anatomy.model;
  const female = 1 - male;
  const hipScale = mix(1, 0.55, tapeConfidence);
  const posteriorScale = mix(1, 0.76, tapeConfidence);
  const trace = HIP[morph.shape];
  // Retain the fitted pelvis and grade only the added volume by frame size.
  const scale = clamp(hipCm / 96, 0.8, 1.35);
  const fold = foldLevel(morph, male);
  const crest = 1.04 + 0.028 * morph.lift;
  const relief = 0.034 + (morph.projection - 1) * 0.043;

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

    const level = (crest - ty) / (crest - fold);
    // Retaining tissue along the sacrum and cleft.
    if (tz < -0.01) {
      const cleftSupport =
        smooth(CLEFT.shallow, CLEFT.deep, -tz) * smooth(CLEFT.low, CLEFT.high, ty);
      const backMask = smooth(-0.01, -0.055, tz) * mix(1, cleftSupport, female);
      const cleftBand = smooth(0.692, 0.732, ty) * smooth(0.942, 0.892, ty);
      const cleftW =
        0.0085 + female * (0.004 * smooth(0.795, 0.945, ty) - 0.0015 * smooth(0.81, 0.75, ty));
      const cleftBell = Math.exp(-((ax / cleftW) ** 2)) * cleftBand * backMask;
      P[v3 + 2]! += cleftBell * cleftRecess;

      // Bound the medial shift by the available space on this side.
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
      const limit = 0.56 * mix(ax, Math.min(ax, Math.abs(P[v3]!)), female);
      const medialPull = (pull * limit) / Math.max(1e-12, (pull ** 4 + limit ** 4) ** 0.25);
      P[v3]! -= side * medialPull;

      // The fitted scan already supplies the underlying gluteal mass.
      const cleftGate = smooth(0.002, 0.013, ax);
      const cheekBack = smooth(-0.022, -0.08, tz) * support;
      const dy = ty - cheekY;
      const lowerT = smooth(0.015, -0.075, dy);
      let scan = 0,
        scanLift = 0;
      if (male > 0) {
        // Preserve the existing correction for the other end of the body blend.
        const upperT = smooth(-0.01, 0.085, dy);
        const spanUp = 0.07 + 0.018 * (morph.upperFullness - 1);
        const spanDn = 0.068 + 0.018 * (morph.lowerFullness - 1);
        const ry = dy >= 0 ? dy / spanUp : dy / spanDn;
        const rx = (ax - cheekCx) / (0.064 * (0.9 + 0.18 * morph.width));
        const r2 = rx * rx + ry * ry;
        const mound = Math.exp(-r2 * 1.08) * cleftGate * cheekBack;

        const poleDelta =
          0.014 * (morph.upperFullness - 1) * upperT + 0.014 * (morph.lowerFullness - 1) * lowerT;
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
        const lowerDrop =
          (isSaggy ? 0.006 : isPear || isHeart ? 0.007 : isFlat ? -0.005 : 0) *
          Math.exp(-(((ax - 0.068) / 0.058) ** 2 + ((ty - (foldBaseY + 0.038)) / 0.042) ** 2)) *
          cleftGate *
          cheekBack;
        scan = (mound * (0.0042 + poleDelta + projGain) + shelfBoost + lowerDrop) * hipScale;
        scanLift =
          isBubble || isAthletic ? mound * 0.006 * upperT : isSaggy ? -mound * 0.006 * lowerT : 0;
      }
      // Subtract the nominal rear contour from the measured profile so
      // the fitted pelvis supplies the baseline shape and circumference.
      const residual =
        relief * section(trace.side, level) - 0.03 * section(HIP.round.side, (1.04 - ty) / 0.29);
      const width = (0.059 + 0.017 * morph.width) * (1 + 0.21 * (morph.lowerFullness - 1) * lowerT);
      const centre = cheekCx + 0.014 * (morph.width - 1) * lowerT;
      const cross = Math.exp(-(((ax - centre) / width) ** 2)) * cleftGate * cheekBack;
      const inferior = Math.exp(-(((ty - fold - 0.046) / 0.043) ** 2));
      const superior = Math.exp(-(((ty - 0.889) / 0.06) ** 2));
      const shape =
        residual +
        0.017 * (morph.lowerFullness - 1) * inferior +
        0.015 * (morph.upperFullness - 1) * superior;
      // Keep the medial cushion when flattening and ease into the upper
      // pole when fullness and projection both amplify a high seat.
      const shift =
        shape < 0 ? shape / (1 - shape / 0.028) : shape / Math.sqrt(1 + (shape / 0.026) ** 2);
      P[v3 + 2]! -= mix(scan, shift * scale * cross * posteriorScale, female);
      P[v3 + 1]! += mix(
        scanLift,
        cross * 0.018 * morph.lift * (0.45 * superior + inferior),
        female,
      );

      // The inferior fold curves upwards laterally and fades into the thigh.
      const foldCurve = ((ax - 0.052) / 0.072) ** 2 * 0.012;
      const foldY = mix(foldBaseY - 0.008, fold, female) + foldCurve;
      const foldSigma = isSaggy ? 0.03 : 0.022;
      const foldBand =
        Math.exp(-(((ty - foldY) / foldSigma) ** 2)) *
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

    // Preserve the waist and proximal thigh as boundary conditions.
    const latZone = smooth(0.085, 0.138, ax) * smooth(0.09, -0.01, tz) * support;
    if (latZone > 0) {
      const upperHip = Math.exp(-(((ty - 0.91) / 0.075) ** 2));
      const trochanter = Math.exp(-(((ty - 0.855) / 0.038) ** 2));
      const lowerHip = Math.exp(-(((ty - 0.785) / 0.09) ** 2));

      let latDelta = 0;
      if (male > 0) {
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
      }
      const outline = section(trace.rear, level) - section(HIP.round.rear, level);
      const breadth = (morph.width - 1) * (0.009 * upperHip + 0.025 * lowerHip);
      const slope = 0.015 * (morph.upperFullness - morph.lowerFullness) * (upperHip - lowerHip);
      const dip = (morph.hipDip - 0.22) * 0.011 * trochanter;
      // The fit already carries the rise in breadth toward the fold.
      // Limit additional outward relief to 9 mm per side at a 96 cm
      // tape so lower fullness and width cannot stack into a ledge.
      const delta = 0.106 * outline + breadth + slope - dip;
      const lateral = scale * (delta > 0 ? delta / (1 + delta / 0.009) : delta);
      P[v3]! += side * mix(latDelta, lateral, female) * latZone * hipScale;
    }
  }
}
