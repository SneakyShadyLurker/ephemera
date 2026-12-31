import { type FigureSpec, type FigureState, sideOf } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import { type BodyModel, clamp, long, mix, smooth } from "../body/model.ts";
import { PAPILLA, section } from "../body/sections.ts";
import type { Work } from "../body/work.ts";
import { isBreastAreolaL5, isBreastAreolaL6 } from "./areola.ts";
import { around, aroundTris, type Level, subdivide, triangles } from "./subdivide.ts";

/*
 * Exact Catmull-Clark limit-surface anchoring and bilateral high-poly 3D
 * nipple papillae, morphing live across physiological states (relaxed, cold,
 * semi, aroused) and resting phenotypes (classic, puffy, prominent, flat,
 * inverted). Shares the physical skin shader and areola macro maps so the
 * papilla merges cleanly into the central areolar sulcus.
 */

export type Vec = [number, number, number];

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => {
  const l = long(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Cached vertex-to-quad adjacency for a `BodyModel`, built lazily once per model. */
const skinAroundCache = new WeakMap<BodyModel, { offset: Uint32Array; face: Uint32Array }>();
function skinAround(model: BodyModel): { offset: Uint32Array; face: Uint32Array } {
  let cached = skinAroundCache.get(model);
  if (cached === undefined) {
    cached = around(model.skinQuads, model.skinCount);
    skinAroundCache.set(model, cached);
  }
  return cached;
}

/** Evaluates the exact Catmull-Clark limit position of one skin control vertex. */
export function limitVertex(model: BodyModel, skin: Float32Array, vertex: number): Vec {
  const { skinQuads: Q } = model;
  const { offset, face } = skinAround(model);
  const start = offset[vertex]!;
  const end = offset[vertex + 1]!;
  let fx = 0;
  let fy = 0;
  let fz = 0;
  let ex = 0;
  let ey = 0;
  let ez = 0;
  let nFace = 0;
  for (let i = start; i < end; i++) {
    const q = 4 * face[i]!;
    const a = Q[q]!;
    const b = Q[q + 1]!;
    const c = Q[q + 2]!;
    const d = Q[q + 3]!;
    let next = -1;
    if (a === vertex) next = b;
    else if (b === vertex) next = c;
    else if (c === vertex) next = d;
    else if (d === vertex) next = a;
    if (next < 0) continue;
    nFace++;
    fx += 0.25 * (skin[4 * a]! + skin[4 * b]! + skin[4 * c]! + skin[4 * d]!);
    fy += 0.25 * (skin[4 * a + 1]! + skin[4 * b + 1]! + skin[4 * c + 1]! + skin[4 * d + 1]!);
    fz += 0.25 * (skin[4 * a + 2]! + skin[4 * b + 2]! + skin[4 * c + 2]! + skin[4 * d + 2]!);
    ex += skin[4 * next]!;
    ey += skin[4 * next + 1]!;
    ez += skin[4 * next + 2]!;
  }
  if (nFace === 0) return [skin[4 * vertex]!, skin[4 * vertex + 1]!, skin[4 * vertex + 2]!];
  const denom = nFace * (nFace + 5);
  const w0 = nFace * (nFace - 1);
  return [
    (w0 * skin[4 * vertex]! + 2 * ex + 4 * fx) / denom,
    (w0 * skin[4 * vertex + 1]! + 2 * ey + 4 * fy) / denom,
    (w0 * skin[4 * vertex + 2]! + 2 * ez + 4 * fz) / denom,
  ];
}

export interface SurfaceAnchor {
  pos: Vec;
  /** Interpolated canonical coordinate at the production subdivision level. */
  tpl: Vec;
  /** Outward unit surface normal at the Catmull-Clark limit surface. */
  N: Vec;
  /** Horizontal tangent (+x on left breast, -x mirrored or +x canonical). */
  U: Vec;
  /** Vertical tangent (+y upward along chest). */
  V: Vec;
  /** Interpolated muscle-definition trait (`traits.y`) at the anchor point. */
  muscle: number;
  /** Control-point weights for the same refined surface in motion. */
  stencil: Float32Array;
  /** Row-major chart to physical tangent differential, in m/m. */
  metric: Matrix2;
  /** Symmetric normal derivative (UU, UV, VV), in inverse metres. */
  curvature: Vec;
}

/**
 * Exact CPU mirror of the front-trunk muscle relief in `surface.ts:muscles`
 * (in metres) so chest nipple meshes anchor flush to the GPU-embossed surface
 * even on highly muscular male chests.
 */
export function chestMuscleOffset(tpl: Vec, female: number, muscleTrait: number): number {
  if (muscleTrait <= 1e-6) return 0;
  const x = Math.abs(tpl[0]);
  const y = tpl[1];
  const z = tpl[2];
  if (y <= 0.82 || x >= 0.21) return 0;
  const bell = (v: number, width: number) => Math.exp(-((v / width) ** 2));
  const front = smooth(0.02, 0.09, z);
  const wall = bell(x - 0.034, 0.03) * smooth(0.86, 0.95, y) * smooth(1.215, 1.17, y);
  const dip = (at: number, slope: number) => bell(y - at - x * slope, 0.0065);
  const tendons = dip(1.052, 0.1) + dip(1.108, 0.14) + dip(1.163, 0.2);
  const midline = bell(x, 0.006) * smooth(0.98, 1.05, y) * smooth(1.21, 1.17, y);
  const abdomen = wall * 3.4 - wall * tendons * 4.2 - midline * 2.4;
  const semilunar =
    bell(x - 0.071 - (y - 1.08) * 0.12, 0.009) *
    smooth(0.93, 0.98, y) *
    smooth(1.19, 1.15, y) *
    -2.2;
  const iliac =
    bell(y - 0.86 - x * 0.93, 0.011) * smooth(0.045, 0.075, x) * smooth(0.145, 0.115, x) * -2.8;
  const oblique = bell(y - 0.885 - x * 0.93, 0.024) * smooth(0.075, 0.105, x) * 1.8;
  const serratus =
    Math.sin((y - x * 0.8) * 210) *
    bell(x - 0.145, 0.022) *
    smooth(1.1, 1.14, y) *
    smooth(1.235, 1.2, y) *
    1.5;
  const male = 1 - female;
  const chest = bell(x - 0.085, 0.075) * bell(y - 1.275, 0.055) * 5.2 * male;
  const crease =
    bell(y - 1.2 - Math.max(0, x - 0.03) * 0.42, 0.012) *
    smooth(0.012, 0.04, x) *
    smooth(0.165, 0.13, x) *
    -3.2 *
    male;
  const sternum = bell(x, 0.011) * smooth(1.2, 1.23, y) * smooth(1.37, 1.33, y) * -2.2;
  const clavicle =
    bell(y - 1.383 - x * 0.07, 0.009) * smooth(0.02, 0.05, x) * smooth(0.17, 0.13, x) * 2.6;
  const mm =
    front *
    (abdomen + semilunar + iliac + oblique + serratus + chest + crease + sternum + clavicle) *
    mix(1, 0.62, female);
  return mm * muscleTrait * 0.001;
}

export interface TangentScratch {
  tanU: Float32Array;
  tanV: Float32Array;
}

/**
 * Computes triangle-derived vertex tangents `vec4(tU.x, tU.y, tU.z, hand)` matching
 * the exact UV derivatives (`tU ~ +dP/du`, `cross(N, tU) * hand ~ +dP/dv`).
 * Optional `seams` pairs stitch duplicated seam vertices so closed tubes have zero crease.
 */
export function computeMeshTangents(
  pos: Float32Array,
  uvBuf: Float32Array,
  uvStride: number,
  uvOffset: number,
  normals: Float32Array,
  indices: ArrayLike<number>,
  out: Float32Array,
  seams?: readonly (readonly [number, number])[],
  scratch?: TangentScratch,
): void {
  const nVerts = pos.length / 3;
  let tanU: Float32Array;
  let tanV: Float32Array;
  if (scratch !== undefined && scratch.tanU.length >= nVerts * 3) {
    tanU = scratch.tanU;
    tanV = scratch.tanV;
    tanU.fill(0, 0, nVerts * 3);
    tanV.fill(0, 0, nVerts * 3);
  } else {
    tanU = new Float32Array(nVerts * 3);
    tanV = new Float32Array(nVerts * 3);
  }

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i]!;
    const i1 = indices[i + 1]!;
    const i2 = indices[i + 2]!;
    const p0 = 3 * i0;
    const p1 = 3 * i1;
    const p2 = 3 * i2;
    const x0 = pos[p0]!;
    const y0 = pos[p0 + 1]!;
    const z0 = pos[p0 + 2]!;
    const e1x = pos[p1]! - x0;
    const e1y = pos[p1 + 1]! - y0;
    const e1z = pos[p1 + 2]! - z0;
    const e2x = pos[p2]! - x0;
    const e2y = pos[p2 + 1]! - y0;
    const e2z = pos[p2 + 2]! - z0;

    const uv0 = uvStride * i0 + uvOffset;
    const uv1 = uvStride * i1 + uvOffset;
    const uv2 = uvStride * i2 + uvOffset;
    const u0 = uvBuf[uv0]!;
    const v0 = uvBuf[uv0 + 1]!;
    const du1 = uvBuf[uv1]! - u0;
    const dv1 = uvBuf[uv1 + 1]! - v0;
    const du2 = uvBuf[uv2]! - u0;
    const dv2 = uvBuf[uv2 + 1]! - v0;

    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-16) continue;
    const s = det > 0 ? 1 : -1;
    const tx = s * (dv2 * e1x - dv1 * e2x);
    const ty = s * (dv2 * e1y - dv1 * e2y);
    const tz = s * (dv2 * e1z - dv1 * e2z);
    const bx = s * (-du2 * e1x + du1 * e2x);
    const by = s * (-du2 * e1y + du1 * e2y);
    const bz = s * (-du2 * e1z + du1 * e2z);

    tanU[p0]! += tx;
    tanU[p0 + 1]! += ty;
    tanU[p0 + 2]! += tz;
    tanV[p0]! += bx;
    tanV[p0 + 1]! += by;
    tanV[p0 + 2]! += bz;

    tanU[p1]! += tx;
    tanU[p1 + 1]! += ty;
    tanU[p1 + 2]! += tz;
    tanV[p1]! += bx;
    tanV[p1 + 1]! += by;
    tanV[p1 + 2]! += bz;

    tanU[p2]! += tx;
    tanU[p2 + 1]! += ty;
    tanU[p2 + 2]! += tz;
    tanV[p2]! += bx;
    tanV[p2 + 1]! += by;
    tanV[p2 + 2]! += bz;
  }

  if (seams) {
    for (let si = 0; si < seams.length; si++) {
      const pair = seams[si]!;
      const a3 = 3 * pair[0];
      const b3 = 3 * pair[1];
      for (let k = 0; k < 3; k++) {
        const su = tanU[a3 + k]! + tanU[b3 + k]!;
        const sv = tanV[a3 + k]! + tanV[b3 + k]!;
        tanU[a3 + k] = su;
        tanU[b3 + k] = su;
        tanV[a3 + k] = sv;
        tanV[b3 + k] = sv;
      }
    }
  }

  for (let v = 0; v < nVerts; v++) {
    const v3 = 3 * v;
    const nx = normals[v3]!;
    const ny = normals[v3 + 1]!;
    const nz = normals[v3 + 2]!;
    let tx = tanU[v3]!;
    let ty = tanU[v3 + 1]!;
    let tz = tanU[v3 + 2]!;
    const d = nx * tx + ny * ty + nz * tz;
    tx -= nx * d;
    ty -= ny * d;
    tz -= nz * d;
    let len = long(tx, ty, tz);
    if (len < 1e-10) {
      // Degenerate UV pole fallback: pick a deterministic unit vector orthogonal to N.
      if (Math.abs(ny) < 0.9) {
        tx = nz;
        ty = 0;
        tz = -nx;
      } else {
        tx = 0;
        ty = -nz;
        tz = ny;
      }
      len = long(tx, ty, tz) || 1;
    }
    const inv = 1 / len;
    tx *= inv;
    ty *= inv;
    tz *= inv;
    const cx = ny * tz - nz * ty;
    const cy = nz * tx - nx * tz;
    const cz = nx * ty - ny * tx;
    const bx = tanV[v3]!;
    const by = tanV[v3 + 1]!;
    const bz = tanV[v3 + 2]!;
    const hand = cx * bx + cy * by + cz * bz < 0 ? -1 : 1;
    const v4 = 4 * v;
    out[v4] = tx;
    out[v4 + 1] = ty;
    out[v4 + 2] = tz;
    out[v4 + 3] = hand;
  }
}

