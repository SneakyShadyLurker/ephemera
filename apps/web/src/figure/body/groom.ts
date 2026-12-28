import type { FigureBeard, FigureHair, FigurePubic, HairStyle } from "@ephemera/core";
import { Collider } from "./collider.ts";
import combs from "./combs.json";
import { random } from "./face.ts";
import { areaNormals, type BodyModel, clamp, inRegion, long, mix, smooth } from "./model.ts";
import type { Work } from "./work.ts";

/*
 * Plant roots on the fitted skin, comb the guides and bind fibres to them.
 * WebGPU expands those bindings after each pose.
 */

export type Vec = [number, number, number];

export interface Strands {
  count: number;
  /** Points of every strand, from root to tip. */
  points: number;
  /** Four numbers per point: x, y, z in metres, and how far along it lies. */
  at: Float32Array<ArrayBuffer>;
  /** Four per strand: a shade of its own, its place in the hair from 0, inmost, to 1, its lock's shade, and its width in metres. */
  own: Float32Array<ArrayBuffer>;
  /** Three vec4 offsets per beard follicle, sampled from its planting quad. */
  facialMotion?: Float32Array<ArrayBuffer>;
}

/** Every style uses the same compact rest pose. Distances are in metres. */
export interface GroomedHair {
  count: number;
  points: number;
  /** Coarse guide nodes (position and mobility). Zero mobility anchors roots, ties and pins. */
  spines: Float32Array<ArrayBuffer>;
  /** Rest lock centres including curl and weave, with the local spread in w. */
  locks: Float32Array<ArrayBuffer>;
  /** Three vec4s per follower. Guide indices and cut, root offset and flyaway,
   * then two blend weights and two scatter coordinates. */
  bindings: Float32Array<ArrayBuffer>;
  own: Float32Array<ArrayBuffer>;
  /** Part location, recession and thinning. */
  scalp: Vec;
  /** Fraction of a lock over which individual roots gather. */
  release: number;
  /** Radians along a full fibre, before trimming. */
  frizz: number;
  twist: number;
  plait: number;
  bands: { at: Vec; axis: Vec; radius: number }[];
}

export const GUIDE_POINTS = 24;
const TAU = 2 * Math.PI;

/**
 * The hairline, as heights on the template by the angle around the head from
 * the front: over the forehead, the temples, around the ears, along the nape.
 */
export const HAIRLINE: readonly (readonly [angle: number, height: number])[] = [
  [0, 1.669],
  [20, 1.671],
  [36, 1.668],
  [50, 1.654],
  [62, 1.638],
  [72, 1.61],
  [80, 1.594],
  [90, 1.606],
  [104, 1.611],
  [116, 1.602],
  [128, 1.576],
  [142, 1.553],
  [180, 1.546],
];

/** How far inside the hairline a point of the template lies, in metres. */
function insideHair(x: number, y: number, z: number): number {
  const angle = (Math.atan2(Math.abs(x), z - 0.03) * 180) / Math.PI;
  const i = HAIRLINE.findIndex(([at]) => at >= angle);
  if (i <= 0) return y - HAIRLINE[0]![1];
  const [from, low] = HAIRLINE[i - 1]!;
  const [to, high] = HAIRLINE[i]!;
  return y - mix(low, high, clamp((angle - from) / (to - from), 0, 1));
}

/** Where someone's head stands beside the template's: it is moved and scaled, never turned. */
class Head {
  readonly scale: number;
  private readonly own: Vec;
  private readonly template: Vec;

  constructor(model: BodyModel, skin: Float32Array) {
    const T = model.template;
    const own: Vec = [0, 0, 0];
    const template: Vec = [0, 0, 0];
    const skull: number[] = [];
    for (let v = 0; v < model.skinCount; v++) if (T[3 * v + 1]! > 1.56) skull.push(v);
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        own[k]! += skin[4 * v + k]! / skull.length;
        template[k]! += T[3 * v + k]! / skull.length;
      }
    }
    let both = 0;
    let alone = 0;
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        const t = T[3 * v + k]! - template[k]!;
        both += t * (skin[4 * v + k]! - own[k]!);
        alone += t * t;
      }
    }
    this.scale = both / alone;
    this.own = own;
    this.template = template;
  }

  toBody(t: Vec): Vec {
    return t.map((v, k) => this.own[k]! + this.scale * (v - this.template[k]!)) as Vec;
  }
}

interface Root {
  /** On the body, on the template, and the way the skin faces. */
  p: Vec;
  t: Vec;
  n: Vec;
}

/** Packed skin positions and area normals shared across scalp, beard and pubic planting. */
export interface SkinSurfaceData {
  readonly P: Float32Array;
  readonly N: Float32Array;
}

/** Computes packed 3-component skin coordinates and area-weighted vertex normals once per body. */
export function skinSurfaceData(model: BodyModel, skin: Float32Array): SkinSurfaceData {
  const { skinCount, skinQuads } = model;
  const P = new Float32Array(3 * skinCount);
  for (let v = 0; v < skinCount; v++) {
    const s4 = 4 * v;
    const p3 = 3 * v;
    P[p3] = skin[s4]!;
    P[p3 + 1] = skin[s4 + 1]!;
    P[p3 + 2] = skin[s4 + 2]!;
  }
  return { P, N: areaNormals(P, skinQuads, skinCount) };
}

export type SkinSurfaceSource = SkinSurfaceData | (() => SkinSurfaceData);

/** Plants roots over the skin, `chance` of a template point at a time. */
function* plant(
  model: BodyModel,
  skin: Float32Array,
  count: number,
  chance: (t: Vec) => number,
  next: () => number,
  minY = 1.45,
  maxY = Infinity,
  surface?: SkinSurfaceSource,
  planted?: (root: number, quad: number, weights: readonly number[]) => void,
): Work<Root[]> {
  const { template: T, skinQuads: Q } = model;
  const hidden = inRegion(model, "ears", "mouth_sock", "eye_sockets");
  const resolved = typeof surface === "function" ? surface() : surface;
  const { P, N } = resolved ?? skinSurfaceData(model, skin);
  const patches: number[] = [];
  const sums: number[] = [];
  let total = 0;
  const probe: Vec = [0, 0, 0];
  for (let q = 0; q < Q.length; q += 4) {
    const v0 = Q[q]!;
    const v1 = Q[q + 1]!;
    const v2 = Q[q + 2]!;
    const v3 = Q[q + 3]!;
    if (hidden(v0) || hidden(v1) || hidden(v2) || hidden(v3)) continue;
    let some = false;
    for (let c = 0; c < 4; c++) {
      const v = Q[q + c]!;
      const ty = T[3 * v + 1]!;
      if (ty <= minY || ty >= maxY) continue;
      probe[0] = T[3 * v]!;
      probe[1] = ty;
      probe[2] = T[3 * v + 2]!;
      if (chance(probe) > 0) {
        some = true;
        break;
      }
    }
    if (!some) continue;
    const a = 3 * v0;
    const b = 3 * v1;
    const c = 3 * v2;
    const d = 3 * v3;
    const ux = P[c]! - P[a]!;
    const uy = P[c + 1]! - P[a + 1]!;
    const uz = P[c + 2]! - P[a + 2]!;
    const wx = P[d]! - P[b]!;
    const wy = P[d + 1]! - P[b + 1]!;
    const wz = P[d + 2]! - P[b + 2]!;
    const cx = uy * wz - uz * wy;
    const cy = uz * wx - ux * wz;
    const cz = ux * wy - uy * wx;
    total += long(cx, cy, cz) * 0.5;
    patches.push(q);
    sums.push(total);
  }
  yield;
  const roots: Root[] = [];
  if (patches.length === 0 || total <= 0) return roots;
  const lastPatch = sums.length - 1;
  for (let tries = 0; roots.length < count && tries < 6 * count; tries++) {
    if (tries % 4000 === 0) yield;
    const want = next() * total;
    let low = 0;
    let high = lastPatch;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sums[middle]! < want) low = middle + 1;
      else high = middle;
    }
    const q = patches[low]!;
    const u = next();
    const w = next();
    const s0 = (1 - u) * (1 - w);
    const s1 = u * (1 - w);
    const s2 = u * w;
    const s3 = (1 - u) * w;
    const a = 3 * Q[q]!;
    const b = 3 * Q[q + 1]!;
    const c = 3 * Q[q + 2]!;
    const d = 3 * Q[q + 3]!;
    const tx = s0 * T[a]! + s1 * T[b]! + s2 * T[c]! + s3 * T[d]!;
    const ty = s0 * T[a + 1]! + s1 * T[b + 1]! + s2 * T[c + 1]! + s3 * T[d + 1]!;
    const tz = s0 * T[a + 2]! + s1 * T[b + 2]! + s2 * T[c + 2]! + s3 * T[d + 2]!;
    probe[0] = tx;
    probe[1] = ty;
    probe[2] = tz;
    if (next() > chance(probe)) continue;
    const px = s0 * P[a]! + s1 * P[b]! + s2 * P[c]! + s3 * P[d]!;
    const py = s0 * P[a + 1]! + s1 * P[b + 1]! + s2 * P[c + 1]! + s3 * P[d + 1]!;
    const pz = s0 * P[a + 2]! + s1 * P[b + 2]! + s2 * P[c + 2]! + s3 * P[d + 2]!;
    const nx = s0 * N[a]! + s1 * N[b]! + s2 * N[c]! + s3 * N[d]!;
    const ny = s0 * N[a + 1]! + s1 * N[b + 1]! + s2 * N[c + 1]! + s3 * N[d + 1]!;
    const nz = s0 * N[a + 2]! + s1 * N[b + 2]! + s2 * N[c + 2]! + s3 * N[d + 2]!;
    const nl = long(nx, ny, nz) || 1;
    planted?.(roots.length, q, [s0, s1, s2, s3]);
    roots.push({
      p: [px, py, pz],
      t: [tx, ty, tz],
      n: [nx / nl, ny / nl, nz / nl],
    });
  }
  return roots;
}

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function unit(a: Vec): Vec {
  const l = long(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
const along = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

const add = (a: Vec, b: Vec, scale = 1): Vec => [
  a[0] + scale * b[0],
  a[1] + scale * b[1],
  a[2] + scale * b[2],
];

/** A small, flat neighbourhood of guides. A fringe, the two sides of a part and
 * the two sides of the shoulder each get their own interpolation domain. */
class Neighbours {
  private readonly cells = new Map<number, number[]>();
  private readonly members = new Map<number, number[]>();
  private readonly guides: readonly Root[];

  constructor(guides: readonly Root[], group: (r: Root) => number) {
    this.guides = guides;
    for (const [i, root] of guides.entries()) {
      const section = group(root);
      const members = this.members.get(section);
      if (members) members.push(i);
      else this.members.set(section, [i]);
      const key = this.key(root.t, section);
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(i);
      else this.cells.set(key, [i]);
    }
  }

  private key([x, y, z]: Vec, section: number): number {
    return (
      Math.floor(x * 65) + Math.floor(y * 65) * 32 + Math.floor(z * 65) * 1024 + section * 32768
    );
  }

  nearest(root: Root, group: number) {
    const key = this.key(root.t, group);
    let a = 0,
      b = 0,
      c = 0;
    let da = Infinity,
      db = Infinity,
      dc = Infinity;
    for (let z = -1024; z <= 1024; z += 1024) {
      for (let y = -32; y <= 32; y += 32) {
        for (let x = -1; x <= 1; x++) {
          const bucket = this.cells.get(key + z + y + x);
          if (!bucket) continue;
          for (const i of bucket) {
            const p = this.guides[i]!.t;
            const d = (p[0] - root.t[0]) ** 2 + (p[1] - root.t[1]) ** 2 + (p[2] - root.t[2]) ** 2;
            if (d >= dc) continue;
            c = i;
            dc = d;
            if (dc < db) {
              c = b;
              dc = db;
              b = i;
              db = d;
              if (db < da) {
                b = a;
                db = da;
                a = i;
                da = d;
              }
            }
          }
        }
      }
    }
    if (da === Infinity) {
      // Sparse locs or the narrow end of a fringe can be more than one cell away.
      for (const id of this.members.get(group) ?? []) {
        const d = sub(this.guides[id]!.t, root.t);
        if (dot(d, d) < da) {
          da = dot(d, d);
          a = id;
        }
      }
    }
    const wa = 1 / (da + 4e-6);
    const wb = 1 / (db + 4e-6);
    const wc = 1 / (dc + 4e-6);
    const sum = wa + wb + wc || 1;
    return { a, b, c, wb: wb / sum, wc: wc / sum };
  }
}

/** Arc-length sampling keeps the density of Blender's control points out of the cut. */
class Path {
  readonly points: Vec[] = [];
  readonly distances: number[] = [];
  readonly root: Vec;
  readonly length: number;

  constructor(coords: readonly number[]) {
    let length = 0;
    for (let i = 0; i < coords.length; i += 3) {
      const p: Vec = [coords[i]! * 0.001, coords[i + 1]! * 0.001, coords[i + 2]! * 0.001];
      const last = this.points.at(-1);
      if (last) length += long(...sub(p, last));
      this.points.push(p);
      this.distances.push(length);
    }
    this.root = this.points[0]!;
    this.length = length;
  }

  at(s: number): Vec {
    const { points, distances } = this;
    const end = points.length - 1;
    if (s >= this.length) return add(points[end]!, [0, -1, 0], s - this.length);
    let i = 0;
    while (distances[i + 1]! < s) i++;
    const t = (s - distances[i]!) / Math.max(1e-6, distances[i + 1]! - distances[i]!);
    return spline(points, i, t);
  }
}

/** Catmull-Rom with repeated ends. */
function spline(points: readonly Vec[], i: number, t: number): Vec {
  const b = points[i]!;
  const c = points[i + 1]!;
  const a = points[i - 1] ?? b;
  const d = points[i + 2] ?? c;
  const u = 1 - t;
  const p = along(b, c, t * t * (3 - 2 * t));
  for (let k = 0; k < 3; k++) p[k]! += 0.5 * u * t * (u * (c[k]! - a[k]!) - t * (d[k]! - b[k]!));
  return p;
}

const paths = (list: number[][]) => list.map((c) => new Path(c));
const fields = {
  drape: paths(combs.drape),
  bob: paths(combs.bob),
  curl: paths(combs.curl),
  pixie: paths(combs.pixie),
  layers: paths(combs.layers),
  temple: paths(combs.temple),
  crop: paths(combs.crop),
  sweep: paths(combs.sweep),
  lift: paths(combs.lift),
  back: paths(combs.back),
  curtain: paths(combs.curtain),
  fringe: paths(combs.fringe),
  soft: paths(combs.mhSoftCrop),
  brush: paths(combs.mhBrush),
  skater: paths(combs.mhSkater),
  lob: paths(combs.mhLob),
  flipped: paths(combs.mhFlipped),
};
const gather = paths(combs.gather);
const ponytails: Partial<Record<HairStyle, Path>> = {
  "Sleek ponytail": new Path(combs.mhSleekPony[0]!),
  "Undercut pony": new Path(combs.mhUndercutPony[0]!),
};
const fittedPony = ({ style, tie }: FigureHair) =>
  tie === "ponytail" && style ? ponytails[style] : undefined;
const plait = paths(combs.plait);
const cornrows = paths(combs.rows);

function fieldFor(hair: FigureHair) {
  const { style, length, parting, curl } = hair;
  if (length >= 0.14) {
    if (style === "Sleek lob") return fields.lob;
    if (style === "Flipped layers") return fields.flipped;
    if (style === "Bob" || style === "Layered bob") return fields.bob;
    if (style === "Long layers" || style === "Wolf cut" || style === "Beach waves")
      return fields.layers;
    return curl > 0.42 && !hair.locks ? fields.curl : fields.drape;
  }
  // Beyond these cuts' reach, sweep the extra length away from the face.
  if (style === "Soft crop" && length <= 0.045) return fields.soft;
  if (style === "Brush cut" && length <= 0.045) return fields.brush;
  if (style === "Skater cut" && length <= 0.085) return fields.skater;
  if (style === "Pixie") return fields.pixie;
  if (style === "Pompadour" || style === "Quiff") return fields.lift;
  if (style === "Textured crop" || style === "Messy crop") return fields.crop;
  return parting === "back" ? fields.back : fields.sweep;
}

const inFront = (x: number, z: number) => z > 0.067 - 0.029 * smooth(0.055, 0.074, Math.abs(x));

// A slightly curving part leaves an irregular row of follicles either side.
const partAt = (part: number, z: number) =>
  part + 0.0026 * Math.sin(52 * z) + 0.0007 * Math.sin(198 * z);

function section(hair: FigureHair, part: number, { t }: Root): number {
  const [x, y, z] = t;
  if (hair.style === "Cornrows") {
    const lane = Math.min(cornrows.length - 1, Math.floor(Math.abs(x) / 0.019));
    return 2 * lane + (x < 0 ? 1 : 0);
  }
  // A few hairs cross the part instead of leaving two perfectly combed edges.
  const divide =
    part === 1 ? 0 : partAt(part, z) + 0.0025 * Math.sin(1647 * y + 1007 * z + 892 * x);
  const side = x > divide ? 1 : 0;
  if (hair.fringe && z > 0.068 && Math.abs(x) < 0.057 && insideHair(...t) < 0.031) return 2 + side;
  const belowTie =
    hair.style === "Half-up" &&
    y < 1.632 + 0.023 * smooth(-0.055, 0.087, z) + 0.003 * Math.sin(330 * z + 137 * x);
  if (hair.tie !== "loose" && !belowTie) {
    const tail = hair.tie === "ponytail" || hair.tie === "twintails";
    if (hair.mess >= 0.8 && Math.abs(x) > 0.045 && z > 0.065 && insideHair(...t) < 0.012)
      return 4 + side;
    // Both fitted tails pull the temples tight up to the clipped sides.
    if (tail && !fittedPony(hair) && Math.abs(x) > 0.058 && z > 0.054 && insideHair(...t) < 0.007)
      return 4 + side;
    if (hair.sides < 0.02 && y < 1.65) return 6 + side;
    return 8 + (x > 0 ? 1 : 0);
  }
  return (inFront(x, z) ? 10 : 0) + side;
}

/** A continuous section of the template hairline, with a widow's peak and recession at the temples. */
function margin(t: Vec, recession: number): number {
  const [x, , z] = t;
  const temples = smooth(0, 0.048, Math.abs(x)) * smooth(0.087, 0.055, Math.abs(x));
  return (
    insideHair(...t) +
    0.0014 * Math.sin(243 * x + 155 * z) +
    smooth(0.05, 0.11, z) * (0.0025 * smooth(0.023, 0, Math.abs(x)) - recession * (0.38 + temples))
  );
}

function combAt(t: Vec, field: readonly Path[], forward: boolean, split: boolean) {
  const choices = field
    .filter(({ root: [x, , z] }) => !split || inFront(x, z) === forward)
    .map((path) => {
      const d = sub(t, path.root);
      const r = dot(d, d) + 0.00016;
      return { path, weight: 1 / (r * r) };
    })
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3);
  const sum = choices.reduce((s, c) => s + c.weight, 0);
  for (const c of choices) c.weight /= sum;
  return choices;
}

interface Guide {
  path: Vec[];
  pin: number;
  length: number;
  /** Braid crossing phase, if the guide is a member of a plait. */
  braid?: number;
}

const lastNode = GUIDE_POINTS - 1;
const crown = 1.708;

/** Unroll the scalp with an equal-area azimuthal projection. Each square
 * feeds a single loc or box braid with its anchor near the middle. */
function sections(roots: readonly Root[], size: number) {
  const centres: Root[] = [];
  const cells = new Map<number, number>();
  const best: number[] = [];
  const counts: number[] = [];
  const owner = new Uint16Array(roots.length);
  for (const [i, r] of roots.entries()) {
    const [x, y, z] = sub(r.t, [0, 1.609, 0.033]);
    const k = Math.sqrt(2 / (1 + y / long(x, y, z))) / size;
    const u = x * k,
      v = z * k;
    const key = Math.floor(u) + 64 * Math.floor(v);
    const id = cells.get(key) ?? centres.length;
    const d = (u - Math.floor(u) - 0.5) ** 2 + (v - Math.floor(v) - 0.5) ** 2;
    if (d < (best[id] ?? Infinity)) {
      cells.set(key, id);
      centres[id] = r;
      best[id] = d;
    }
    owner[i] = id;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  // Partial squares along the hairline feed a neighbouring braid. Letting
  // them form their own leaves a handful of long isolated wires at the face.
  const guides = centres.filter((_, i) => counts[i]! >= roots.length * 0.003);
  const near = new Neighbours(guides, () => 0);
  const remap = centres.map((r) => near.nearest(r, 0).a);
  return { guides, owner: owner.map((id) => remap[id]!) };
}

class Groomer {
  private readonly head: Head;
  private readonly skin: Collider;
  private readonly hair: FigureHair;
  private readonly next: () => number;
  private readonly wet: boolean;
  private readonly bands = new Map<number, GroomedHair["bands"][number]>();
  readonly scalp: Vec;

  constructor(head: Head, skin: Collider, hair: FigureHair, next: () => number) {
    this.head = head;
    this.skin = skin;
    this.hair = hair;
    this.next = next;
    this.wet = isWet(hair);
    const part =
      hair.parting === "back" || hair.curl > 0.85 || hair.length < 0.03
        ? 1
        : (hair.parting === "side" ? 0.03 : 0) + (next() - 0.5) * 0.009;
    this.scalp = [
      part,
      hair.style === "Receding hairline" ? 0.018 : 0,
      hair.style === "Thinning" ? 0.87 : 0,
    ];
  }

  density(t: Vec): number {
    const [x, y, z] = t;
    const [part, recession, thin] = this.scalp;
    const d = margin(t, recession);
    const hairline = 0.17 * smooth(-0.005, 0.001, d) + 0.83 * smooth(-0.001, 0.008, d);
    const split =
      smooth(0.0016, 0, Math.abs(x - partAt(part, z))) *
      smooth(-0.025, 0.025, z) *
      smooth(1.63, 1.67, y);
    const fade = this.hair.style === "Fade" ? mix(0.27, 1, smooth(1.59, 1.665, y)) : 1;
    return hairline * (1 - 0.95 * split) * (1 - thin * smooth(1.65, 1.7, y)) * fade;
  }

  private clear(p: Vec, gap: number): void {
    const d = this.skin.read(p[0], p[1], p[2], gap);
    if (d >= gap) return;
    const push = Math.min(0.03, gap - d);
    for (let k = 0; k < 3; k++) p[k]! += push * this.skin.away[k]!;
  }

  /** Blend neighbouring Blender combs in scalp space. Only the root is rigidly planted.
   * Face-framing pieces run forward over the shoulder, back sections over the scapula. */
  loose({ p, t, n }: Root, group: number): Guide {
    const { hair, head, next } = this;
    const { style, volume, mess, locks } = hair;
    const short = hair.length < 0.14;
    const bangs = group === 2 || group === 3;
    const tendril = group === 4 || group === 5;
    const curtain = style === "Curtain bangs" || style === "Wolf cut";
    const field = tendril
      ? fields.temple
      : bangs
        ? curtain
          ? fields.curtain
          : fields.fringe
        : fieldFor(hair);
    const [x, y, z] = t;
    const side = group % 2 === 0 ? -1 : 1;
    const split = field === fields.drape || field === fields.curl || field === fields.layers;
    const choices = combAt([Math.abs(x), y, z], field, group >= 10 || tendril, split);
    const towardsCrown = smooth(1.6, 1.694, y);
    const layered =
      style === "Shag" ||
      style === "Wolf cut" ||
      style === "Long layers" ||
      style === "Layered bob";
    const framing =
      field === fields.layers && group >= 10
        ? smooth(0.048, 0.12, z) * (style === "Beach waves" ? 0.1 : 0.35)
        : 0;
    const fade = style === "Fade" || style === "Undercut";
    // Keep the cut line and the short upper layers in the sculpt when scaling a named cut.
    const shaped = field === fields.bob || field === fields.flipped || field === fields.lob;
    const followGuide = bangs || shaped;
    const crop = field === fields.soft || field === fields.brush;
    const afro = style === "Afro";
    const v = fade ? smooth(style === "Fade" ? 1.627 : 1.652, 1.68, y) : towardsCrown;
    const cut = mix(hair.sides, hair.length, v);
    const guideLength = choices.reduce((s, c) => s + c.weight * c.path.length, 0);
    const length =
      (followGuide
        ? guideLength * (bangs ? 1 : hair.length / (field === fields.lob ? 0.42 : 0.25))
        : tendril
          ? (0.09 + 0.074 * next()) * (0.22 + 0.78 * mess ** 2)
          : group === 6 || group === 7
            ? hair.sides
            : Math.max(0.001, cut - (short || afro ? 0 : (crown - y) * 0.68))) *
      (layered ? 1 - (0.22 + mess * 0.15) * towardsCrown * next() : 1) *
      (1 - framing) *
      (1 - (0.025 + mess * 0.085) * next() ** 2);
    const curl = locks ? 0 : hair.curl;
    const shrink = short || followGuide ? 1 : 1 - (this.wet ? 0.32 : 0.48) * curl ** 1.7;
    const distance = length * shrink;
    const lift =
      (0.002 + 0.016 * volume) *
      (locks ? 0.22 : this.wet ? 0.36 : tendril ? 0.18 : short ? 0.66 : 1) *
      (0.26 + 0.74 * next());
    const phase = TAU * next();
    const path = [p];
    const step = distance / lastNode;
    const whorl = smooth(0.063, 0, Math.hypot(x - 0.014, z - 0.002)) * smooth(1.66, 1.7, y);
    // The part ends at the crown. Turn the inner combs down the back and
    // let them overlap the centre line rather than continuing a split to the tips.
    const nape = field === fields.skater ? smooth(1.69, 1.64, y) : short ? 0 : 1;
    const rear = group < 2 ? nape * smooth(0.063, 0.008, z) * smooth(0.057, 0.008, Math.abs(x)) : 0;
    for (let i = 1; i <= lastNode; i++) {
      const u = i / lastNode;
      const s = u * distance;
      const free = smooth(0, 0.056, s);
      let q: Vec = [0, 0, 0];
      for (const { path: c, weight } of choices) {
        // Stretch the short crops along their own curves. Letting gravity
        // extend them would fold upright brush tips back into the scalp.
        const scale = crop && c.length > 0 ? Math.max(head.scale, distance / c.length) : head.scale;
        const run = followGuide ? u * c.length * (length / guideLength) : s / scale;
        // The skater fringe already reaches the brow on the fitted head.
        const sample = c.at(field === fields.skater ? Math.min(run, u * c.length) : run);
        const delta = sub(sample, c.root);
        // Keep the part in its own place, then let its heavier side sweep over the crown.
        delta[0] =
          side * delta[0] + (side * c.root[0] - x) * (locks ? 0.47 : 0.8) * smooth(0, 0.12, s);
        q = add(q, delta, weight * scale);
      }
      if (rear > 0) {
        q[2] = mix(q[2], -Math.hypot(q[0], q[2]), rear * 0.82);
        q[0] = mix(q[0], 0.021 * Math.sin(phase + u) * free, rear);
      }
      const spin = 0.28 * whorl * smooth(0.09, 0, s);
      const twist = (0.0015 + mess * 0.006) * Math.sin(phase + s * 18) * free;
      const out = lift * free * smooth(0.19, 0.065, s);
      let at = add(p, [q[0] + spin * q[2] + twist, q[1], q[2] - spin * q[0] + 0.55 * twist]);
      if (group >= 10 && !short && !locks) {
        const rise = smooth(0, 0.025, s) * smooth(0.089, 0.025, s);
        // Coils overlap above the hairline, without a combed centre part.
        if (curl > 0.85)
          at[0] +=
            (0.008 * Math.sin(3 * phase) - 0.012 * side) * rise * smooth(0.041, 0, Math.abs(x));
        at[1] += 0.006 * Math.cos(phase) * rise;
        at[2] += 0.005 * Math.sin(phase) * rise;
      }
      if (locks) {
        const fan = 0.014 * smooth(0, 0.14, s);
        at[0] += fan * Math.sin(phase + 2 * u);
        at[1] -= 0.015 * free * smooth(0.18, 0.066, s);
        at[2] += fan * Math.cos(phase + 2 * u);
      }
      // The brush is already radial. Bending just its short sides downward
      // opens a part around the head where they meet the upright crown.
      if (afro || (length < 0.02 && field !== fields.brush)) {
        const away = unit(
          add(n, [0.14 * Math.sin(phase), afro ? 0.21 : -0.5, 0.14 * Math.cos(phase)]),
        );
        const tufts = afro ? 1.02 + 0.14 * towardsCrown : 0.74;
        const radial = add(p, away, s * tufts);
        path.push(along(at, radial, afro ? 0.94 : 0.76));
        continue;
      }
      const stand = out + Math.min(0.003, 0.18 * length) * smooth(0, 0.018, s);
      for (let k = 0; k < 3; k++) at[k]! += n[k]! * stand;
      // Beyond the handles, gravity draws the tips down. Keep long locks flowing
      // along the surface instead of following the normals back up the shoulder.
      const prev = path[i - 1]!;
      const gap = (0.001 + lift * (short ? 0.35 : 0.75)) * smooth(0, 0.052, s);
      for (let pass = 0; pass < 4; pass++) {
        const delta = sub(at, prev);
        const reach = long(...delta);
        if (reach > step * 1.14) at = add(prev, delta, (step * 1.14) / reach);
        this.clear(at, gap);
        if (long(...sub(at, prev)) <= step * 1.16) break;
      }
      if (s > 0.16 && !followGuide) at[1] = Math.min(at[1], prev[1] - 0.18 * step);
      path.push(at);
    }
    return { path, pin: 0, length };
  }

  /** Gather along a scalp arc. A French or Dutch braid picks up sections down its
   * length. All three crossing bundles follow one centreline from the nape. */
  tied({ p, t }: Root, group: number): Guide {
    const { hair, head, next } = this;
    const { style, tie } = hair;
    const twins = tie === "twintails" || tie === "braids";
    const rows = style === "Cornrows";
    const side = (twins || rows) && t[0] < 0 ? -1 : 1;
    const braid = tie === "braid" || tie === "braids" || rows;
    const woven = style === "Dutch braid" || style === "French braid";
    const high = style === "High ponytail" || style === "Messy bun";
    const low = style === "Low ponytail" || style === "Chignon";
    const lane = Math.floor(group / 2);
    const track = rows
      ? cornrows[lane]!
      : braid
        ? plait[twins ? 1 : 0]!
        : (fittedPony(hair) ??
          gather[twins ? 3 : high ? 0 : low ? 1 : style === "Top knot" ? 4 : 2]!);
    const nape = rows ? track.distances[8]! : 0.291;
    const alongScalp = (i: number) => (rows ? (nape * (i - 0.42)) / 7.58 : (nape * i) / 8);
    const sample = (s: number) => {
      const q = track.at(s);
      q[0] *= side;
      return head.toBody(q);
    };
    const pin = tie === "bun" ? lastNode : 8;
    const arc = Math.atan2(t[2] - 0.033, t[1] - 1.609);
    const join = rows
      ? Math.round(
          clamp(1.34 + (7.58 * (1.015 - Math.min(arc, lane === 3 ? 0.63 : 1))) / 3.18, 1, 8),
        )
      : woven
        ? Math.round(8 * clamp(0.52 - arc / 2.95, 0.25, 1))
        : 8;
    const at = sample(braid ? alongScalp(join) : 0);
    if ((tie === "ponytail" || tie === "twintails") && !this.bands.has(side)) {
      const mid = sample(0.008);
      this.clear(mid, 0.008);
      this.bands.set(side, {
        at: mid,
        axis: unit(sub(sample(0.026), at)),
        radius: twins ? 0.008 : 0.011,
      });
    }
    const centre = head.toBody([0, 1.609, 0.033]);
    const d0 = sub(p, centre),
      d1 = sub(at, centre);
    const r0 = long(...d0),
      r1 = long(...d1);
    const axis = unit(d1);
    const start = unit(d0);
    // At a low tie the forehead and nape can be antipodes. Bias the
    // bisector over the crown so the arc cannot take a shortcut down the face.
    let middle = add(start, axis);
    if (axis[1] < 0 && start[2] > 0) {
      const chord = unit(sub(start, axis));
      const up = add([0, 1, 0], chord, -chord[1]);
      middle = add(middle, up, 0.48 * smooth(0, 0.8, start[2]));
    }
    middle = unit(middle);
    const phase = next() * TAU;
    const spread = Math.sqrt(next());
    const height = rows ? 0.002 + 0.003 * spread : 0.004 + 0.011 * spread * hair.volume;
    const path = [p];
    for (let i = 1; i < join; i++) {
      const u = i / join;
      const direction = along(along(start, middle, u), along(middle, axis, u), u);
      const q = add(centre, unit(direction), mix(r0, r1, u));
      this.clear(q, height * smooth(0, 0.19, u));
      path.push(q);
    }
    const slack = rows
      ? 1 - 0.026 * lane + 0.021 * Math.sin(group * 2.4)
      : braid
        ? 1
        : 1 - 0.15 * spread - 0.23 * next() ** 3;
    const length = Math.max(0.09, hair.length - (braid ? 0.19 : 0.13)) * slack;
    for (let i = join; i <= lastNode; i++) {
      const u = Math.max(0, (i - 8) / (lastNode - 8));
      const s = u * length;
      const q = sample(braid ? alongScalp(Math.min(8, i)) + s : s);
      if (tie === "bun") {
        const loosen = style === "Messy bun" ? smooth(0.66, 1, u) * spread ** 4 : 0;
        const a = phase + u * TAU * (1.15 + 0.29 * hair.mess + loosen * 0.06);
        const twist = 2 * phase + u * TAU;
        const radius =
          (0.03 + 0.018 * spread * Math.cos(twist) + 0.025 * loosen) * smooth(0, 0.16, u);
        const top = style === "Top knot";
        const depth = (0.023 + 0.017 * spread * Math.sin(twist)) * smooth(0, 0.16, u);
        q[0] = at[0] + radius * Math.cos(a);
        q[1] = at[1] + (top ? depth : radius * Math.sin(a)) - 0.052 * loosen;
        q[2] = at[2] + (top ? radius * Math.sin(a) : -depth) - 0.02 * loosen;
      } else if (braid) {
        this.clear(q, rows ? 0.007 : 0.013);
        if (style === "Dutch braid" && i <= 8) {
          const out = unit(sub(q, centre));
          for (let k = 0; k < 3; k++) q[k]! += out[k]! * 0.009;
        }
      } else {
        // Fan out across the tail's bend, including the horizontal arch at the band.
        const axis = unit(sub(sample(s + 0.008), q));
        const angle = phase + u + hair.mess * 0.72 * Math.sin(phase + 8 * u);
        const fan = smooth(0, 0.085, s) * (hair.locks ? 1.67 : 1);
        const radius = (twins ? 0.017 : 0.024) * spread * (0.29 + fan) * (1 - 0.32 * u);
        q[0] += radius * Math.cos(angle);
        q[1] -= axis[2] * radius * Math.sin(angle);
        q[2] += axis[1] * radius * Math.sin(angle);
        this.clear(q, 0.004);
      }
      path.push(q);
    }
    const result: Guide = { path, pin, length };
    if (braid) result.braid = join;
    return result;
  }

  /** Render the curl around a minimally turning frame. The dynamics solver sees
   * only the smoother centreline, so small helices do not jack up its stiffness. */
  trace(guide: Guide, style: Cut, locks: Float32Array, start: number) {
    const { next, hair } = this;
    const { path, length, braid } = guide;
    const { period, points, radius } = style;
    const rows = hair.style === "Cornrows";
    const tied = guide.pin > 0;
    const phase = next() * TAU;
    const direction = next() < 0.5 ? -1 : 1;
    const pitch = (TAU * (0.9 + 0.17 * next())) / period;
    const bundle = (Math.floor(next() * 3) * TAU) / 3;
    const radial = Math.sqrt(next());
    const size =
      radius * (0.77 + 0.38 * next()) * (this.wet ? 0.72 : 1) * smooth(0.012, 0.055, length);
    const width =
      (rows ? 0.0016 : hair.locks ? 0.0052 : 0.0025 + 0.0024 * hair.mess) *
      (this.wet && !hair.locks ? 0.55 : 1);
    let frame: Vec = [1, 0, 0];
    for (let i = 0; i < points; i++) {
      const t = i / (points - 1);
      const f = t * lastNode;
      const a = Math.min(lastNode - 1, Math.floor(f));
      const q = spline(path, a, f - a);
      const tangent = unit(sub(path[a + 1]!, path[a]!));
      if (braid !== undefined && f >= braid) frame = [1, 0, 0];
      const normal = add(frame, tangent, -dot(frame, tangent));
      frame = long(...normal) > 0.05 ? unit(normal) : unit(cross(tangent, [0, 0, 1]));
      const across = cross(tangent, frame);
      const s = length * (tied ? Math.max(0, (f - 8) / (lastNode - 8)) : t);
      const open = smooth(0, 0.045, tied ? t * 0.32 : s);
      const turn = phase + direction * pitch * s + 0.14 * Math.sin(phase + s * 41);
      let spread = width * open;
      let u = 0;
      let v = 0;
      if (braid !== undefined && f >= braid) {
        const travel = f < 8 ? (f - 8) * 0.036 : s;
        const weave = (TAU * travel) / period + bundle;
        const taper = rows ? 1 - 0.82 * smooth(length - 0.061, length, travel) : 1;
        const r =
          (rows ? 0.0038 : hair.tie === "braids" ? 0.009 : 0.013) *
          taper *
          (1 - 0.36 * t) *
          smooth(braid - 0.6, braid + 0.36, f);
        const loop = r * smooth(length - 0.005, length - (rows ? 0.019 : 0.046), travel);
        const depth = r * 0.58 * radial;
        u = loop * Math.sin(weave) + depth * Math.sin(phase);
        v =
          (hair.style === "Dutch braid" ? -1 : 1) * 0.58 * loop * Math.sin(2 * weave) +
          depth * Math.cos(phase);
        spread = rows
          ? 0.0014 * taper
          : 0.0016 * (1 + 1.2 * smooth(length - 0.025, length, travel));
      } else if (hair.style === "Box braids") {
        spread *= 0.57 * (1 - 0.38 * smooth(0.82, 1, t));
      } else if (hair.locks) {
        spread *= (0.88 + 0.38 * radial) * (1 - 0.22 * smooth(0.91, 1, t));
        u = 0.0013 * open * Math.sin(turn);
        v = 0.0013 * open * Math.cos(turn);
      } else if (braid === undefined && hair.tie !== "bun") {
        const grown = smooth(0, Math.min(length * 0.6, period * 0.75, 0.075), s);
        u = grown * size * Math.sin(turn);
        v = grown * size * (hair.curl > 0.42 ? 1 : 0.42) * Math.cos(turn);
      }
      const lock = add(add(q, frame, u), across, v);
      if (i > 0 && length > 0.02) this.clear(lock, 0.0012 * open);
      locks.set([...lock, spread], start + 4 * i);
    }
  }

  *plan(roots: readonly Root[], style: Cut): Work<GroomedHair> {
    const { hair, next, scalp } = this;
    const { points } = style;
    const count = roots.length;
    const group = (r: Root) => section(hair, scalp[0], r);
    const tied = (section: number) => section === 8 || section === 9 || hair.style === "Cornrows";
    const bundles =
      hair.locks && hair.style !== "Cornrows"
        ? sections(roots, hair.tie === "loose" ? 0.024 : 0.021)
        : null;
    const guides =
      bundles?.guides ??
      roots.slice(0, hair.length < 0.03 ? 640 : hair.tie === "loose" ? 1440 : 960);
    if (!bundles) {
      const covered = new Set(guides.map(group));
      for (const r of roots) {
        const area = group(r);
        if (!covered.has(area)) {
          guides.push(r);
          covered.add(area);
        }
      }
    }
    const near = bundles ? null : new Neighbours(guides, group);
    const spines = new Float32Array(guides.length * GUIDE_POINTS * 4);
    const locks = new Float32Array(guides.length * points * 4);
    const tones = new Float32Array(guides.length);
    const lengths = new Float32Array(guides.length);
    for (let i = 0; i < guides.length; i++) {
      if (i % 32 === 0) yield;
      const root = guides[i]!;
      const section = group(root);
      const guide = tied(section) ? this.tied(root, section) : this.loose(root, section);
      const strength = smooth(0.018, 0.2, guide.length);
      for (let j = 0; j < GUIDE_POINTS; j++) {
        const mobility = strength * smooth(guide.pin, guide.pin + 4, j);
        spines.set([...guide.path[j]!, mobility], 4 * (i * GUIDE_POINTS + j));
      }
      this.trace(guide, style, locks, i * points * 4);
      lengths[i] = guide.length;
      tones[i] = next();
    }
    const own = new Float32Array(4 * count);
    const bindings = new Float32Array(12 * count);
    const blend = this.wet ? 0.08 : 0.81 - 0.67 * hair.curl;
    const width = 0.000081 * (82_000 / style.count) ** 0.78 * (1 - scalp[2] * 0.49);
    // Short temple hairs on a long cut keep their own roots, even at their tips.
    const gatherLength = clamp(0.3 * hair.length, 0.038, 0.12);
    for (let i = 0; i < count; i++) {
      if (i % 2048 === 0) yield;
      const r = roots[i]!;
      const section = group(r);
      const { a, b, c, wb, wc } = near?.nearest(r, section) ?? {
        a: bundles!.owner[i]!,
        b: 0,
        c: 0,
        wb: 0,
        wc: 0,
      };
      const weight = tied(section) ? 0 : blend;
      const bWeight = wb * weight;
      const cWeight = wc * weight;
      const origin = add(
        add(add([0, 0, 0], guides[a]!.p, 1 - bWeight - cWeight), guides[b]!.p, bWeight),
        guides[c]!.p,
        cWeight,
      );
      const depth = next();
      const tone = next();
      const edge = margin(r.t, scalp[1]);
      const fine = next() < 0.9 * smooth(0.008, 0, edge);
      const flyaway = !fine && next() < 0.012 + 0.027 * hair.mess;
      const cut = fine
        ? clamp((0.009 + 0.034 * next()) / lengths[a]!, 0.02, 1)
        : 1 -
          (hair.locks || hair.tie === "braid" || hair.tie === "braids" ? 0.045 : 0.092) *
            next() ** 2;
      const angle = TAU * next();
      const reach = Math.sqrt(depth) * (flyaway ? (hair.locks ? 1.16 : 1.8) : 1);
      const grown = smooth(0, gatherLength, lengths[a]!);
      const wild =
        grown *
        (this.wet ? 0.32 : 1) *
        (flyaway ? 0.0025 + 0.005 * next() : 0.00026 + hair.mess * 0.0012) *
        ((hair.locks && flyaway) || hair.style === "Cornrows" ? 0.24 : 1);
      bindings.set(
        [
          a,
          b,
          c,
          cut,
          ...sub(r.p, origin),
          wild,
          bWeight,
          cWeight,
          reach * Math.cos(angle),
          reach * Math.sin(angle),
        ],
        12 * i,
      );
      own.set(
        [
          tone,
          grown * (0.5 + 0.5 * depth),
          tones[a]!,
          width * (fine ? 0.28 : mix(0.46, 1, smooth(0, 0.011, edge)) * (0.71 + 0.55 * next())),
        ],
        4 * i,
      );
    }
    const release = hair.locks
      ? hair.tie === "loose"
        ? 0.059
        : 0.115
      : Math.max(0.13, 0.07 / hair.length);
    const locs = bundles !== null && hair.style !== "Box braids";
    return {
      count,
      points,
      spines,
      locks,
      bindings,
      own,
      scalp,
      bands: [...this.bands.values()],
      release,
      frizz: locs ? 0.79 * points : 14,
      twist: locs ? 0.51 * points : 0,
      plait: hair.style === "Box braids" ? (TAU * hair.length) / style.period : 0,
    };
  }
}

export const isWet = (hair: FigureHair) =>
  hair.condition === "Wet" || hair.condition === "Wind and rain";
export const isGathered = (hair: FigureHair) => hair.tie !== "loose" && hair.style !== "Half-up";

interface Cut {
  points: number;
  count: number;
  period: number;
  radius: number;
}

/** At least nine samples around a tight curl. Bound total ribbon vertices, rather
 * than folding multi-turn curls into the same few segments as straight hair. */
function cutOf(hair: FigureHair): Cut {
  const { curl, length, locks, tie, style } = hair;
  const braid =
    tie === "braids" || tie === "braid" || style === "Cornrows" || style === "Box braids";
  const period = braid
    ? style === "Cornrows"
      ? 0.033
      : style === "Box braids"
        ? 0.049
        : 0.074
    : locks
      ? 0.062
      : curl > 0.85
        ? 0.037
        : curl > 0.5
          ? mix(0.095, 0.044, smooth(0.5, 0.85, curl))
          : curl > 0.2
            ? 0.117
            : 0.16;
  const radius = locks
    ? 0.0015
    : length < 0.02
      ? 0
      : curl > 0.85
        ? 0.0046
        : curl > 0.5
          ? period * 0.12
          : curl > 0.2
            ? 0.023 * curl
            : 0.00075 + 0.004 * curl;
  const samples = Math.ceil((length / period) * (braid ? 16 : 10.5));
  const points =
    length < 0.02
      ? 5
      : tie === "bun"
        ? 53
        : Math.max(18, Math.ceil(length * 74) + 16, samples + (tie === "loose" ? 1 : 12));
  // Tied fibres overlap along the same narrow path, especially at a band.
  const wanted = isGathered(hair)
    ? 39_000
    : length < 0.02
      ? 85_000
      : length < 0.14
        ? 70_000
        : locks
          ? 48_000
          : 58_000;
  const count = Math.floor(
    Math.min(wanted, 4_200_000 / points) * (style === "Thinning" ? 0.58 : 1),
  );
  return { points, count, period, radius };
}

/** Fit one scalp to the same standing body used by the skin and the motion rig. */
export function* prepareHair(
  model: BodyModel,
  skin: Float32Array,
  hair: FigureHair,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<GroomedHair | null> {
  if (hair.length <= 0) return null;
  const next = random(seed ^ 0x9e3779b9);
  const head = new Head(model, skin);
  const top = head.toBody([0, crown, 0])[1];
  const collider = yield* Collider.create(model, skin, Math.max(0.5, top - hair.length - 0.12));
  const groomer = new Groomer(head, collider, hair, next);
  const cut = cutOf(hair);
  const roots = yield* plant(
    model,
    skin,
    cut.count,
    (t) => groomer.density(t),
    next,
    1.45,
    Infinity,
    surface,
  );
  return roots.length === 0 ? null : yield* groomer.plan(roots, cut);
}

function empty(count: number, points: number, thicker: number): Strands {
  const own = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) own[4 * i + 3] = 0.000088 * thicker;
  return { count, points, at: new Float32Array(4 * count * points), own };
}

/** How much beard grows at a point of the template, by its cut. */
const BEARD_AREAS: Partial<
  Record<FigureBeard, { length: number; area: (x: number, y: number) => number }>
> = {
  moustache: { length: 0.013, area: (x, y) => (y > 1.543 && y < 1.555 && x < 0.03 ? 1 : 0) },
  goatee: {
    length: 0.02,
    area: (x, y) =>
      x < 0.028 && (y < 1.519 || y > 1.543) && y > 1.482 && y < 1.555
        ? 1
        : x < 0.034 && x > 0.027 && y > 1.5 && y < 1.545
          ? 0.8
          : 0,
  },
  short: { length: 0.0062, area: () => 1 },
  full: { length: 0.032, area: () => 1 },
};

/** Grows a man's beard; null for a shave or stubble, which the skin itself shows. */
export function* growBeard(
  model: BodyModel,
  skin: Float32Array,
  beard: FigureBeard,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  const cut = BEARD_AREAS[beard];
  if (cut === undefined) return null;
  const next = random(seed ^ 0x51f15e);
  const count = beard === "full" ? 24_000 : beard === "short" ? 18_000 : 7000;
  const motion = new Float32Array(12 * count);
  const lips = (x: number, y: number) => x < 0.027 && y > 1.5235 && y < 1.5435;
  const beardDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.02 || lips(x, y) || (x < 0.019 && y > 1.5545)) return 0;
    // Anatomically sculpted cheek line: dips gracefully from sideburn/zygoma down toward mouth corner
    // then rises cleanly over a continuous upper-lip mustache, with tight feathered cheek & neck fade.
    const mouthCornerDip = 0.022 * Math.exp(-(((x - 0.045) / 0.024) ** 2));
    const mustachePeak = 0.009 * Math.exp(-((x / 0.022) ** 2));
    const cheekLine =
      1.552 +
      mustachePeak -
      mouthCornerDip +
      0.24 * Math.max(0, x - 0.045) +
      0.48 * Math.max(0, 0.05 - z);
    // Natural chin-to-neck contour fading softly under the mandibular edge.
    const jaw = 1.474 + 0.52 * Math.max(0, 0.1 - z) - 0.008 * Math.exp(-((x / 0.032) ** 2));
    const underLipGap =
      1 -
      0.72 *
        smooth(0.024, 0.009, x) *
        smooth(1.524, 1.515, y) *
        smooth(1.503, 1.512, y) *
        (1 - Math.exp(-((x / 0.007) ** 2)));
    return (
      cut.area(x, y) *
      underLipGap *
      smooth(cheekLine + 0.008, cheekLine - 0.014, y) *
      smooth(jaw - 0.006, jaw + 0.024, y)
    );
  };
  const roots = yield* plant(
    model,
    skin,
    count,
    beardDensityAt,
    next,
    1.44,
    1.58,
    surface,
    (root, quad, weights) => {
      for (let k = 0; k < 3; k++) {
        const action = model.facial.actions[k]!;
        for (let j = 0; j < 4; j++) {
          const v = model.skinQuads[quad + j]!;
          for (let axis = 0; axis < 3; axis++)
            motion[12 * root + 4 * k + axis]! += weights[j]! * action[3 * v + axis]!;
        }
      }
    },
  );
  const points = 8;
  const invPts = 1 / (points - 1);
  const swirlFreq = 6 + 20 * cut.length * 10;
  const out = empty(roots.length, points, 0.96);
  out.facialMotion = motion.subarray(0, 12 * roots.length);
  const outAt = out.at;
  const outOwn = out.own;
  for (let i = 0; i < roots.length; i++) {
    if (i % 500 === 0) yield;
    const { p, n, t } = roots[i]!;
    // Taper hair length smoothly along the feathered cheek & neck margins so beard blends organically into skin.
    const borderWeight = beardDensityAt(t);
    const edgeTaper = 0.22 + 0.78 * clamp(borderWeight, 0, 1);
    const length = cut.length * edgeTaper * (0.65 + 0.45 * next()) * (t[1] > 1.54 ? 0.58 : 1);
    const own = next();
    const step = length * invPts;
    // Neighbouring follicles have a common grain with some individual
    // scatter. Sweep the moustache away from the philtrum and over the lip.
    const upperLip = smooth(1.532, 1.546, t[1]) * smooth(0.037, 0.022, Math.abs(t[0]));
    const grain =
      Math.sin(t[0] * 332 + t[1] * 136) * 0.16 + Math.sin(t[0] * 108 - t[1] * 231) * 0.13;
    const sideBias =
      Math.tanh(t[0] * 200) * (0.47 * upperLip - 0.1) + grain + Math.sin(own * 73) * 0.19;
    const baseAt = 4 * i * points;
    let ax = p[0];
    let ay = p[1];
    let az = p[2];
    const nx = n[0] * 0.42;
    const ny = n[1] * 0.55 - 0.8;
    const nz = n[2] * (0.32 + 0.24 * own + 0.12 * upperLip);
    for (let s = 0; s < points; s++) {
      const f = s * invPts;
      const o = baseAt + 4 * s;
      outAt[o] = ax;
      outAt[o + 1] = ay;
      outAt[o + 2] = az;
      outAt[o + 3] = f;
      const swirl = 0.35 * Math.sin(own * 40 + f * swirlFreq * (0.7 + 0.6 * own));
      const dx = nx + swirl * 0.68 + sideBias;
      const dy = ny - 0.4 * f;
      const dz = nz + 0.3 * Math.cos(own * 60 + 5 * f) * 0.4;
      const invL = step / (long(dx, dy, dz) || 1);
      ax += dx * invL;
      ay += dy * invL;
      az += dz * invL;
    }
    const o4 = 4 * i;
    outOwn[o4] = own;
    outOwn[o4 + 1] = 0.55 + 0.45 * own;
    outOwn[o4 + 2] = next();
    outOwn[o4 + 3]! *= 0.72 + 0.48 * outOwn[o4 + 2]!;
  }
  return out;
}