/** Applies one sparse Catmull-Clark refinement matrix to a packed xyz buffer. */
function applyLevel(level: Level, src: Float32Array): Float32Array {
  const out = new Float32Array(level.count * 3);
  for (let v = 0; v < level.count; v++) {
    let x = 0;
    let y = 0;
    let z = 0;
    const start = level.offset[v]!;
    const end = level.offset[v + 1]!;
    for (let i = start; i < end; i++) {
      const u = level.index[i]!;
      const w = level.weight[i]!;
      x += src[3 * u]! * w;
      y += src[3 * u + 1]! * w;
      z += src[3 * u + 2]! * w;
    }
    out[3 * v] = x;
    out[3 * v + 1] = y;
    out[3 * v + 2] = z;
  }
  return out;
}

/** Expand only the final attachment triangle through the transposed subdivision
 * matrices. Each entry holds the control index and three linear weights for
 * the centre and the two triangle edge vectors. The latter sum to zero. */
function attachmentStencil(
  vertices: Vec,
  bary: Vec,
  levels: readonly { level: Level; source?: number[] }[],
  skin: Float32Array,
): Float32Array {
  let coefficients = new Map<number, Vec>([
    [vertices[0], [bary[0], -1, -1]],
    [vertices[1], [bary[1], 1, 0]],
    [vertices[2], [bary[2], 0, 1]],
  ]);
  for (let l = levels.length - 1; l >= 0; l--) {
    const { level, source } = levels[l]!;
    const previous = new Map<number, Vec>();
    for (const [v, weights] of coefficients) {
      for (let i = level.offset[v]!; i < level.offset[v + 1]!; i++) {
        const j = level.index[i]!;
        const input = source ? source[j]! : j;
        const row = previous.get(input) ?? [0, 0, 0];
        for (let c = 0; c < 3; c++) row[c]! += level.weight[i]! * weights[c]!;
        previous.set(input, row);
      }
    }
    coefficients = previous;
  }
  const stencil = new Float32Array(
    Array.from(coefficients, ([i, weights]) => [i, ...weights]).flat(),
  );
  // Change the two edge columns to a unit, orthogonal basis at rest.
  // On the live mesh those same sums measure tangent stretch and shear,
  // independent of the size and aspect ratio of the attachment triangle.
  const { a, b } = sampleAttachment(skin, stencil);
  const u = unit(a),
    v = cross(unit(cross(a, b)), u);
  const au = Math.max(dot(a, u), 1e-8),
    bu = dot(b, u),
    bv = Math.max(dot(b, v), 1e-8);
  for (let i = 0; i < stencil.length; i += 4) {
    stencil[i + 2]! /= au;
    stencil[i + 3] = (stencil[i + 3]! - bu * stencil[i + 2]!) / bv;
  }
  return stencil;
}

/** Same centred sums as the GPU. Subtracting a local origin keeps float32
 * precision at the sub-millimetre edge lengths of a level-4 triangle. */
function sampleAttachment(skin: Float32Array, stencil: Float32Array) {
  const origin = 4 * stencil[0]!;
  const point: Vec = [skin[origin]!, skin[origin + 1]!, skin[origin + 2]!];
  const a: Vec = [0, 0, 0],
    b: Vec = [0, 0, 0];
  for (let i = 0; i < stencil.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      const d = skin[4 * stencil[i]! + k]! - skin[origin + k]!;
      point[k]! += d * stencil[i + 1]!;
      a[k]! += d * stencil[i + 2]!;
      b[k]! += d * stencil[i + 3]!;
    }
  }
  return { point, a, b };
}

/** Rigid part of the refined frame, used to map from the standing skin. */
export function attachmentFrame(skin: Float32Array, stencil: Float32Array): Float32Array {
  const { point, a, b } = sampleAttachment(skin, stencil);
  const u = unit(a),
    n = unit(cross(a, b));
  return new Float32Array([...u, 0, ...cross(n, u), 0, ...n, 0, ...point, 1]);
}

type Matrix2 = [number, number, number, number];

/** Differential of the fitted surface over the rest chart, and change of the
 * surface normal per metre in the tangent frame (local curvature). */
function localGeometry(
  vertices: Vec,
  template: Float32Array,
  fitted: Float32Array,
  normals: Float32Array,
  U: Vec,
  V: Vec,
): { metric: Matrix2; curvature: Vec } {
  const [a, b, c] = vertices;
  const edge = (values: Float32Array, i: number): Vec => [
    values[3 * i]! - values[3 * a]!,
    values[3 * i + 1]! - values[3 * a + 1]!,
    values[3 * i + 2]! - values[3 * a + 2]!,
  ];
  const tangent = (values: Float32Array, i: number): Vec => {
    const d = edge(values, i);
    return [dot(d, U), dot(d, V), 0];
  };
  const transform = (p: Vec, q: Vec, r: Vec, s: Vec, fallback: Matrix2): Matrix2 => {
    const det = p[0] * q[1] - p[1] * q[0];
    if (Math.abs(det) < 1e-12) return fallback;
    return [
      (r[0] * q[1] - s[0] * p[1]) / det,
      (s[0] * p[0] - r[0] * q[0]) / det,
      (r[1] * q[1] - s[1] * p[1]) / det,
      (s[1] * p[0] - r[1] * q[0]) / det,
    ];
  };
  const e1 = tangent(fitted, b),
    e2 = tangent(fitted, c);
  const metric = transform(edge(template, b), edge(template, c), e1, e2, [1, 0, 0, 1]);
  const [uu, uv, vu, vv] = transform(
    e1,
    e2,
    tangent(normals, b),
    tangent(normals, c),
    [0, 0, 0, 0],
  );
  return { metric, curvature: [uu, (uv + vu) * 0.5, vv] };
}

/** Closest point & barycentric weights on a 2D triangle (x, y) to query (qx, qy). */
function closestBary2D(
  qx: number,
  qy: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): { w0: number; w1: number; w2: number; dist2: number; inside: boolean } {
  const v0x = bx - ax;
  const v0y = by - ay;
  const v1x = cx - ax;
  const v1y = cy - ay;
  const v2x = qx - ax;
  const v2y = qy - ay;
  const den = v0x * v1y - v1x * v0y;
  if (Math.abs(den) > 1e-16) {
    const w1 = (v2x * v1y - v1x * v2y) / den;
    const w2 = (v0x * v2y - v2x * v0y) / den;
    const w0 = 1 - w1 - w2;
    if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6) {
      const c0 = Math.max(0, w0);
      const c1 = Math.max(0, w1);
      const c2 = Math.max(0, w2);
      const inv = 1 / (c0 + c1 + c2);
      return { w0: c0 * inv, w1: c1 * inv, w2: c2 * inv, dist2: 0, inside: true };
    }
  }
  // Project onto the three edges and take the nearest point.
  const edges: readonly [number, number, number, number, number, number][] = [
    [ax, ay, bx, by, 0, 1],
    [bx, by, cx, cy, 1, 2],
    [cx, cy, ax, ay, 2, 0],
  ];
  let bestD = Infinity;
  let bestW: [number, number, number] = [1, 0, 0];
  for (const [p0x, p0y, p1x, p1y, i0, i1] of edges) {
    const dx = p1x - p0x;
    const dy = p1y - p0y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-16 ? clamp(((qx - p0x) * dx + (qy - p0y) * dy) / l2, 0, 1) : 0;
    const px = p0x + t * dx;
    const py = p0y + t * dy;
    const d2 = (qx - px) ** 2 + (qy - py) ** 2;
    if (d2 < bestD) {
      bestD = d2;
      const w: [number, number, number] = [0, 0, 0];
      w[i0] = 1 - t;
      w[i1] = t;
      bestW = w;
    }
  }
  return { w0: bestW[0], w1: bestW[1], w2: bestW[2], dist2: bestD, inside: false };
}

/** Applies one sparse Catmull-Clark refinement matrix to a packed 1-channel buffer. */
function applyLevel1(level: Level, src: Float32Array): Float32Array {
  const out = new Float32Array(level.count);
  for (let v = 0; v < level.count; v++) {
    let val = 0;
    const start = level.offset[v]!;
    const end = level.offset[v + 1]!;
    for (let i = start; i < end; i++) {
      val += src[level.index[i]!]! * level.weight[i]!;
    }
    out[v] = val;
  }
  return out;
}

/**
 * Finds the exact 2x Catmull-Clark subdivided position and smooth normal on the posed
 * front chest matching `Weave`'s rendered surface at canonical template `(tx, ty)` with `z >= zMin`.
 * Yields across local subdivision steps so it stays within `body/work.ts` time slices and honours cancellation.
 */