/** Outer female vulva relief parameters matched 1:1 with `surface.ts`. */
export interface VulvaOuterRelief {
  majoraFullness: number;
  majoraSpread: number;
  monsFullness: number;
  cleftLength: number;
}

/** Grows naturally curled strand-based pubic hair; null when shaved. */
export function* growPubic(
  model: BodyModel,
  skin: Float32Array,
  pubic: FigurePubic,
  anatomy: "male" | "female",
  vulvaOuter: VulvaOuterRelief,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  if (pubic === "none") return null;
  const trimmed = pubic === "trimmed";
  const next = random(seed ^ 0x7a31c9);
  const isMale = anatomy === "male";
  const count = trimmed ? 950 : 1450;
  const spread01 = clamp((vulvaOuter.majoraSpread - 0.55) / 0.9, 0, 1);
  const cleftClearInner = 0.0132 + 0.0055 * spread01;
  const cleftClearOuter = cleftClearInner + 0.01;
  const pubicDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.04 || y < 0.76 || y > 0.92) return 0;
    // Gently domed organic upper hairline with wide feathered perimeter fade so hair blends into skin.
    const arch = 0.011 * Math.cos(clamp(x / 0.056, 0, 1) * Math.PI * 0.5) - 0.006 * (x / 0.06) ** 2;
    const top = (isMale ? (trimmed ? 0.854 : 0.868) : trimmed ? 0.842 : 0.852) + arch;
    const bot = isMale ? 0.785 : 0.768;
    const tY = smooth(bot, top - 0.008, y);
    const roundTop = 1 - 0.24 * smooth(top - 0.024, top + 0.008, y);
    const halfW = mix(trimmed ? 0.019 : 0.024, trimmed ? 0.044 : 0.058, tY) * roundTop;
    const tri =
      smooth(halfW + 0.026, halfW - 0.024, x) *
      smooth(bot - 0.008, bot + 0.02, y) *
      smooth(top + 0.028, top - 0.028, y) *
      smooth(0.045, 0.095, z);
    // Subtle sparse lower-belly midline trail on natural male builds.
    const trail =
      isMale && !trimmed
        ? 0.2 *
          smooth(0.016, 0.002, x) *
          smooth(0.94, 0.855, y) *
          smooth(0.84, 0.875, y) *
          smooth(0.11, 0.135, z)
        : 0;
    const dy0 = y - 0.802;
    const clear = isMale
      ? smooth(0.021, 0.032, Math.sqrt(x * x + dy0 * dy0))
      : 1 - (1 - smooth(cleftClearInner, cleftClearOuter, x)) * smooth(0.812, 0.798, y);
    return clamp((tri ** 1.25 + trail) * clear, 0, 1);
  };
  const roots = yield* plant(model, skin, count, pubicDensityAt, next, 0.72, 0.96, surface);
  if (roots.length === 0) return null;
  const points = trimmed ? 5 : 7;
  const invPts = 1 / (points - 1);
  const baseLen = trimmed ? 0.0076 : 0.0155;
  const out = empty(roots.length, points, 0.78);
  const outAt = out.at;
  const outOwn = out.own;
  const femalePelvis = isMale ? 0 : 1;
  const zLo = 0.012 - (vulvaOuter.cleftLength - 1) * 0.008;
  const zHi = 0.118 + (vulvaOuter.cleftLength - 1) * 0.012;
  const majWidth = 0.0106 + clamp(vulvaOuter.majoraFullness - 0.75, 0, 0.8) * 0.0038;
  const sulcusDepth = 0.0024 + clamp(vulvaOuter.majoraFullness - 0.65, 0, 1) * 0.0014;
  const cleftBroadDepth = 0.0052 + spread01 * 0.0042;
  const cleftSharpDepth = 0.0036 + spread01 * 0.002;
  const curlRate = trimmed ? 3.2 : 7.5;
  const liftBase = trimmed ? 0.44 : 0.3;
  const sweepBase = trimmed ? 0.45 : 0.78;
  for (let i = 0; i < roots.length; i++) {
    if (i % 400 === 0) yield;
    const { p, n, t } = roots[i]!;
    const own = next();
    const curlPhase = 2 * Math.PI * next();
    const edgeFade = 0.25 + 0.75 * pubicDensityAt(t);
    const len = baseLen * edgeFade * (0.65 + 0.52 * next());
    // Tangent frame on the pelvic skin so tightly curled strands hug the mons without poking through it.
    const nx = n[0];
    const ny = n[1];
    const nz = n[2];
    const downRawX = ny * nx;
    const downRawY = -1 + ny * ny;
    const downRawZ = ny * nz;
    const invDown = 1 / (long(downRawX, downRawY, downRawZ) || 1);
    const downX = downRawX * invDown;
    const downY = downRawY * invDown;
    const downZ = downRawZ * invDown;
    const acRawX = downY * nz - downZ * ny;
    const acRawY = downZ * nx - downX * nz;
    const acRawZ = downX * ny - downY * nx;
    const invAc = 1 / (long(acRawX, acRawY, acRawZ) || 1);
    const acX = acRawX * invAc;
    const acY = acRawY * invAc;
    const acZ = acRawZ * invAc;
    const step = len * invPts;
    // Exact closed-form match to the sculpted female mons/majora/sulcus/cleft relief in surface.ts.
    let femaleLift = 0;
    if (femalePelvis !== 0) {
      const vulvaZone =
        smooth(zLo, zLo + 0.017, t[2]) *
        smooth(zHi, zHi - 0.018, t[2]) *
        smooth(0.816, 0.788, t[1]);
      const upperPart = smooth(0.062, 0.108, t[2]) * Math.max(0, vulvaOuter.majoraSpread - 0.98);
      const majCenterX = 0.0114 + spread01 * 0.0086 + upperPart * 0.0044;
      const sulcusX = majCenterX + majWidth * 1.48;
      const cleftBroadW = 0.0046 + spread01 * 0.0058 + upperPart * 0.003;
      const cleftSharpW = 0.0024 + spread01 * 0.0026;
      const ax = Math.abs(t[0]);
      femaleLift =
        0.0052 *
          vulvaOuter.monsFullness *
          Math.exp(-((t[0] / 0.048) ** 2 + ((t[1] - 0.828) / 0.035) ** 2)) *
          smooth(0.084, 0.118, t[2]) +
        0.0066 *
          vulvaOuter.majoraFullness *
          Math.exp(-(((ax - majCenterX) / majWidth) ** 2)) *
          vulvaZone -
        sulcusDepth * Math.exp(-(((ax - sulcusX) / 0.0065) ** 2)) * vulvaZone -
        cleftBroadDepth * Math.exp(-((t[0] / cleftBroadW) ** 2)) * vulvaZone -
        cleftSharpDepth * Math.exp(-((t[0] / cleftSharpW) ** 2)) * vulvaZone;
    }
    const lift0 = 0.0004 + femaleLift;
    let ax = p[0] + lift0 * nx;
    let ay = p[1] + lift0 * ny;
    let az = p[2] + lift0 * nz;
    const inward = -Math.sign(t[0] || 1) * 0.25;
    const baseAt = 4 * i * points;
    for (let s = 0; s < points; s++) {
      const f = s * invPts;
      const o = baseAt + 4 * s;
      outAt[o] = ax;
      outAt[o + 1] = ay;
      outAt[o + 2] = az;
      outAt[o + 3] = f;
      const angle = curlPhase + f * curlRate;
      const lift = liftBase * (1 - 0.74 * f) + 0.12 * Math.sin(angle);
      const sweep = sweepBase * Math.cos(angle) + inward * (1 - f);
      const fall = 0.65 + 0.45 * Math.sin(angle * 0.75 + own * 5);
      const dx = lift * nx + fall * downX + sweep * acX;
      const dy = lift * ny + fall * downY + sweep * acY;
      const dz = lift * nz + fall * downZ + sweep * acZ;
      const invL = step / (long(dx, dy, dz) || 1);
      ax += dx * invL;
      ay += dy * invL;
      az += dz * invL;
    }
    const o4 = 4 * i;
    outOwn[o4] = own;
    outOwn[o4 + 1] = 0.72 + 0.28 * own;
    outOwn[o4 + 2] = next();
  }
  return out;
}