export function* anchorOnSurfaceWork(
  model: BodyModel,
  skin: Float32Array,
  tx: number,
  ty: number,
  zMin = 0.08,
  traits?: Float32Array,
): Work<SurfaceAnchor> {
  const { template: T, skinQuads: Q } = model;
  const faceCount = Q.length / 4;
  let bestFace = 0;
  let bestD2 = Infinity;
  for (let f = 0; f < faceCount; f++) {
    const q = 4 * f;
    const a = Q[q]!;
    const b = Q[q + 1]!;
    const c = Q[q + 2]!;
    const d = Q[q + 3]!;
    const qz = 0.25 * (T[3 * a + 2]! + T[3 * b + 2]! + T[3 * c + 2]! + T[3 * d + 2]!);
    if (qz < zMin) continue;
    const qx = 0.25 * (T[3 * a]! + T[3 * b]! + T[3 * c]! + T[3 * d]!);
    const qy = 0.25 * (T[3 * a + 1]! + T[3 * b + 1]! + T[3 * c + 1]! + T[3 * d + 1]!);
    const dx = qx - tx;
    const dy = qy - ty;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestFace = f;
    }
  }

  // Extract a 3-ring patch around `bestFace` via cached vertex-to-quad adjacency so every level-2 child
  // of its 1-ring (`s1`) has the exact bit-for-bit Catmull-Clark weights and vertex normals of the full mesh.
  const { offset: adjOffset, face: adjFace } = skinAround(model);
  const expand = (faces: Set<number>): Set<number> => {
    const next = new Set<number>(faces);
    for (const f of faces) {
      const q = 4 * f;
      for (let k = 0; k < 4; k++) {
        const v = Q[q + k]!;
        const start = adjOffset[v]!;
        const end = adjOffset[v + 1]!;
        for (let i = start; i < end; i++) next.add(adjFace[i]!);
      }
    }
    return next;
  };
  const s1 = expand(new Set([bestFace]));
  const s3 = expand(expand(s1));

  // Place `s1` faces first so their 16*s1.size level-2 children occupy indices [0..16*s1.size).
  const orderedFaces = [...s1, ...[...s3].filter((f) => !s1.has(f))];
  const vertMap = new Map<number, number>();
  const globalVerts: number[] = [];
  const localQuads = new Uint32Array(orderedFaces.length * 4);
  for (let i = 0; i < orderedFaces.length; i++) {
    const f = orderedFaces[i]!;
    for (let k = 0; k < 4; k++) {
      const gv = Q[4 * f + k]!;
      let lv = vertMap.get(gv);
      if (lv === undefined) {
        lv = globalVerts.length;
        vertMap.set(gv, lv);
        globalVerts.push(gv);
      }
      localQuads[4 * i + k] = lv;
    }
  }

  const localN = globalVerts.length;
  const localTpl = new Float32Array(localN * 3);
  const localSkin = new Float32Array(localN * 3);
  const localMuscle = traits ? new Float32Array(localN) : null;
  for (let i = 0; i < localN; i++) {
    const gv = globalVerts[i]!;
    localTpl[3 * i] = T[3 * gv]!;
    localTpl[3 * i + 1] = T[3 * gv + 1]!;
    localTpl[3 * i + 2] = T[3 * gv + 2]!;
    localSkin[3 * i] = skin[4 * gv]!;
    localSkin[3 * i + 1] = skin[4 * gv + 1]!;
    localSkin[3 * i + 2] = skin[4 * gv + 2]!;
    if (localMuscle && traits) localMuscle[i] = traits[4 * gv + 1]!;
  }

  yield;
  const l1 = yield* subdivide(localQuads, localN);
  yield;
  const l2 = yield* subdivide(l1.quads, l1.count);
  yield;
  const tpl2 = applyLevel(l2, applyLevel(l1, localTpl));
  const skin2 = applyLevel(l2, applyLevel(l1, localSkin));
  const muscle2 = localMuscle ? applyLevel1(l2, applyLevel1(l1, localMuscle)) : null;

  // Match the production adaptive L4 chest refinement (`surface.ts` mask4) whenever the anchor sits in the chest zone.
  const levels = [{ level: l1, source: globalVerts }, { level: l2 }];
  let finalQuads = l2.quads;
  let finalCount = l2.count;
  let finalTpl = tpl2;
  let finalSkin = skin2;
  let finalMuscle = muscle2;
  let checkQuads = s1.size * 16;

  if (Math.abs(tx) < 0.19 && ty > 1.065 && ty < 1.35) {
    let bestL2 = 0;
    let bestL2D2 = Infinity;
    for (let rq = 0; rq < checkQuads; rq++) {
      const q = 4 * rq;
      const a = l2.quads[q]!;
      const b = l2.quads[q + 1]!;
      const c = l2.quads[q + 2]!;
      const d = l2.quads[q + 3]!;
      const qz = 0.25 * (tpl2[3 * a + 2]! + tpl2[3 * b + 2]! + tpl2[3 * c + 2]! + tpl2[3 * d + 2]!);
      if (qz < zMin) continue;
      const qx = 0.25 * (tpl2[3 * a]! + tpl2[3 * b]! + tpl2[3 * c]! + tpl2[3 * d]!);
      const qy = 0.25 * (tpl2[3 * a + 1]! + tpl2[3 * b + 1]! + tpl2[3 * c + 1]! + tpl2[3 * d + 1]!);
      const d2 = (qx - tx) ** 2 + (qy - ty) ** 2;
      if (d2 < bestL2D2) {
        bestL2D2 = d2;
        bestL2 = rq;
      }
    }
    const near2 = around(l2.quads, l2.count);
    const expand2 = (faces: Set<number>): Set<number> => {
      const next = new Set<number>(faces);
      for (const f of faces) {
        const q = 4 * f;
        for (let k = 0; k < 4; k++) {
          const v = l2.quads[q + k]!;
          for (let i = near2.offset[v]!; i < near2.offset[v + 1]!; i++) next.add(near2.face[i]!);
        }
      }
      return next;
    };
    const l2s1 = expand2(new Set([bestL2]));
    const l2s3 = expand2(expand2(l2s1));
    const ordered2 = [...l2s1, ...[...l2s3].filter((f) => !l2s1.has(f))];
    const vMap2 = new Map<number, number>();
    const subVerts2: number[] = [];
    const subQuads2 = new Uint32Array(ordered2.length * 4);
    for (let i = 0; i < ordered2.length; i++) {
      const f = ordered2[i]!;
      for (let k = 0; k < 4; k++) {
        const gv = l2.quads[4 * f + k]!;
        let lv = vMap2.get(gv);
        if (lv === undefined) {
          lv = subVerts2.length;
          vMap2.set(gv, lv);
          subVerts2.push(gv);
        }
        subQuads2[4 * i + k] = lv;
      }
    }
    const subN2 = subVerts2.length;
    const subTpl2 = new Float32Array(subN2 * 3);
    const subSkin2 = new Float32Array(subN2 * 3);
    const subMuscle2 = muscle2 ? new Float32Array(subN2) : null;
    for (let i = 0; i < subN2; i++) {
      const gv = subVerts2[i]!;
      subTpl2[3 * i] = tpl2[3 * gv]!;
      subTpl2[3 * i + 1] = tpl2[3 * gv + 1]!;
      subTpl2[3 * i + 2] = tpl2[3 * gv + 2]!;
      subSkin2[3 * i] = skin2[3 * gv]!;
      subSkin2[3 * i + 1] = skin2[3 * gv + 1]!;
      subSkin2[3 * i + 2] = skin2[3 * gv + 2]!;
      if (subMuscle2 && muscle2) subMuscle2[i] = muscle2[gv]!;
    }
    yield;
    const l3 = yield* subdivide(subQuads2, subN2);
    yield;
    const l4 = yield* subdivide(l3.quads, l3.count);
    levels.push({ level: l3, source: subVerts2 }, { level: l4 });
    finalQuads = l4.quads;
    finalCount = l4.count;
    finalTpl = applyLevel(l4, applyLevel(l3, subTpl2));
    finalSkin = applyLevel(l4, applyLevel(l3, subSkin2));
    finalMuscle = subMuscle2 ? applyLevel1(l4, applyLevel1(l3, subMuscle2)) : null;
    checkQuads = l2s1.size * 16;

    // Match the production adaptive L5 breast areola refinement (`surface.ts` mask5 -> `isBreastAreolaL5`).
    let bestL4 = 0;
    let bestL4D2 = Infinity;
    let bestL4X = tx;
    let bestL4Y = ty;
    let bestL4Z = 0;
    for (let rq = 0; rq < checkQuads; rq++) {
      const q = 4 * rq;
      const a = l4.quads[q]!;
      const b = l4.quads[q + 1]!;
      const c = l4.quads[q + 2]!;
      const d = l4.quads[q + 3]!;
      const qz =
        0.25 *
        (finalTpl[3 * a + 2]! + finalTpl[3 * b + 2]! + finalTpl[3 * c + 2]! + finalTpl[3 * d + 2]!);
      if (qz < zMin) continue;
      const qx = 0.25 * (finalTpl[3 * a]! + finalTpl[3 * b]! + finalTpl[3 * c]! + finalTpl[3 * d]!);
      const qy =
        0.25 *
        (finalTpl[3 * a + 1]! + finalTpl[3 * b + 1]! + finalTpl[3 * c + 1]! + finalTpl[3 * d + 1]!);
      const d2 = (qx - tx) ** 2 + (qy - ty) ** 2;
      if (d2 < bestL4D2) {
        bestL4D2 = d2;
        bestL4 = rq;
        bestL4X = qx;
        bestL4Y = qy;
        bestL4Z = qz;
      }
    }
    if (isBreastAreolaL5(bestL4X, bestL4Y, bestL4Z)) {
      const near4 = around(l4.quads, l4.count);
      const expand4 = (faces: Set<number>): Set<number> => {
        const next = new Set<number>(faces);
        for (const f of faces) {
          const q = 4 * f;
          for (let k = 0; k < 4; k++) {
            const v = l4.quads[q + k]!;
            for (let i = near4.offset[v]!; i < near4.offset[v + 1]!; i++) next.add(near4.face[i]!);
          }
        }
        return next;
      };
      const l4s1 = expand4(new Set([bestL4]));
      const l4s2 = expand4(l4s1);
      const ordered4 = [...l4s1, ...[...l4s2].filter((f) => !l4s1.has(f))];
      const vMap4 = new Map<number, number>();
      const subVerts4: number[] = [];
      const subQuads4 = new Uint32Array(ordered4.length * 4);
      for (let i = 0; i < ordered4.length; i++) {
        const f = ordered4[i]!;
        for (let k = 0; k < 4; k++) {
          const gv = l4.quads[4 * f + k]!;
          let lv = vMap4.get(gv);
          if (lv === undefined) {
            lv = subVerts4.length;
            vMap4.set(gv, lv);
            subVerts4.push(gv);
          }
          subQuads4[4 * i + k] = lv;
        }
      }
      const subN4 = subVerts4.length;
      const subTpl4 = new Float32Array(subN4 * 3);
      const subSkin4 = new Float32Array(subN4 * 3);
      const subMuscle4 = finalMuscle ? new Float32Array(subN4) : null;
      for (let i = 0; i < subN4; i++) {
        const gv = subVerts4[i]!;
        subTpl4[3 * i] = finalTpl[3 * gv]!;
        subTpl4[3 * i + 1] = finalTpl[3 * gv + 1]!;
        subTpl4[3 * i + 2] = finalTpl[3 * gv + 2]!;
        subSkin4[3 * i] = finalSkin[3 * gv]!;
        subSkin4[3 * i + 1] = finalSkin[3 * gv + 1]!;
        subSkin4[3 * i + 2] = finalSkin[3 * gv + 2]!;
        if (subMuscle4 && finalMuscle) subMuscle4[i] = finalMuscle[gv]!;
      }
      yield;
      const l5 = yield* subdivide(subQuads4, subN4);
      levels.push({ level: l5, source: subVerts4 });
      finalQuads = l5.quads;
      finalCount = l5.count;
      finalTpl = applyLevel(l5, subTpl4);
      finalSkin = applyLevel(l5, subSkin4);
      finalMuscle = subMuscle4 ? applyLevel1(l5, subMuscle4) : null;
      checkQuads = l4s1.size * 4;
      if (isBreastAreolaL6(bestL4X, bestL4Y, bestL4Z)) {
        const l6 = yield* subdivide(finalQuads, finalCount);
        levels.push({ level: l6 });
        finalQuads = l6.quads;
        finalCount = l6.count;
        finalTpl = applyLevel(l6, finalTpl);
        finalSkin = applyLevel(l6, finalSkin);
        finalMuscle = finalMuscle ? applyLevel1(l6, finalMuscle) : null;
        checkQuads *= 4;
      }
    }
  }

  // Smooth triangle vertex normals matching `Weave.normals` bit-for-bit on the final fine index.
  const finalTris = triangles(finalQuads);
  const near = aroundTris(finalTris, finalCount);
  const normF = new Float32Array(finalCount * 3);
  for (let v = 0; v < finalCount; v++) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = near.offset[v]!; i < near.offset[v + 1]!; i++) {
      const ft = 3 * near.face[i]!;
      const ta = finalTris[ft]!;
      const tb = finalTris[ft + 1]!;
      const tc = finalTris[ft + 2]!;
      const abx = finalSkin[3 * tb]! - finalSkin[3 * ta]!;
      const aby = finalSkin[3 * tb + 1]! - finalSkin[3 * ta + 1]!;
      const abz = finalSkin[3 * tb + 2]! - finalSkin[3 * ta + 2]!;
      const acx = finalSkin[3 * tc]! - finalSkin[3 * ta]!;
      const acy = finalSkin[3 * tc + 1]! - finalSkin[3 * ta + 1]!;
      const acz = finalSkin[3 * tc + 2]! - finalSkin[3 * ta + 2]!;
      sx += aby * acz - abz * acy;
      sy += abz * acx - abx * acz;
      sz += abx * acy - aby * acx;
    }
    const l = Math.hypot(sx, sy, sz) || 1;
    normF[3 * v] = sx / l;
    normF[3 * v + 1] = sy / l;
    normF[3 * v + 2] = sz / l;
  }

  // Search the refined core quads (triangulated as [0,1,2] and [0,2,3], matching Weave.fine).
  let bestTri: readonly [number, number, number] = [finalQuads[0]!, finalQuads[1]!, finalQuads[2]!];
  let bestBary: readonly [number, number, number] = [1, 0, 0];
  let bestMetric = Infinity;
  let bestFrontZ = -Infinity;
  let foundInside = false;

  for (let rq = 0; rq < checkQuads; rq++) {
    const q = 4 * rq;
    const qa = finalQuads[q]!;
    const qb = finalQuads[q + 1]!;
    const qc = finalQuads[q + 2]!;
    const qd = finalQuads[q + 3]!;
    for (const tri of [[qa, qb, qc] as const, [qa, qc, qd] as const]) {
      const [i0, i1, i2] = tri;
      const z0 = finalTpl[3 * i0 + 2]!;
      const z1 = finalTpl[3 * i1 + 2]!;
      const z2 = finalTpl[3 * i2 + 2]!;
      if ((z0 + z1 + z2) / 3 < zMin) continue;
      const res = closestBary2D(
        tx,
        ty,
        finalTpl[3 * i0]!,
        finalTpl[3 * i0 + 1]!,
        finalTpl[3 * i1]!,
        finalTpl[3 * i1 + 1]!,
        finalTpl[3 * i2]!,
        finalTpl[3 * i2 + 1]!,
      );
      const triZ = res.w0 * z0 + res.w1 * z1 + res.w2 * z2;
      if (res.inside) {
        if (!foundInside || triZ > bestFrontZ) {
          foundInside = true;
          bestFrontZ = triZ;
          bestMetric = 0;
          bestTri = tri;
          bestBary = [res.w0, res.w1, res.w2];
        }
      } else if (!foundInside && res.dist2 < bestMetric) {
        bestMetric = res.dist2;
        bestTri = tri;
        bestBary = [res.w0, res.w1, res.w2];
      }
    }
  }

  const [i0, i1, i2] = bestTri;
  const [w0, w1, w2] = bestBary;
  const pos: Vec = [
    w0 * finalSkin[3 * i0]! + w1 * finalSkin[3 * i1]! + w2 * finalSkin[3 * i2]!,
    w0 * finalSkin[3 * i0 + 1]! + w1 * finalSkin[3 * i1 + 1]! + w2 * finalSkin[3 * i2 + 1]!,
    w0 * finalSkin[3 * i0 + 2]! + w1 * finalSkin[3 * i1 + 2]! + w2 * finalSkin[3 * i2 + 2]!,
  ];
  const tpl: Vec = [
    w0 * finalTpl[3 * i0]! + w1 * finalTpl[3 * i1]! + w2 * finalTpl[3 * i2]!,
    w0 * finalTpl[3 * i0 + 1]! + w1 * finalTpl[3 * i1 + 1]! + w2 * finalTpl[3 * i2 + 1]!,
    w0 * finalTpl[3 * i0 + 2]! + w1 * finalTpl[3 * i1 + 2]! + w2 * finalTpl[3 * i2 + 2]!,
  ];
  const muscle = finalMuscle
    ? w0 * finalMuscle[i0]! + w1 * finalMuscle[i1]! + w2 * finalMuscle[i2]!
    : 0;
  const N = unit([
    w0 * normF[3 * i0]! + w1 * normF[3 * i1]! + w2 * normF[3 * i2]!,
    w0 * normF[3 * i0 + 1]! + w1 * normF[3 * i1 + 1]! + w2 * normF[3 * i2 + 1]!,
    w0 * normF[3 * i0 + 2]! + w1 * normF[3 * i1 + 2]! + w2 * normF[3 * i2 + 2]!,
  ]);
  const vertices: Vec = [i0, i1, i2];
  const stencil = attachmentStencil(vertices, [w0, w1, w2], levels, skin);
  // Build right-handed (U, V, N) frame aligned with world +x (horizontal) and +y (vertical).
  const refV: Vec = [0, 1, 0];
  const projV = dot(refV, N);
  const V = unit([refV[0] - projV * N[0], refV[1] - projV * N[1], refV[2] - projV * N[2]]);
  const U = unit(cross(V, N));
  const { metric, curvature } = localGeometry(vertices, finalTpl, finalSkin, normF, U, V);
  return { pos, tpl, N, U, V, muscle, stencil, metric, curvature };
}

/** Physical transverse and vertical scales, shared with the attachment skirt. */
function areolaAxes(spec: FigureSpec, side: 1 | -1) {
  const { breasts, nipples } = spec.intimate;
  const profile = PAPILLA[sideOf(nipples, side).shape];
  const asym = breasts.asymmetry * 0.22 + nipples.asymmetry * 0.14;
  return {
    breadth: mix(profile.scale * (1 + side * asym), 1, spec.male),
    aspect: mix(profile.aspect, 1, spec.male),
  };
}

/** Per-side chart calibration. The texture and relief both use |x|, so
 * mirror the cross terms of the physical differential on the right. */
export function areolaMetric(anchor: SurfaceAnchor, spec: FigureSpec, side: 1 | -1): Matrix2 {
  const [a, b, c, d] = anchor.metric;
  const { breadth, aspect } = areolaAxes(spec, side);
  const height = breadth * aspect;
  const female = 1 - spec.male;
  return [
    mix(1, a, female) / breadth,
    (female * side * b) / breadth,
    (female * side * c) / height,
    mix(1, d, female) / height,
  ];
}

/** Shared physiological state coefficients for nipples & areolae (synced with surface.ts & skin.ts). */
interface NippleStateMetrics {
  /** Amount of the soft subareolar dome remaining after contraction. */
  puffRelax: number;
  /** 0 relaxed to 1 erect/hardened (driven by cold, semi, aroused). */
  erect: number;
  /** 0 relaxed to 1 thermoregulatory contraction (cold tightens areola & deepens puckering). */
  cold: number;
  /** 0 relaxed to 1 arousal vasocongestion flush. */
  arousal: number;
  /** Areola dome centre lift in metres (must match surface.ts so papilla roots stay flush). */
  areolaDomeLift: number;
  /** Central inversion dimple depth in metres (positive = inward dimple on recessed inverted nipples). */
  invertDip: number;
  /** 0..1 eversion progress across Grade I (everts by semi), Grade II (everts in cold/aroused), Grade III (partial persistent dimple). */
  evertFrac: number;
  /** True while the papilla remains retracted inside its inversion dimple for the current state & grade. */
  isInvertedRest: boolean;
  /** Contraction factor on areola radius (0.84 cold -> 1.0 relaxed -> 0.94 aroused). */
  areolaContract: number;
}

export function nippleStateMetrics(
  spec: FigureSpec,
  bust: number,
  state: FigureState,
  side: 1 | -1,
): NippleStateMetrics {
  const { shape, papillaScale, puffiness, inversion } = sideOf(spec.intimate.nipples, side);
  const cold = state === "cold" ? 1 : 0;
  const arousal = state === "aroused" ? 1 : state === "semi" ? 0.45 : 0;
  const erect = state === "cold" ? 0.92 : state === "aroused" ? 1 : state === "semi" ? 0.48 : 0;

  const profile = PAPILLA[shape];
  const effPuff = shape === "puffy" ? Math.max(puffiness, 0.88) : puffiness;
  const puffRelax = (1 - 0.78 * erect) * clamp(effPuff, 0, 1);
  const maleDome =
    mix(0.00042, 0.00145, bust) * (1 - 0.25 * cold) +
    mix(0.0009, 0.0034, bust) * (shape === "puffy" ? 1 - 0.78 * erect : effPuff * 0.35);
  const baseDome =
    shape === "puffy"
      ? 1.25 + (profile.dome - 1.25) * (1 - 0.78 * erect) * (0.85 + 0.25 * effPuff)
      : shape === "flat"
        ? profile.dome
        : profile.dome + Math.max(0, effPuff - 0.32) * 2.4 * (1 - 0.65 * erect);
  const areolaDomeLift = mix(0.001 * baseDome * (1 - 0.2 * cold), maleDome, spec.male);

  // Preserve parsed inversion grades (Grade I ~0.38..0.52, Grade II ~0.60..0.82, Grade III ~0.85..1.0);
  // only apply legacy default 0.72 when a pre-v5 inverted profile has inversion === 0.
  const effInv = shape === "inverted" ? (inversion > 0.05 ? inversion : 0.72) : inversion;
  const startE = mix(0.02, 0.36, effInv);
  const endE = mix(0.36, 1.04, effInv);
  const maxEvert = 1 - 0.48 * smooth(0.82, 1.0, effInv);
  const evertFrac = effInv > 0.05 ? smooth(startE, endE, erect) * maxEvert : 1;
  const isInvertedRest = effInv > 0.25 && evertFrac < 0.25;
  const invertDip =
    effInv > 0.05
      ? mix(0.002 + 0.0018 * effInv, mix(0.0014, 0.0026, bust), spec.male) * (1 - evertFrac)
      : 0;

  // Cold and arousal contract areolar smooth muscle, shrinking areola diameter noticeably.
  const areolaContract =
    1 -
    0.17 * cold -
    0.08 * arousal -
    0.08 * puffRelax * erect +
    0.03 * (papillaScale - 1) * (1 - erect);

  return {
    puffRelax,
    erect,
    cold,
    arousal,
    areolaDomeLift,
    invertDip,
    evertFrac,
    isInvertedRest,
    areolaContract: clamp(areolaContract, 0.75, 1.08),
  };
}

/** Per-side fitted papilla & areola dimensions shared 1:1 by rendered geometry and physics solver. */
interface NippleSideDimensions {
  metrics: NippleStateMetrics;
  height: number;
  radius: number;
  effAreolaR: number;
  breadth: number;
  aspect: number;
  rot: number;
  /** Basal roll in the contracted areolar chart, in metres. */
  collarRadius: number;
  collarLift: number;
}

/** Single owner of per-side seeded papilla height, capped radius, and state metrics. */
export function nippleSideDimensions(
  spec: FigureSpec,
  bust: number,
  areolaRadius: number,
  state: FigureState,
  side: 1 | -1,
): NippleSideDimensions {
  const metrics = nippleStateMetrics(spec, bust, state, side);
  const {
    shape: nipShape,
    papillaScale,
    papillaWidth,
    areolaScale,
    inversion: nipInversion,
  } = sideOf(spec.intimate.nipples, side);
  const nipAsym = spec.intimate.nipples.asymmetry;
  const { erect, cold, arousal, areolaContract, evertFrac, isInvertedRest } = metrics;
  const profile = PAPILLA[nipShape];
  const effInv =
    nipShape === "inverted" ? (nipInversion > 0.05 ? nipInversion : 0.72) : nipInversion;
  const projectT = effInv > 0.25 ? evertFrac : erect;

  const normalized =
    nipShape === "prominent" ? 1.38 : nipShape === "flat" ? 0.76 : nipShape === "petite" ? 0.76 : 1;
  const relative = (papillaScale / normalized) ** (normalized === 1 ? 1 : 0.55);
  const femaleH = 0.001 * mix(profile.rest, profile.contracted, projectT) * relative;
  const maleH =
    0.00025 +
    papillaScale *
      mix(
        mix(0.0017, 0.0038, bust) *
          (nipShape === "prominent"
            ? 1.48
            : nipShape === "flat"
              ? 0.42
              : nipShape === "puffy"
                ? 0.68
                : nipShape === "inverted"
                  ? 0.32
                  : 1),
        mix(0.0036, 0.0086, bust) *
          (nipShape === "prominent"
            ? 1.38
            : nipShape === "flat"
              ? 0.78
              : nipShape === "inverted"
                ? 0.85
                : 1),
        projectT,
      );
  const baseHeight = isInvertedRest ? 0.0003 : mix(femaleH, maleH, spec.male);

  const maleR =
    mix(0.0034, 0.0058, bust) *
    (nipShape === "puffy" ? mix(1.22, 0.96, erect) : nipShape === "flat" ? 0.92 : 1);
  const widthNorm = nipShape === "broad" ? 1.38 : nipShape === "petite" ? 0.8 : 1;
  const relWidth = (papillaWidth / widthNorm) ** (widthNorm === 1 ? 1 : 0.5);
  const stateR =
    mix(profile.radius * 0.001 * relWidth, maleR * papillaWidth, spec.male) *
    (1 - 0.14 * cold + 0.1 * arousal);

  const next = random(spec.seed ^ (side > 0 ? 0x2c91a4 : 0x8f17b2));
  const rot = next() * Math.PI * 2;
  const asym = 0.96 + 0.08 * next();
  const { breadth, aspect } = areolaAxes(spec, side);
  const effAreolaR = Math.max(0.008, areolaRadius * areolaScale * areolaContract);
  const sideScale = asym * clamp(1 + side * nipAsym * 0.42, 0.72, 1.28);
  const radius = Math.min(stateR * sideScale, 0.68 * breadth * effAreolaR);
  const height = Math.max(0.0003, baseHeight * sideScale);

  // A soft collarette carries the base of the papilla into the dome.
  // Its annular profile vanishes at the centre, preserving the attachment
  // height used by the contact and inertia solve, including inversion.
  const collarRadius = (1.14 * radius) / breadth;
  const collarLift =
    Math.min(0.0007, 0.1 * height) * (1 + 0.48 * profile.collar) * (1 - 0.31 * erect);
  return { metrics, height, radius, effAreolaR, breadth, aspect, rot, collarRadius, collarLift };
}

export interface NippleRig {
  shown: THREE.Mesh;
  caster: THREE.Mesh;
  update(state: FigureState): void;
}

export const NIPPLE_SEGS = 128;
export const NIPPLE_RINGS = 96;
const SEGS = NIPPLE_SEGS;
const RINGS = NIPPLE_RINGS;
const NIPPLE_COS = Float64Array.from({ length: SEGS }, (_, k) =>
  Math.cos((2 * Math.PI * k) / SEGS),
);
const NIPPLE_SIN = Float64Array.from({ length: SEGS }, (_, k) =>
  Math.sin((2 * Math.PI * k) / SEGS),
);
const NIPPLE_PHI = Float64Array.from({ length: SEGS }, (_, k) => (2 * Math.PI * k) / SEGS);

/**
 * Builds watertight bilateral high-poly 3D nipple papilla meshes anchored to
 * locally refined Catmull-Clark surfaces (`buildFigure` runs `anchorOnSurfaceWork`
 * within the paced work queue so construction never blocks the main thread).
 */
export function createNipples(
  precomputed: readonly [SurfaceAnchor, SurfaceAnchor],
  shape: {
    nipple: readonly [number, number];
    nippleLeft?: readonly [number, number];
    nippleRight?: readonly [number, number];
    areolaRadius: number;
    bust: number;
  },
  spec: FigureSpec,
  initialState: FigureState,
  material: THREE.Material,
  onlySide?: 1 | -1,
  atlasAngle = 0,
): NippleRig {
  const leftTpl = shape.nippleLeft ?? [shape.nipple[0], shape.nipple[1]];
  const rightTpl = shape.nippleRight ?? [-shape.nipple[0], shape.nipple[1]];
  const sides: readonly (1 | -1)[] = onlySide !== undefined ? [onlySide] : [1, -1];
  const anchors: readonly {
    side: 1 | -1;
    anchor: SurfaceAnchor;
    tplX: number;
    tplY: number;
  }[] = sides.map((side) => {
    const tpl = side > 0 ? leftTpl : rightTpl;
    return {
      side,
      anchor: precomputed[side > 0 ? 0 : 1],
      tplX: tpl[0],
      tplY: tpl[1],
    };
  });

  // Per nipple: RINGS * SEGS grid vertices + 1 bottom embedded cap + 1 central apex cap.
  const perNipple = RINGS * SEGS + 2;
  const totalVerts = perNipple * anchors.length;
  const pos = new Float32Array(totalVerts * 3);
  const rest = new Float32Array(totalVerts * 4);
  const anat = new Float32Array(totalVerts * 4);
  const anat2 = new Float32Array(totalVerts * 4);
  const tangent = new Float32Array(totalVerts * 4);
  const idx: number[] = [];

  for (let sideIdx = 0; sideIdx < anchors.length; sideIdx++) {
    const base = sideIdx * perNipple;
    const backCap = base + RINGS * SEGS;
    const tipCap = backCap + 1;
    for (let k = 0; k < SEGS; k++) {
      const kn = (k + 1) % SEGS;
      const firstK = base + k;
      const firstKn = base + kn;
      const lastK = base + (RINGS - 1) * SEGS + k;
      const lastKn = base + (RINGS - 1) * SEGS + kn;
      idx.push(backCap, firstKn, firstK);
      idx.push(lastK, lastKn, tipCap);
    }
    for (let r = 0; r < RINGS - 1; r++) {
      const rowA = base + r * SEGS;
      const rowB = base + (r + 1) * SEGS;
      for (let k = 0; k < SEGS; k++) {
        const kn = (k + 1) % SEGS;
        idx.push(rowA + k, rowA + kn, rowB + kn, rowA + k, rowB + kn, rowB + k);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  const restAttr = new THREE.BufferAttribute(rest, 4);
  const anatAttr = new THREE.BufferAttribute(anat, 4);
  const anat2Attr = new THREE.BufferAttribute(anat2, 4);
  const tangentAttr = new THREE.BufferAttribute(tangent, 4);
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("rest", restAttr);
  geometry.setAttribute("anat", anatAttr);
  geometry.setAttribute("anat2", anat2Attr);
  geometry.setAttribute("tangent", tangentAttr);
  geometry.setIndex(idx);

  // Stride-2 coarse shadow index buffer sharing the same live position attribute (4x fewer shadow tris).
  const shadowIdx: number[] = [];
  const shadowRings: number[] = [];
  for (let r = 0; r < RINGS - 1; r += 2) shadowRings.push(r);
  if (shadowRings[shadowRings.length - 1] !== RINGS - 1) shadowRings.push(RINGS - 1);
  for (let sideIdx = 0; sideIdx < anchors.length; sideIdx++) {
    const base = sideIdx * perNipple;
    const backCap = base + RINGS * SEGS;
    const tipCap = backCap + 1;
    const lastRow = base + (RINGS - 1) * SEGS;
    for (let k = 0; k < SEGS; k += 2) {
      const kn = (k + 2) % SEGS;
      shadowIdx.push(backCap, base + kn, base + k);
      shadowIdx.push(lastRow + k, lastRow + kn, tipCap);
    }
    for (let ri = 0; ri < shadowRings.length - 1; ri++) {
      const rowA = base + shadowRings[ri]! * SEGS;
      const rowB = base + shadowRings[ri + 1]! * SEGS;
      for (let k = 0; k < SEGS; k += 2) {
        const kn = (k + 2) % SEGS;
        shadowIdx.push(rowA + k, rowA + kn, rowB + kn, rowA + k, rowB + kn, rowB + k);
      }
    }
  }
  const casterGeo = new THREE.BufferGeometry();
  casterGeo.setAttribute("position", posAttr);
  casterGeo.setIndex(shadowIdx);
  const tangentScratch: TangentScratch = {
    tanU: new Float32Array(totalVerts * 3),
    tanV: new Float32Array(totalVerts * 3),
  };

  const update = (state: FigureState): void => {
    const bust = shape.bust;
    const cosA = Math.cos(atlasAngle);
    const sinA = Math.sin(atlasAngle);

    anchors.forEach(({ side, anchor, tplX, tplY }, sideIdx) => {
      const bSpec = sideOf(spec.intimate.breasts, side);
      const nip = sideOf(spec.intimate.nipples, side);
      const profile = PAPILLA[nip.shape];
      const lobuleStrength = profile.lobule * mix(0.65, 1.35, nip.texture);
      const dims = nippleSideDimensions(spec, bust, shape.areolaRadius, state, side);
      const {
        metrics,
        height: hScale,
        radius: radScale,
        effAreolaR,
        breadth,
        aspect,
        rot,
        collarRadius,
        collarLift,
      } = dims;
      const { erect, cold, arousal, areolaDomeLift, invertDip, isInvertedRest } = metrics;
      const collarPinch = Math.max(0, -profile.collar) * 0.11;
      const collarFlare = Math.max(0, profile.collar) * 0.12 * (1 - 0.45 * erect);
      const neckPinch = 0.105 * erect + 0.045 * cold + collarPinch;
      const tipFlare =
        0.048 * arousal + 0.035 * erect * bust + Math.max(0, -profile.collar) * 0.045;
      const domeWidth2 = Math.max((0.76 * effAreolaR) ** 2, 0.00008);
      const base = sideIdx * perNipple;
      const { pos: p0, N, U, V } = anchor;
      // Anchor flush onto the underlying GPU-embossed chest surface (muscle relief + areola dome).
      const muscleLift = chestMuscleOffset(anchor.tpl, 1 - spec.male, anchor.muscle);
      const surfaceOffset = muscleLift + areolaDomeLift - invertDip;
      const cx = p0[0] + N[0] * surfaceOffset;
      const cy = p0[1] + N[1] * surfaceOffset;
      const cz = p0[2] + N[2] * surfaceOffset;
      // The settled normal already contains pitch and splay. Limit the
      // residual axis tilt to avoid adding ptosis or yaw twice.
      const tiltU =
        side *
        (0.04 + (0.04 + 0.14 * bSpec.splay) * bust) *
        (1 - 0.55 * erect) *
        mix(0.35, 1, spec.male);
      const tiltV =
        (-0.02 - 0.14 * bSpec.ptosis + 0.06 * (bSpec.upperFullness - 1)) *
        bust *
        (1 - 0.65 * erect) *
        mix(0.35, 1, spec.male);
      const [kuu, kuv, kvv] = anchor.curvature;
      let backDepth = 0.002;
      const spanX = effAreolaR * 3.1;
      const spanY = effAreolaR * mix(0.94, 1, 1 - spec.male) * 3.1;

      const writeVert = (
        vi: number,
        px: number,
        py: number,
        pz: number,
        uAr: number,
        vAr: number,
        papF: number,
        open: number,
        arFlush: number,
        crinkle: number,
      ) => {
        const v3 = 3 * vi;
        const v4 = 4 * vi;
        pos[v3] = px;
        pos[v3 + 1] = py;
        pos[v3 + 2] = pz;
        // Approximate canonical template coordinate for continuous triplanar tint/micro sampling.
        const dx = px - cx;
        const dy = py - cy;
        const dz = pz - cz;
        rest[v4] = tplX + dx * U[0] + dy * U[1] + dz * U[2];
        rest[v4 + 1] = tplY + dx * V[0] + dy * V[1] + dz * V[2];
        rest[v4 + 2] = 0.145 + dx * N[0] + dy * N[1] + dz * N[2];
        rest[v4 + 3] = 0;
        anat[v4] = uAr;
        anat[v4 + 1] = vAr;
        anat[v4 + 2] = papF;
        anat[v4 + 3] = open;
        anat2[v4] = arFlush;
        anat2[v4 + 1] = crinkle;
        anat2[v4 + 2] = bust;
        anat2[v4 + 3] = erect;
      };

      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const detail = Math.min(1, hScale / 0.0038);

      // C2-smooth 2D Cartesian cobblestone crown lobules (evaluated in tangent plane (nx, ny)
      // so the apex pole (0, 0) has ZERO radial star-pinch and ZERO axis-aligned cross crease).
      const crownRelief = (nx: number, ny: number): { dz: number; crev: number } => {
        const rx = nx * cosR - ny * sinR;
        const ry = nx * sinR + ny * cosR;
        // 6 asymmetrical soft epidermal mounds with organic varied radii across the rounded crown.
        const l1 = Math.exp(-(((rx - 0.23) ** 2 + (ry - 0.19) ** 2) / 0.15));
        const l2 = Math.exp(-(((rx + 0.25) ** 2 + (ry - 0.11) ** 2) / 0.14));
        const l3 = Math.exp(-(((rx - 0.04) ** 2 + (ry + 0.27) ** 2) / 0.16));
        const l4 = Math.exp(-(((rx + 0.21) ** 2 + (ry + 0.21) ** 2) / 0.12));
        const l5 = Math.exp(-(((rx - 0.29) ** 2 + (ry + 0.07) ** 2) / 0.125));
        const l6 = Math.exp(-(((rx + 0.04) ** 2 + (ry - 0.03) ** 2) / 0.11));
        const mounds = 0.24 * (l1 + l2 + l3 + l4 + l5) + 0.18 * l6;
        const cobble = (mounds - 0.34) * 0.00021 * lobuleStrength * detail;
        // One subtle off-center curved lactiferous dimple (no perpendicular crossing lines).
        const c1 =
          Math.exp(-(((ry - 0.06 - 0.18 * rx * rx + 0.11 * rx) / 0.11) ** 2)) *
          Math.exp(-((rx + 0.05) ** 2) / 0.16);
        const valley = Math.max(0, 0.36 - mounds) * 1.4;
        const crev = clamp(Math.max(c1 * 0.8, valley * 0.65), 0, 1);
        const duct = -c1 * 0.000055 * lobuleStrength * detail;
        return { dz: cobble + duct, crev };
      };

      const skirtDepth = isInvertedRest ? 0.00055 : Math.min(0.00074, 0.00027 + 0.08 * hScale);

      // Precompute ring radii and a strictly decreasing UV radius sequence so the skirt join
      // matches skin.ts areola-chart UVs 1:1 while neck-pinch/shoulder-flare never reverse UV winding.
      const ringR = new Float64Array(RINGS);
      const uvRingR = new Float64Array(RINGS);
      // A slight, individually rotated oval through the whole section. Carry
      // it into the atlas as well so the markings meet at the buried skirt.
      const oval = new Float64Array(SEGS);
      for (let k = 0; k < SEGS; k++) {
        oval[k] = 1 + (0.034 - 0.012 * erect) * Math.cos(2 * NIPPLE_PHI[k]! + rot);
      }
      for (let r = 0; r < RINGS; r++) {
        const s = r / (RINGS - 1);
        const neck = Math.exp(-(((s - 0.34) / 0.15) ** 2));
        const skirtFlare = 1 - smooth(0.04, 0.44, s);
        const shoulder = Math.exp(-(((s - 0.625) / 0.16) ** 2));
        const radN =
          section(profile.radial, s) *
          (1 - neckPinch * neck + collarFlare * skirtFlare + tipFlare * shoulder);
        ringR[r] = radScale * radN;
      }
      uvRingR[0] = ringR[0]!;
      for (let r = 1; r < RINGS; r++) {
        uvRingR[r] = Math.min(uvRingR[r - 1]! * 0.997, ringR[r]!);
      }

      for (let r = 0; r < RINGS; r++) {
        const s = r / (RINGS - 1);
        const radius = ringR[r]!;
        const uvR = uvRingR[r]!;
        // For inverted rest: flush soft lip following the skin into the recessed central pit
        // with zero sharp boolean intersection ring and tip flush with the dimple floor (0.08 mm).
        const shoulderZ = isInvertedRest
          ? 0.00014 * smooth(0.08, 0.32, s) - 0.00004 * smooth(0.38, 0.94, s)
          : hScale * section(profile.axial, s);
        // The buried skirt reaches the skin nearly tangent, before the
        // rising meridian turns into the shaft. Never expose a cut rim.
        const zLocal = shoulderZ - skirtDepth * Math.max(0, 1 - s / 0.145) ** 3;
        const papF = smooth(0.08, 0.48, s);
        // Start open = 1.0 at the skirt junction (matching skinMaterial's openness with zero seam step),
        // dipping smoothly inside the basal sulcus only where collar geometry overhangs.
        const collarDip =
          profile.collar > 0.2 ? 0.04 : clamp(0.14 + Math.max(0, -profile.collar) * 0.2, 0.04, 0.3);
        const open = isInvertedRest
          ? mix(0.98, 0.34, smooth(0.28, 0.96, s))
          : 1 - collarDip * Math.exp(-(((s - 0.3) / 0.15) ** 2)) * smooth(0.06, 0.22, s);
        // Fade shaft radial lobules smoothly to 0 well before the crown so no polar spokes form.
        const lobuleEnv =
          smooth(0.16, 0.48, s) *
          (1 - smooth(0.62, 0.86, s)) *
          (0.38 + 0.22 * detail) *
          lobuleStrength;
        const crownEnv = smooth(0.56, 0.84, s);
        const stalkFissureEnv =
          smooth(0.24, 0.54, s) *
          (1 - smooth(0.66, 0.88, s)) *
          (0.28 + 0.34 * erect) *
          lobuleStrength;
        const crinkleVal = clamp(cold + 0.45 * erect, 0, 1);
        const tiltOffU = tiltU * Math.max(0, zLocal);
        const tiltOffV = tiltV * Math.max(0, zLocal);
        const rowBase = base + r * SEGS;
        for (let k = 0; k < SEGS; k++) {
          const phi = NIPPLE_PHI[k]!;
          const cp = NIPPLE_COS[k]!;
          const sp = NIPPLE_SIN[k]!;

          // Organic shaft contour variation fades smoothly at buried base and before the crown.
          const lobule =
            1 +
            (0.036 * Math.cos(phi * 3 + rot) +
              0.024 * Math.sin(phi * 5 - rot * 1.3) +
              0.014 * Math.cos(phi * 7 + rot * 0.7)) *
              lobuleEnv -
            0.015 * Math.abs(Math.sin(phi * 4 + rot * 0.8 + s * 2.8)) * stalkFissureEnv;
          const localR = radius * oval[k]! * lobule;

          const nx = (localR / Math.max(1e-4, radScale)) * cp;
          const ny = (localR / Math.max(1e-4, radScale)) * sp;
          let tipZMod = 0;
          let crevMask = 0;
          if (isInvertedRest) {
            // Subtle organic transverse umbilical cleft inside the recessed pit,
            // bounded strictly above the analytic dimple surface (zero surface re-crossing).
            const rx = nx * cosR - ny * sinR;
            const ry = nx * sinR + ny * cosR;
            const cleft = Math.exp(-((ry / 0.22) ** 2)) * Math.exp(-(rx * rx) / 0.42);
            tipZMod = -0.00008 * cleft * smooth(0.42, 0.94, s);
            crevMask = cleft * smooth(0.42, 0.94, s);
          } else if (crownEnv > 0) {
            const cr = crownRelief(nx, ny);
            tipZMod = cr.dz * crownEnv;
            crevMask = cr.crev * crownEnv;
          }

          const offU = localR * cp + tiltOffU;
          const offV = localR * sp + tiltOffV;
          // Seat the skirt on the fitted skin, including its second-order curvature,
          // contracted dome, inversion dimple, and peri-umbilical rolled lip (matching surface.ts 1:1).
          const metricR2 = (offU ** 2 + (offV / aspect) ** 2) / breadth ** 2;
          const metricR = Math.sqrt(metricR2);
          const x = metricR2 / domeWidth2;
          const margin = 1 - smooth(0.16, 1.3, metricR2 / (effAreolaR * effAreolaR));
          const dome = areolaDomeLift * (mix((1 + 0.36 * x) * Math.exp(-x), margin, 0.3) - 1);
          const q = metricR2 / (collarRadius * collarRadius);
          const collar = collarLift * q * Math.exp(1 - q);
          const dimple = invertDip * Math.expm1(-metricR2 / 0.0052 ** 2);
          const lip =
            invertDip > 0.0001
              ? 0.22 * invertDip * Math.exp(-(((metricR - 0.0064) / 0.003) ** 2))
              : 0;
          const bend = 0.5 * (kuu * offU ** 2 + 2 * kuv * offU * offV + kvv * offV ** 2);
          const baseDrop = clamp(bend, -0.4 * localR, 0.85 * localR);
          const follow = isInvertedRest ? 1 : 1 - smooth(0.24, 0.84, s);
          const offN = zLocal + tipZMod + follow * (dome + collar + lip - dimple - baseDrop);

          backDepth = Math.max(backDepth, 0.0013 - offN);

          const px = cx + offU * U[0] + offV * V[0] + offN * N[0];
          const py = cy + offU * U[1] + offV * V[1] + offN * N[1];
          const pz = cz + offU * U[2] + offV * V[2] + offN * N[2];

          // Exact skin.ts areola chart coordinates with strictly monotone radial UV decrease to apex
          // (same plane, aspect, mirror & atlasAngle as skin.ts, zero winding reversal on wide areolas).
          const nxSkin = (side * uvR * oval[k]! * cp) / (breadth * spanX);
          const nySkin = (uvR * oval[k]! * sp) / (breadth * aspect * spanY);
          const ru = nxSkin * cosA - nySkin * sinA;
          const rv = nxSkin * sinA + nySkin * cosA;

          const creviceOpen = open * (1 - 0.14 * crevMask);
          writeVert(
            rowBase + k,
            px,
            py,
            pz,
            0.5 + ru,
            0.5 + rv,
            papF,
            creviceOpen,
            arousal,
            crinkleVal,
          );
        }
      }

      // Close behind the deepest point of the curved skirt.
      const backCap = base + RINGS * SEGS;
      writeVert(
        backCap,
        cx - backDepth * N[0],
        cy - backDepth * N[1],
        cz - backDepth * N[2],
        0.5,
        0.5,
        0,
        0.35,
        arousal,
        0,
      );

      // Distal central apex cap evaluated on the exact same C2 Cartesian crown surface
      // (and same cleft + skin lip offset for recessed inverted profiles, zero discontinuity).
      const tipCap = backCap + 1;
      const tipCenter = isInvertedRest ? { dz: -0.00008, crev: 1 } : crownRelief(0, 0);
      const lip0 =
        isInvertedRest && invertDip > 0.0001
          ? 0.22 * invertDip * Math.exp(-((-0.0064 / 0.003) ** 2))
          : 0;
      const tipZ = isInvertedRest ? 0.0001 + tipCenter.dz + lip0 : hScale + tipCenter.dz;
      const tipU = tiltU * Math.max(0, tipZ);
      const tipV = tiltV * Math.max(0, tipZ);
      writeVert(
        tipCap,
        cx + tipU * U[0] + tipV * V[0] + tipZ * N[0],
        cy + tipU * U[1] + tipV * V[1] + tipZ * N[1],
        cz + tipU * U[2] + tipV * V[2] + tipZ * N[2],
        0.5,
        0.5,
        1,
        isInvertedRest ? 0.2 : 0.96 * (1 - 0.14 * tipCenter.crev),
        arousal,
        clamp(cold + 0.45 * erect, 0, 1),
      );
    });

    posAttr.needsUpdate = true;
    restAttr.needsUpdate = true;
    anatAttr.needsUpdate = true;
    anat2Attr.needsUpdate = true;
    geometry.computeVertexNormals();
    const normArr = geometry.getAttribute("normal").array as Float32Array;
    computeMeshTangents(pos, anat, 4, 0, normArr, idx, tangent, undefined, tangentScratch);
    tangentAttr.needsUpdate = true;
  };

  update(initialState);

  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;

  const dark = new THREE.MeshBasicNodeMaterial();
  const caster = new THREE.Mesh(casterGeo, dark);
  caster.castShadow = true;
  caster.frustumCulled = false;

  return { shown, caster, update };
}
