import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Fitter } from "../body/fit.ts";
import { areaNormals, type BodyModel, mix } from "../body/model.ts";
import { sampleMotion } from "../body/motion.ts";
import { bodyVolume, compose } from "../body/person.ts";
import { correctiveOffset, Poser } from "../body/pose.ts";
import { growPubic } from "../body/pubic.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { PelvicFrame, pelvicAnchors } from "../sim/pelvic.ts";
import { fakeRenderer, shippedModel, specOf } from "../testing.ts";
import {
  createMalePelvis,
  evalSpine,
  measureFemalePelvis,
  type PelvisRig,
  SCROT_RINGS,
  SCROT_SEGS,
  SHAFT_RINGS,
  SHAFT_SEGS,
} from "./anatomy.ts";
import { bodyBoundsBoxes, geometryBounds } from "./figure.ts";
import {
  anchorOnSurface,
  areolaMetric,
  attachmentFrame,
  chestMuscleOffset,
  createNipples,
  limitVertex,
  NIPPLE_RINGS,
  NIPPLE_SEGS,
  nippleStateMetrics,
} from "./nipples.ts";
import { tsl } from "./nodes.ts";
import { clampFloorRise, clearRayIntervals, Orbit, rayBoxExit, rayBoxInterval } from "./orbit.ts";
import { hairMeshes } from "./strands.ts";
import { Studio } from "./studio.ts";
import { buildMeshTopology, type MeshTopology, refineTopology } from "./surface.ts";
import { createFemalePelvis, VULVA_GRID, VULVA_UV_SCALE, vulvaBed } from "./vulva.ts";

let model: BodyModel;
let femaleSkin: Float32Array;
let maleSkin: Float32Array;
let plumpFemaleSkin: Float32Array;
let topology: MeshTopology;
let refinedTemplate: Float32Array;

function posedSkin(m: BodyModel, spec: FigureSpec): Float32Array {
  const fitter = new Fitter(m);
  const poser = new Poser(m);
  const c = compose(spec);
  const mean = new Float64Array(m.k);
  mean[m.skeletal + 1] = mix(1.3, -1.2, spec.male);
  const free = new Float64Array(m.k).fill(1);
  const body = atOnce(
    fitter.fit(
      {
        height: [spec.height / 100, 0.0005],
        volume: [bodyVolume(spec.weight, c.fatPercent), 0.0002],
        waist: [c.waist / 100, 0.014],
        hips: [c.hips / 100, 0.018],
        chest: [c.chest / 100, 0.025],
      },
      mean,
      free,
    ),
  );
  const joints = poser.joints(body.z);
  const skin3 = poser.standing(body.P, joints)(body.P);
  const floor = fitter.floor(skin3);
  const out = new Float32Array(4 * m.n);
  for (let v = 0; v < m.n; v++) {
    out[4 * v] = skin3[3 * v]!;
    out[4 * v + 1] = skin3[3 * v + 1]! - floor;
    out[4 * v + 2] = skin3[3 * v + 2]!;
  }
  return out;
}

function signedVolume(geo: THREE.BufferGeometry): number {
  const p = geo.getAttribute("position").array;
  const idx = geo.getIndex()?.array;
  if (!idx) return 0;
  let vol = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = 3 * idx[i]!;
    const b = 3 * idx[i + 1]!;
    const c = 3 * idx[i + 2]!;
    const ax = p[a]!;
    const ay = p[a + 1]!;
    const az = p[a + 2]!;
    const bx = p[b]!;
    const by = p[b + 1]!;
    const bz = p[b + 2]!;
    const cx = p[c]!;
    const cy = p[c + 1]!;
    const cz = p[c + 2]!;
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return vol;
}

function minTriangleArea(geo: THREE.BufferGeometry): number {
  const p = geo.getAttribute("position").array;
  const idx = geo.getIndex()?.array;
  if (!idx) return 0;
  let minArea = Infinity;
  for (let i = 0; i < idx.length; i += 3) {
    const a = 3 * idx[i]!;
    const b = 3 * idx[i + 1]!;
    const c = 3 * idx[i + 2]!;
    const e1x = p[b]! - p[a]!;
    const e1y = p[b + 1]! - p[a + 1]!;
    const e1z = p[b + 2]! - p[a + 2]!;
    const e2x = p[c]! - p[a]!;
    const e2y = p[c + 1]! - p[a + 1]!;
    const e2z = p[c + 2]! - p[a + 2]!;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const area = 0.5 * Math.hypot(cx, cy, cz);
    if (area < minArea) minArea = area;
  }
  return minArea;
}

function allFinite(geo: THREE.BufferGeometry): boolean {
  const p = geo.getAttribute("position").array;
  for (let i = 0; i < p.length; i++) {
    if (!Number.isFinite(p[i]!)) return false;
  }
  return true;
}

function zSpan(geo: THREE.BufferGeometry): number {
  const p = geo.getAttribute("position").array;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 2; i < p.length; i += 3) {
    const z = p[i]!;
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  return hi - lo;
}

function yMin(geo: THREE.BufferGeometry): number {
  const p = geo.getAttribute("position").array;
  let lo = Infinity;
  for (let i = 1; i < p.length; i += 3) {
    if (p[i]! < lo) lo = p[i]!;
  }
  return lo;
}

/** Exact Möller-Trumbore segment-triangle intersection test (open interior (0, 1)). */
function segmentHitsTriangle(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  v0: readonly [number, number, number],
  v1: readonly [number, number, number],
  v2: readonly [number, number, number],
): boolean {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  const e1x = v1[0] - v0[0];
  const e1y = v1[1] - v0[1];
  const e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0];
  const e2y = v2[1] - v0[1];
  const e2z = v2[2] - v0[2];
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-14) return false;
  const inv = 1 / det;
  const sx = p0[0] - v0[0];
  const sy = p0[1] - v0[1];
  const sz = p0[2] - v0[2];
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 1e-5 && t < 1 - 1e-5;
}

/** Before fitting the recess, the axis must still meet the supported strip
 * of both body meshes. No faces may be missing through flexion or squeeze. */
function assertAxisRegistration(pos: Float32Array, idx: Uint32Array, m: THREE.Matrix4): void {
  const scratch = new THREE.Vector3();
  const point = (i: number) =>
    scratch
      .fromArray(pos, 3 * i)
      .applyMatrix4(m)
      .toArray();
  let hits = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const i = idx[t]!;
    if (
      Math.abs(refinedTemplate[3 * i]!) > 0.04 ||
      Math.abs(refinedTemplate[3 * i + 1]! - 0.77) > 0.055
    )
      continue;
    const j = idx[t + 1]!,
      k = idx[t + 2]!;
    const a = point(i),
      b = point(j),
      c = point(k);
    if (!segmentHitsTriangle([0, -1, 0], [0, 1, 0], a, b, c)) continue;
    for (const v of [i, j, k]) expect(Math.abs(refinedTemplate[3 * v]!)).toBeLessThan(0.022);
    hits++;
  }
  expect(hits).toBeGreaterThan(0);
}

/** Verifies every triangle (body and caps) has continuous UVs and strictly positive UV area. */
function assertContinuousUVs(geo: THREE.BufferGeometry): void {
  const uv = geo.getAttribute("uv").array as Float32Array;
  const idx = geo.getIndex()!.array;
  let maxStep = 0;
  let minDet = Infinity;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!;
    const b = idx[i + 1]!;
    const c = idx[i + 2]!;
    const ua = uv[2 * a]!;
    const va = uv[2 * a + 1]!;
    const ub = uv[2 * b]!;
    const vb = uv[2 * b + 1]!;
    const uc = uv[2 * c]!;
    const vc = uv[2 * c + 1]!;
    const step = Math.max(Math.abs(ua - ub), Math.abs(ub - uc), Math.abs(uc - ua));
    const det = Math.abs((ub - ua) * (vc - va) - (uc - ua) * (vb - va));
    if (!Number.isFinite(step) || !Number.isFinite(det)) {
      throw new Error(`Non-finite UV metric on triangle ${i / 3}`);
    }
    if (step > maxStep) maxStep = step;
    if (det < minDet) minDet = det;
  }
  expect(maxStep).toBeLessThan(0.25);
  expect(minDet).toBeGreaterThan(1e-6);
}

/** Tests whether two 3D triangles share no vertices and intersect along any edge. */
function trianglesIntersect(
  p: Float32Array,
  t1: readonly [number, number, number],
  t2: readonly [number, number, number],
): boolean {
  const pt = (vi: number): [number, number, number] => [p[3 * vi]!, p[3 * vi + 1]!, p[3 * vi + 2]!];
  const a0 = pt(t1[0]);
  const a1 = pt(t1[1]);
  const a2 = pt(t1[2]);
  const b0 = pt(t2[0]);
  const b1 = pt(t2[1]);
  const b2 = pt(t2[2]);
  // This runs for hundreds of thousands of candidate pairs on a refined
  // fold. Test all six edges without allocating a list per triangle.
  return (
    segmentHitsTriangle(a0, a1, b0, b1, b2) ||
    segmentHitsTriangle(a1, a2, b0, b1, b2) ||
    segmentHitsTriangle(a2, a0, b0, b1, b2) ||
    segmentHitsTriangle(b0, b1, a0, a1, a2) ||
    segmentHitsTriangle(b1, b2, a0, a1, a2) ||
    segmentHitsTriangle(b2, b0, a0, a1, a2)
  );
}

/** Test nonadjacent strips by X sweep and exact intersection. Folded sections
 * can also turn back on themselves within the same row or the next. */
function assertNoStripIntersections(
  geo: THREE.BufferGeometry,
  triOffset: number,
  rings: number,
  segs: number,
  folded = false,
): void {
  const p = geo.getAttribute("position").array as Float32Array;
  const idx = geo.getIndex()!.array;
  // Project along the depth of a recessed section for pruning only. A long
  // return wall would otherwise overlap hundreds of unrelated row bounds.
  const along = (i: number) => p[i + 2]! + (folded ? 0.42 * p[i + 1]! : 0);
  const stripTris = segs * 2;
  const strips = rings - 1;
  const totalTris = strips * stripTris;

  const tMinX = new Float32Array(totalTris);
  const tMaxX = new Float32Array(totalTris);
  const tMinY = new Float32Array(totalTris);
  const tMaxY = new Float32Array(totalTris);
  const tMinZ = new Float32Array(totalTris);
  const tMaxZ = new Float32Array(totalTris);
  const tOrder = new Uint32Array(totalTris);

  const sMinX = new Float32Array(strips);
  const sMaxX = new Float32Array(strips);
  const sMinY = new Float32Array(strips);
  const sMaxY = new Float32Array(strips);
  const sMinZ = new Float32Array(strips);
  const sMaxZ = new Float32Array(strips);

  for (let r = 0; r < strips; r++) {
    let bx0 = Infinity;
    let bx1 = -Infinity;
    let by0 = Infinity;
    let by1 = -Infinity;
    let bz0 = Infinity;
    let bz1 = -Infinity;
    const baseLocal = r * stripTris;
    for (let t = 0; t < stripTris; t++) {
      const local = baseLocal + t;
      const i3 = (triOffset + local) * 3;
      const a = 3 * idx[i3]!;
      const b = 3 * idx[i3 + 1]!;
      const c = 3 * idx[i3 + 2]!;
      const x0 = Math.min(p[a]!, p[b]!, p[c]!);
      const x1 = Math.max(p[a]!, p[b]!, p[c]!);
      const y0 = Math.min(p[a + 1]!, p[b + 1]!, p[c + 1]!);
      const y1 = Math.max(p[a + 1]!, p[b + 1]!, p[c + 1]!);
      const z0 = Math.min(along(a), along(b), along(c));
      const z1 = Math.max(along(a), along(b), along(c));
      tMinX[local] = x0;
      tMaxX[local] = x1;
      tMinY[local] = y0;
      tMaxY[local] = y1;
      tMinZ[local] = z0;
      tMaxZ[local] = z1;
      // The order along X barely changes from one row to the next,
      // including where the margins fold back over themselves.
      tOrder[local] = r ? tOrder[local - stripTris]! + stripTris : local;
      if (x0 < bx0) bx0 = x0;
      if (x1 > bx1) bx1 = x1;
      if (y0 < by0) by0 = y0;
      if (y1 > by1) by1 = y1;
      if (z0 < bz0) bz0 = z0;
      if (z1 > bz1) bz1 = z1;
    }
    sMinX[r] = bx0;
    sMaxX[r] = bx1;
    sMinY[r] = by0;
    sMaxY[r] = by1;
    sMinZ[r] = bz0;
    sMaxZ[r] = bz1;
    // Restore the exact order for this row.
    for (let t = 1; t < stripTris; t++) {
      const key = tOrder[baseLocal + t]!;
      const keyX = tMinX[key]!;
      let j = t - 1;
      while (j >= 0 && tMinX[tOrder[baseLocal + j]!]! > keyX) {
        tOrder[baseLocal + j + 1] = tOrder[baseLocal + j]!;
        j--;
      }
      tOrder[baseLocal + j + 1] = key;
    }
  }

  for (let r1 = 0; r1 < strips; r1++) {
    const r1x0 = sMinX[r1]!;
    const r1x1 = sMaxX[r1]!;
    const r1y0 = sMinY[r1]!;
    const r1y1 = sMaxY[r1]!;
    const r1z0 = sMinZ[r1]!;
    const r1z1 = sMaxZ[r1]!;
    const base1 = r1 * stripTris;
    for (let r2 = folded ? r1 : r1 + 2; r2 < strips; r2++) {
      if (
        r1x1 < sMinX[r2]! ||
        sMaxX[r2]! < r1x0 ||
        r1y1 < sMinY[r2]! ||
        sMaxY[r2]! < r1y0 ||
        r1z1 < sMinZ[r2]! ||
        sMaxZ[r2]! < r1z0
      ) {
        continue;
      }
      const base2 = r2 * stripTris;
      const r2y0 = sMinY[r2]!;
      const r2y1 = sMaxY[r2]!;
      const r2z0 = sMinZ[r2]!;
      const r2z1 = sMaxZ[r2]!;
      let jStart = 0;
      for (let t1 = 0; t1 < stripTris; t1++) {
        const l1 = tOrder[base1 + t1]!;
        const aMinX = tMinX[l1]!;
        const aMaxX = tMaxX[l1]!;
        const aMinY = tMinY[l1]!;
        const aMaxY = tMaxY[l1]!;
        const aMinZ = tMinZ[l1]!;
        const aMaxZ = tMaxZ[l1]!;
        while (jStart < stripTris && tMaxX[tOrder[base2 + jStart]!]! < aMinX) jStart++;
        if (aMaxY < r2y0 || r2y1 < aMinY || aMaxZ < r2z0 || r2z1 < aMinZ) continue;
        const i1 = (triOffset + l1) * 3;
        const tri1: [number, number, number] = [idx[i1]!, idx[i1 + 1]!, idx[i1 + 2]!];
        for (let t2 = r1 === r2 ? t1 + 1 : jStart; t2 < stripTris; t2++) {
          const l2 = tOrder[base2 + t2]!;
          if (tMinX[l2]! > aMaxX) break;
          if (
            tMaxX[l2]! < aMinX ||
            aMaxY < tMinY[l2]! ||
            tMaxY[l2]! < aMinY ||
            aMaxZ < tMinZ[l2]! ||
            tMaxZ[l2]! < aMinZ
          ) {
            continue;
          }
          if (r2 - r1 <= 1) {
            // Adjacent cells share an edge or a corner, including at the seam.
            const distance = Math.abs(((l1 - base1) >> 1) - ((l2 - base2) >> 1));
            if (distance <= 1 || distance === segs - 1) continue;
          }
          const i2 = (triOffset + l2) * 3;
          if (trianglesIntersect(p, tri1, [idx[i2]!, idx[i2 + 1]!, idx[i2 + 2]!])) {
            throw new Error(`Intersecting strips ${r1} and ${r2}, triangles ${l1} and ${l2}`);
          }
        }
      }
    }
  }
}

/** Finds the exact production adaptive fineIndex skin position matching template `(tx, ty)` with `z >= 0.08`. */
function exactRefinedSurfacePoint(
  skin: Float32Array,
  tx: number,
  ty: number,
): [number, number, number] {
  const refinedSkin = refineTopology(topology, skin, 4);
  const idx = topology.fineIndex;
  let bestZ = -Infinity;
  let bestPos: [number, number, number] = [0, 0, 0];
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t]!;
    const i1 = idx[t + 1]!;
    const i2 = idx[t + 2]!;
    const zAvg =
      (refinedTemplate[3 * i0 + 2]! + refinedTemplate[3 * i1 + 2]! + refinedTemplate[3 * i2 + 2]!) /
      3;
    if (zAvg < 0.08) continue;
    const ax = refinedTemplate[3 * i0]!;
    const ay = refinedTemplate[3 * i0 + 1]!;
    if (Math.abs(ax - tx) > 0.03 || Math.abs(ay - ty) > 0.03) continue;
    const bx = refinedTemplate[3 * i1]!;
    const by = refinedTemplate[3 * i1 + 1]!;
    const cx = refinedTemplate[3 * i2]!;
    const cy = refinedTemplate[3 * i2 + 1]!;
    const den = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(den) < 1e-16) continue;
    const w1 = ((tx - ax) * (cy - ay) - (cx - ax) * (ty - ay)) / den;
    const w2 = ((bx - ax) * (ty - ay) - (tx - ax) * (by - ay)) / den;
    const w0 = 1 - w1 - w2;
    if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6 && zAvg > bestZ) {
      bestZ = zAvg;
      bestPos = [
        w0 * refinedSkin[3 * i0]! + w1 * refinedSkin[3 * i1]! + w2 * refinedSkin[3 * i2]!,
        w0 * refinedSkin[3 * i0 + 1]! +
          w1 * refinedSkin[3 * i1 + 1]! +
          w2 * refinedSkin[3 * i2 + 1]!,
        w0 * refinedSkin[3 * i0 + 2]! +
          w1 * refinedSkin[3 * i1 + 2]! +
          w2 * refinedSkin[3 * i2 + 2]!,
      ];
    }
  }
  return bestPos;
}

beforeAll(() => {
  model = shippedModel();
  femaleSkin = posedSkin(model, specOf({ gender: "female", height: "168cm", weight: "60kg" }));
  plumpFemaleSkin = posedSkin(
    model,
    specOf({ gender: "female", age: "45", height: "160cm", weight: "95kg", build: "plump" }),
  );
  maleSkin = posedSkin(model, specOf({ gender: "male", height: "184cm", weight: "84kg" }));
  topology = atOnce(buildMeshTopology(model.skinQuads, model.skinCount, model.template));
  refinedTemplate = refineTopology(topology, model.template, 3);
});

describe("high-poly intimate anatomy meshes", () => {
  it("keeps the shadow mesh closed and follows the hip creases within half a millimetre", () => {
    const { coarseIndex: index, finalCount } = topology;
    const unmatched = new Set<number>();
    // At full depth the crease runs from (24, 768) towards (118, 923)
    // in template mm. A straight edge across it can block light that
    // should reach the bottom, even if both endpoints lie on the skin.
    const across = (p: number) =>
      Math.abs(refinedTemplate[p]!) * 1000 -
      24 -
      ((refinedTemplate[p + 1]! * 1000 - 768) * 94) / 155;
    const depth = (x: number) => 2.8 * Math.exp(-((x / 8.5) ** 2));
    let worst = 0;
    for (let k = 0; k < index.length; k++) {
      const a = index[k]!;
      const b = index[k % 3 === 2 ? k - 2 : k + 1]!;
      if (!unmatched.delete(b * finalCount + a)) unmatched.add(a * finalCount + b);
      const y = (refinedTemplate[3 * a + 1]! + refinedTemplate[3 * b + 1]!) / 2;
      if (y < 0.79 || y > 0.88) continue;
      if (Math.min(refinedTemplate[3 * a + 2]!, refinedTemplate[3 * b + 2]!) < 0.095) continue;
      const left = across(3 * a);
      const right = across(3 * b);
      worst = Math.max(worst, depth((left + right) / 2) - (depth(left) + depth(right)) / 2);
    }
    expect(unmatched.size).toBe(0);
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(0.5);
  });

  it.each([
    ["lower folds", 90, 145, 32, 1600, "relaxed pendulous breasts", "square butt"],
    ["lower folds", 28, 168, 60, 10_000, "bell-shaped breasts", "round butt"],
    ["lower folds", 31, 149, 121, 1587, "conical breasts", "round butt"],
    ["axillary fold", 90, 145, 32, 1600, "athletic breasts", "saggy drooping butt"],
    ["axillary fold", 90, 155, 95, 1600, "side-set breasts", "athletic butt"],
    ["axillary fold", 90, 165, 145, 80, "east-west breasts", "pear-shaped butt"],
  ] as const)(
    "keeps the refined %s separated at age %i, %i cm, %i kg",
    (region, age, height, weight, breast, breasts, ass) => {
      const engine = new Engine(model);
      const idx = topology.fineIndex;
      const spec = specOf({ breasts, ass });
      spec.intimate.breasts.asymmetry = 0.018;
      const shape = atOnce(engine.build({ ...spec, age, height, weight, breast }));
      const skin = refineTopology(topology, shape.skin, 4);

      // An upright volume cage can still fold the finer skin back through
      // itself. Compare non-neighbouring triangles in overlapping 2 mm bins.
      const bins = new Map<number, number[]>();
      const bounds: number[] = [];
      let lower = 0;
      let medial = 0;
      let axillary = 0;
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t]!,
          b = idx[t + 1]!,
          c = idx[t + 2]!;
        const x = Math.abs(refinedTemplate[3 * a]!);
        const y = refinedTemplate[3 * a + 1]!;
        const z = refinedTemplate[3 * a + 2]!;
        if (region === "axillary fold") {
          if (x < 0.145 || x > 0.235 || y < 1.235 || y > 1.38 || z <= 0 || z > 0.09) continue;
          axillary++;
        } else if (
          z > 0.04 &&
          ((x < 0.16 && y > 1.05 && y < 1.15) ||
            (breast >= 5000 && x < 0.1 && y >= 1.15 && y < 1.36))
        )
          lower++;
        else if (x < 0.04 && y > 0.68 && y < 0.795 && z < -0.02) medial++;
        else continue;
        const range = (d: number) => {
          const u = skin[3 * a + d]!,
            v = skin[3 * b + d]!,
            w = skin[3 * c + d]!;
          return [Math.min(u, v, w), Math.max(u, v, w)] as const;
        };
        const [x0, x1] = range(0);
        const [y0, y1] = range(1);
        const [z0, z1] = range(2);
        const face = [a, b, c] as const;
        const entry = bounds.length;
        bounds.push(t, x0, x1, y0, y1, z0, z1, -1);
        for (let i = Math.floor(x0 * 500); i <= x1 * 500; i++)
          for (let j = Math.floor(y0 * 500); j <= y1 * 500; j++)
            for (let k = Math.floor(z0 * 500); k <= z1 * 500; k++) {
              const key = (i * 2048 + j) * 2048 + k;
              const bucket = bins.get(key);
              if (!bucket) {
                bins.set(key, [entry]);
                continue;
              }
              for (const p of bucket) {
                // A triangle pair can share many bins. Test it once even
                // when a heavy fold stretches across several of them.
                if (bounds[p + 7] === t) continue;
                bounds[p + 7] = t;
                if (
                  bounds[p + 1]! > x1 ||
                  bounds[p + 2]! < x0 ||
                  bounds[p + 3]! > y1 ||
                  bounds[p + 4]! < y0 ||
                  bounds[p + 5]! > z1 ||
                  bounds[p + 6]! < z0
                )
                  continue;
                const u = bounds[p]!;
                const d = idx[u]!,
                  e = idx[u + 1]!,
                  f = idx[u + 2]!;
                if (face.includes(d) || face.includes(e) || face.includes(f)) continue;
                if (trianglesIntersect(skin, face, [d, e, f])) {
                  throw new Error(`Skin intersection at ${t / 3} and ${u / 3} for ${weight} kg`);
                }
              }
              bucket.push(entry);
            }
      }
      if (region === "axillary fold") expect(axillary).toBeGreaterThan(1000);
      else {
        expect(lower).toBeGreaterThan(1000);
        expect(medial).toBeGreaterThan(1000);
      }
    },
  );

  it("anchors chest nipples to the exact 2x refined surface with valid tangents and zero back-cap self-intersections", () => {
    const mat = new THREE.MeshBasicMaterial();
    const spec = specOf({
      gender: "female",
      age: "45",
      breasts: "EU 75C, inverted nipples",
      height: "160cm",
      weight: "95kg",
    });
    const shape = { nipple: [0.105, 1.24] as const, areolaRadius: 0.022, bust: 0.85 };

    // Anchor matches full-mesh 2x Catmull-Clark surface to sub-0.05 mm on both slim and plump fixtures.
    for (const skin of [femaleSkin, plumpFemaleSkin]) {
      for (const side of [1, -1] as const) {
        const anchor = anchorOnSurface(model, skin, side * shape.nipple[0], shape.nipple[1], 0.08);
        const exact = exactRefinedSurfacePoint(skin, side * shape.nipple[0], shape.nipple[1]);
        const err = Math.hypot(
          anchor.pos[0] - exact[0],
          anchor.pos[1] - exact[1],
          anchor.pos[2] - exact[2],
        );
        expect(err).toBeLessThan(5e-5);
        expect(anchor.N[2]).toBeGreaterThan(0.5);
      }
    }

    const plumpAnchors = [
      anchorOnSurface(model, plumpFemaleSkin, shape.nipple[0], shape.nipple[1], 0.08),
      anchorOnSurface(model, plumpFemaleSkin, -shape.nipple[0], shape.nipple[1], 0.08),
    ] as const;
    const rig = createNipples(plumpAnchors, shape, spec, "relaxed", mat);
    const states: readonly FigureState[] = ["relaxed", "cold", "semi", "aroused"];
    for (const st of states) {
      rig.update(st);
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
    }

    // Verify inverted relaxed tip spokes never cross the embedded back cap.
    rig.update("relaxed");
    const pos = rig.shown.geometry.getAttribute("position").array as Float32Array;
    const tang = rig.shown.geometry.getAttribute("tangent").array as Float32Array;
    const norm = rig.shown.geometry.getAttribute("normal").array as Float32Array;
    const perNipple = NIPPLE_RINGS * NIPPLE_SEGS + 2;
    const pt = (vi: number): [number, number, number] => [
      pos[3 * vi]!,
      pos[3 * vi + 1]!,
      pos[3 * vi + 2]!,
    ];
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const base = sideIdx * perNipple;
      const backCap = base + NIPPLE_RINGS * NIPPLE_SEGS;
      const tipCap = backCap + 1;
      const lastRing = base + (NIPPLE_RINGS - 1) * NIPPLE_SEGS;
      const tipP = pt(tipCap);
      const backP = pt(backCap);
      for (let k = 0; k < NIPPLE_SEGS; k++) {
        const ringP = pt(lastRing + k);
        for (let j = 0; j < NIPPLE_SEGS; j++) {
          const jn = (j + 1) % NIPPLE_SEGS;
          expect(segmentHitsTriangle(ringP, tipP, backP, pt(base + jn), pt(base + j))).toBe(false);
        }
      }
    }

    // Left and right nipples carry orthonormal tangents with opposite mirror handedness.
    const leftSample = Math.floor(NIPPLE_RINGS * 0.55) * NIPPLE_SEGS;
    const rightSample = perNipple + Math.floor(NIPPLE_RINGS * 0.55) * NIPPLE_SEGS;
    expect(Math.abs(tang[4 * leftSample + 3]! + tang[4 * rightSample + 3]!)).toBe(0);
    for (const vi of [leftSample, rightSample]) {
      const tx = tang[4 * vi]!;
      const ty = tang[4 * vi + 1]!;
      const tz = tang[4 * vi + 2]!;
      const nx = norm[3 * vi]!;
      const ny = norm[3 * vi + 1]!;
      const nz = norm[3 * vi + 2]!;
      expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 4);
      expect(Math.abs(tx * nx + ty * ny + tz * nz)).toBeLessThan(1e-4);
    }

    expect(nippleStateMetrics(spec, 0.85, "relaxed").invertDip).toBeGreaterThan(0);
    expect(nippleStateMetrics(spec, 0.85, "aroused").invertDip).toBe(0);

    // Small areolas + large puffy nipples must preserve strictly positive UV area on every triangle.
    const smallArSpec = specOf({
      gender: "female",
      height: "182cm",
      weight: "83kg",
      breasts: "EU 75C, small areolas, large puffy nipples",
    });
    const smallArRig = createNipples(plumpAnchors, shape, smallArSpec, "relaxed", mat);
    for (const st of states) {
      smallArRig.update(st);
      const anatArr = smallArRig.shown.geometry.getAttribute("anat").array as Float32Array;
      const nipIdx = smallArRig.shown.geometry.getIndex()!.array;
      let minDet = Infinity;
      for (let i = 0; i < nipIdx.length; i += 3) {
        const a = nipIdx[i]!;
        const b = nipIdx[i + 1]!;
        const c = nipIdx[i + 2]!;
        const det = Math.abs(
          (anatArr[4 * b]! - anatArr[4 * a]!) * (anatArr[4 * c + 1]! - anatArr[4 * a + 1]!) -
            (anatArr[4 * c]! - anatArr[4 * a]!) * (anatArr[4 * b + 1]! - anatArr[4 * a + 1]!),
        );
        if (!Number.isFinite(det)) {
          throw new Error(`Non-finite nipple anat metric on triangle ${i / 3}`);
        }
        if (det < minDet) minDet = det;
      }
      expect(minDet).toBeGreaterThan(1e-7);
    }

    // Muscular male nipple attachment accounts for GPU chest muscle displacement so relaxed tips clear embossed skin.
    const engine = new Engine(model);
    const muscSpec = specOf(
      { height: "182cm", weight: "83kg", build: "very muscular", breasts: "classic nipples" },
      "male",
    );
    const muscShape = atOnce(engine.build(muscSpec));
    const muscAnchors = [
      anchorOnSurface(
        model,
        muscShape.skin,
        muscShape.nippleLeft[0],
        muscShape.nippleLeft[1],
        0.08,
        muscShape.traits,
      ),
      anchorOnSurface(
        model,
        muscShape.skin,
        muscShape.nippleRight[0],
        muscShape.nippleRight[1],
        0.08,
        muscShape.traits,
      ),
    ] as const;
    const muscRig = createNipples(muscAnchors, muscShape, muscSpec, "relaxed", mat);
    const mPos = muscRig.shown.geometry.getAttribute("position").array as Float32Array;
    const leftAnchor = muscAnchors[0];
    const leftTipIdx = NIPPLE_RINGS * NIPPLE_SEGS + 1;
    const tipDist =
      (mPos[3 * leftTipIdx]! - leftAnchor.pos[0]) * leftAnchor.N[0] +
      (mPos[3 * leftTipIdx + 1]! - leftAnchor.pos[1]) * leftAnchor.N[1] +
      (mPos[3 * leftTipIdx + 2]! - leftAnchor.pos[2]) * leftAnchor.N[2];
    const embossedSurfaceH =
      chestMuscleOffset(leftAnchor.tpl, 1 - muscSpec.male, leftAnchor.muscle) +
      nippleStateMetrics(muscSpec, muscShape.bust, "relaxed").areolaDomeLift;
    expect(leftAnchor.muscle).toBeGreaterThan(0.4);
    expect(tipDist).toBeGreaterThan(embossedSurfaceH + 0.0012);
  });

  it("keeps the moving attachment on the refined skin through local shear and bending", () => {
    const moved = femaleSkin.slice();
    for (let i = 0; i < moved.length; i += 4) {
      const x = femaleSkin[i]!,
        y = femaleSkin[i + 1]! - 1.24;
      moved[i]! += 0.09 * y;
      moved[i + 1]! += 0.011 * Math.sin(22 * x);
      moved[i + 2]! += 0.015 * Math.cos(32 * y + 7 * x);
    }
    for (const side of [1, -1] as const) {
      const x = side * 0.105,
        y = 1.24;
      const anchor = anchorOnSurface(model, femaleSkin, x, y);
      const frame = attachmentFrame(moved, anchor.stencil);
      const exact = exactRefinedSurfacePoint(moved, x, y);
      expect(
        Math.hypot(frame[12]! - exact[0], frame[13]! - exact[1], frame[14]! - exact[2]),
      ).toBeLessThan(1e-6);
      // The two derivative columns must represent one metre along each
      // tangent at rest. The GPU uses their live lengths to measure strain.
      const basis = (skin: Float32Array) => {
        const u = new THREE.Vector3(),
          v = new THREE.Vector3();
        const { stencil } = anchor;
        const origin = new THREE.Vector3().fromArray(skin, 4 * stencil[0]!);
        for (let i = 0; i < stencil.length; i += 4) {
          const d = new THREE.Vector3().fromArray(skin, 4 * stencil[i]!).sub(origin);
          u.addScaledVector(d, stencil[i + 2]!);
          v.addScaledVector(d, stencil[i + 3]!);
        }
        return [u, v] as const;
      };
      const [u, v] = basis(femaleSkin);
      expect(u.length()).toBeCloseTo(1, 5);
      expect(v.length()).toBeCloseTo(1, 5);
      expect(u.dot(v)).toBeCloseTo(0, 5);
      const [a, b] = basis(moved);
      expect(
        Math.abs(a.dot(b)) + Math.abs(a.length() - 1) + Math.abs(b.length() - 1),
      ).toBeGreaterThan(0.03);
    }
  });

  it("keeps papilla projection separate from areolar breadth, relief and inversion across states", () => {
    const original = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75C" });
    const shape = { nipple: [0.105, 1.24] as const, areolaRadius: 0.021, bust: 0.85 };
    const anchors = [
      anchorOnSurface(model, femaleSkin, 0.105, 1.24),
      anchorOnSurface(model, femaleSkin, -0.105, 1.24),
    ] as const;
    const mat = new THREE.MeshBasicMaterial();
    for (const [kind, scale, min, max] of [
      ["classic", 1, 4.8, 5.6],
      ["petite", 0.76, 2.8, 3.5],
      ["puffy", 1, 2.2, 2.75],
      ["prominent", 1.38, 9, 10.3],
      ["broad", 1, 5.6, 6.7],
      ["conical", 1, 6.0, 7.0],
      ["flat", 0.76, 0.5, 1],
      ["inverted", 1, 0, 0.2],
      ["bumpy", 1, 4.9, 5.9],
      ["saucer", 1, 3.9, 4.8],
    ] as const) {
      const spec: FigureSpec = {
        ...original,
        intimate: {
          ...original.intimate,
          breasts: { ...original.intimate.breasts, asymmetry: 0.2 },
          nipples: {
            ...original.intimate.nipples,
            shape: kind,
            papillaScale: scale,
            papillaWidth: 1,
            areolaScale: 1,
          },
        },
      };
      const rig = createNipples(anchors, shape, spec, "relaxed", mat);
      const tip = NIPPLE_RINGS * NIPPLE_SEGS + 1;
      const measure = (state: FigureState) => {
        rig.update(state);
        const geo = rig.shown.geometry;
        expect(allFinite(geo)).toBe(true);
        expect(signedVolume(geo)).toBeGreaterThan(0);
        expect(minTriangleArea(geo)).toBeGreaterThan(1e-12);
        // Each side begins with two cap fans, then its ring strips.
        for (let side = 0; side < anchors.length; side++) {
          const firstStrip = 2 * NIPPLE_SEGS * (1 + side * NIPPLE_RINGS);
          assertNoStripIntersections(geo, firstStrip, NIPPLE_RINGS, NIPPLE_SEGS);
        }
        const { areolaDomeLift, invertDip } = nippleStateMetrics(spec, shape.bust, state);
        const offsets = anchors.map(({ pos, N }, i) => {
          const p = new THREE.Vector3().fromBufferAttribute(
            geo.getAttribute("position"),
            i * (tip + 1) + tip,
          );
          const projection = p.sub(new THREE.Vector3(...pos)).dot(new THREE.Vector3(...N));
          if (kind === "inverted" && state === "relaxed") expect(projection).toBeLessThan(0);
          return 1000 * (projection - areolaDomeLift + invertDip);
        });
        return offsets;
      };
      const relaxed = measure("relaxed");
      for (const d of relaxed) {
        expect(d).toBeGreaterThan(min);
        expect(d).toBeLessThan(max);
      }
      for (const state of ["cold", "semi", "aroused"] as const) {
        const contracted = measure(state);
        for (const [i, d] of contracted.entries()) expect(d).toBeGreaterThan(relaxed[i]!);
      }
      // Map a transverse one-millimetre physical displacement back through
      // each fitted chart. It should traverse less of the larger areola.
      const widths = anchors.map((a, i) => {
        const side = i === 0 ? 1 : -1;
        const [u, v, w, h] = a.metric;
        const [p, q, r, s] = areolaMetric(a, spec, side);
        const det = u * h - v * w;
        const x = (side * h) / det,
          y = -w / det;
        expect(r * x + s * y).toBeCloseTo(0, 5);
        return shape.areolaRadius / Math.abs(p * x + q * y);
      });
      expect(widths[0]!).toBeGreaterThan(widths[1]! + 0.001);
      if (kind === "puffy") {
        expect(widths[0]!).toBeGreaterThan(0.024);
        expect(nippleStateMetrics(spec, shape.bust, "relaxed").areolaDomeLift).toBeGreaterThan(
          0.004,
        );
      }
      rig.shown.geometry.dispose();
      rig.caster.geometry.dispose();
    }

    // Inversion grades I, II, III preserve distinct eversion progressions across physiological states.
    const makeInv = (inversion: number): FigureSpec => ({
      ...original,
      intimate: {
        ...original.intimate,
        nipples: { ...original.intimate.nipples, shape: "inverted", inversion },
      },
    });
    const grade1 = makeInv(0.42);
    const grade2 = makeInv(0.72);
    const grade3 = makeInv(0.95);
    expect(nippleStateMetrics(grade1, shape.bust, "relaxed").isInvertedRest).toBe(true);
    expect(nippleStateMetrics(grade1, shape.bust, "semi").isInvertedRest).toBe(false);
    expect(nippleStateMetrics(grade1, shape.bust, "aroused").invertDip).toBe(0);
    expect(nippleStateMetrics(grade2, shape.bust, "semi").evertFrac).toBeLessThan(
      nippleStateMetrics(grade1, shape.bust, "semi").evertFrac - 0.35,
    );
    expect(nippleStateMetrics(grade2, shape.bust, "aroused").invertDip).toBe(0);
    expect(nippleStateMetrics(grade3, shape.bust, "semi").isInvertedRest).toBe(true);
    expect(nippleStateMetrics(grade3, shape.bust, "aroused").invertDip).toBeGreaterThan(0.0008);
    expect(nippleStateMetrics(grade3, shape.bust, "aroused").evertFrac).toBeGreaterThan(0.35);
    expect(nippleStateMetrics(grade3, shape.bust, "aroused").evertFrac).toBeLessThan(0.7);

    // Skirt rings sample the exact same rotated skin-chart areola UVs as skin.ts on both sides.
    const atlasAngle = 1.13;
    const wideSpec: FigureSpec = {
      ...original,
      intimate: {
        ...original.intimate,
        nipples: { ...original.intimate.nipples, shape: "saucer", areolaScale: 1.55 },
      },
    };
    const wideRig = createNipples(anchors, shape, wideSpec, "relaxed", mat, undefined, atlasAngle);
    const widePos = wideRig.shown.geometry.getAttribute("position").array as Float32Array;
    const wideAnat = wideRig.shown.geometry.getAttribute("anat").array as Float32Array;
    const perSide = NIPPLE_RINGS * NIPPLE_SEGS + 2;
    const cosA = Math.cos(atlasAngle);
    const sinA = Math.sin(atlasAngle);
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side: 1 | -1 = sideIdx === 0 ? 1 : -1;
      const anchor = anchors[sideIdx];
      if (anchor === undefined) continue;
      const [m00, , , m11] = areolaMetric(anchor, wideSpec, side);
      const breadth = Math.abs(anchor.metric[0] / m00);
      const aspect = Math.abs(anchor.metric[3] / m11) / breadth;
      const metrics = nippleStateMetrics(wideSpec, shape.bust, "relaxed");
      const effAreolaR = Math.max(
        0.008,
        shape.areolaRadius * wideSpec.intimate.nipples.areolaScale * metrics.areolaContract,
      );
      const spanX = effAreolaR * 3.1;
      const spanY = effAreolaR * 3.1;
      // Check ring r = 4 (s = 4 / 79 ~ 0.05 < 0.28, pure skin-chart skirt join).
      const row = sideIdx * perSide + 4 * NIPPLE_SEGS;
      for (const k of [0, 32, 64, 96]) {
        const vi = row + k;
        const dx = widePos[3 * vi]! - anchor.pos[0];
        const dy = widePos[3 * vi + 1]! - anchor.pos[1];
        const dz = widePos[3 * vi + 2]! - anchor.pos[2];
        const offU = dx * anchor.U[0] + dy * anchor.U[1] + dz * anchor.U[2];
        const offV = dx * anchor.V[0] + dy * anchor.V[1] + dz * anchor.V[2];
        const nx = (side * offU) / (breadth * spanX);
        const ny = offV / (breadth * aspect * spanY);
        const expU = 0.5 + nx * cosA - ny * sinA;
        const expV = 0.5 + nx * sinA + ny * cosA;
        expect(wideAnat[4 * vi]!).toBeCloseTo(expU, 4);
        expect(wideAnat[4 * vi + 1]!).toBeCloseTo(expV, 4);
      }
      // Every shaft strip triangle must preserve strictly constant signed UV winding (zero fold/reversal).
      const wideIdx = wideRig.shown.geometry.getIndex()!.array;
      const firstStripTri = 2 * NIPPLE_SEGS * (1 + sideIdx * NIPPLE_RINGS);
      const stripTris = (NIPPLE_RINGS - 1) * NIPPLE_SEGS * 2;
      let expectedSign = 0;
      for (let t = 0; t < stripTris; t++) {
        const i3 = (firstStripTri + t) * 3;
        const a = wideIdx[i3]!;
        const b = wideIdx[i3 + 1]!;
        const c = wideIdx[i3 + 2]!;
        const det =
          (wideAnat[4 * b]! - wideAnat[4 * a]!) * (wideAnat[4 * c + 1]! - wideAnat[4 * a + 1]!) -
          (wideAnat[4 * c]! - wideAnat[4 * a]!) * (wideAnat[4 * b + 1]! - wideAnat[4 * a + 1]!);
        expect(Math.abs(det)).toBeGreaterThan(1e-11);
        const sgn = Math.sign(det);
        if (expectedSign === 0) expectedSign = sgn;
        else expect(sgn).toBe(expectedSign);
      }
    }
    wideRig.shown.geometry.dispose();
    wideRig.caster.geometry.dispose();

    // Recessed inverted mesh stays strictly above the analytic dimple surface at every ring
    // and pole, with C0 continuity between final ring and central apex cap (zero surface crossing).
    const invRig = createNipples(anchors, shape, grade2, "relaxed", mat);
    const invPos = invRig.shown.geometry.getAttribute("position").array as Float32Array;
    const invMetrics = nippleStateMetrics(grade2, shape.bust, "relaxed");
    const invAreolaR = Math.max(
      0.008,
      shape.areolaRadius * grade2.intimate.nipples.areolaScale * invMetrics.areolaContract,
    );
    const invDomeWidth2 = Math.max((0.76 * invAreolaR) ** 2, 0.00008);
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side: 1 | -1 = sideIdx === 0 ? 1 : -1;
      const anchor = anchors[sideIdx];
      if (!anchor) continue;
      const [m00, , , m11] = areolaMetric(anchor, grade2, side);
      const breadth = Math.abs(anchor.metric[0] / m00);
      const aspect = Math.abs(anchor.metric[3] / m11) / breadth;
      const baseOff = sideIdx * perSide;
      const tipIdx = baseOff + NIPPLE_RINGS * NIPPLE_SEGS + 1;
      const lastRingStart = baseOff + (NIPPLE_RINGS - 1) * NIPPLE_SEGS;
      // Compare pole against final ring along surface normal: must match smoothly within 0.02 mm
      // and sit on the same (positive) side of the analytic dimple surface.
      const tipN =
        (invPos[3 * tipIdx]! - anchor.pos[0]) * anchor.N[0] +
        (invPos[3 * tipIdx + 1]! - anchor.pos[1]) * anchor.N[1] +
        (invPos[3 * tipIdx + 2]! - anchor.pos[2]) * anchor.N[2];
      let lastRingMinN = Number.POSITIVE_INFINITY;
      let lastRingMaxN = Number.NEGATIVE_INFINITY;
      for (let k = 0; k < NIPPLE_SEGS; k++) {
        const vi = lastRingStart + k;
        const nVal =
          (invPos[3 * vi]! - anchor.pos[0]) * anchor.N[0] +
          (invPos[3 * vi + 1]! - anchor.pos[1]) * anchor.N[1] +
          (invPos[3 * vi + 2]! - anchor.pos[2]) * anchor.N[2];
        if (nVal < lastRingMinN) lastRingMinN = nVal;
        if (nVal > lastRingMaxN) lastRingMaxN = nVal;
      }
      expect(Math.abs(tipN - 0.5 * (lastRingMinN + lastRingMaxN))).toBeLessThan(0.00002);
      // Verify every vertex in the upper inverted rings clears the analytic dimple surface positively.
      const originN =
        tipN -
        (0.0001 - 0.00008 + 0.22 * invMetrics.invertDip * Math.exp(-((-0.0064 / 0.003) ** 2)));
      for (let r = Math.floor(NIPPLE_RINGS * 0.5); r < NIPPLE_RINGS; r++) {
        const vi = baseOff + r * NIPPLE_SEGS;
        const dx = invPos[3 * vi]! - anchor.pos[0];
        const dy = invPos[3 * vi + 1]! - anchor.pos[1];
        const dz = invPos[3 * vi + 2]! - anchor.pos[2];
        const offU = dx * anchor.U[0] + dy * anchor.U[1] + dz * anchor.U[2];
        const offV = dx * anchor.V[0] + dy * anchor.V[1] + dz * anchor.V[2];
        const offN = dx * anchor.N[0] + dy * anchor.N[1] + dz * anchor.N[2] - originN;
        const metricR2 = (offU ** 2 + (offV / aspect) ** 2) / breadth ** 2;
        const metricR = Math.sqrt(metricR2);
        const [kuu, kuv, kvv] = anchor.curvature;
        const surfN =
          invMetrics.areolaDomeLift * Math.expm1(-metricR2 / invDomeWidth2) +
          0.22 * invMetrics.invertDip * Math.exp(-(((metricR - 0.0064) / 0.003) ** 2)) -
          invMetrics.invertDip * Math.expm1(-metricR2 / 0.0052 ** 2) -
          0.5 * (kuu * offU ** 2 + 2 * kuv * offU * offV + kvv * offV ** 2);
        expect(offN - surfN).toBeGreaterThan(0);
      }
    }
    invRig.shown.geometry.dispose();
    invRig.caster.geometry.dispose();
    mat.dispose();
  });

  it("morphs male pelvic anatomy cleanly with continuous UVs, zero strip intersections, accurate tangents, right-lower support and camera clearance", () => {
    const mat = new THREE.MeshBasicMaterial();
    const maleTubeTris = (rings: number, segs: number) => (rings - 1) * segs * 2 + segs * 2;
    const offShaftTris = 0;
    const offScrotTris = maleTubeTris(SHAFT_RINGS, SHAFT_SEGS);
    for (const genitals of [
      "uncut, 7.5 inches, curved up",
      "circumcised, 8 inches, thick",
      "short foreskin, 6 inches",
    ]) {
      const spec = specOf({ gender: "male", genitals, height: "184cm", weight: "84kg" });
      const rig = createMalePelvis(model, maleSkin, spec, "relaxed", mat);

      rig.update("cold");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoStripIntersections(rig.shown.geometry, offShaftTris, SHAFT_RINGS, SHAFT_SEGS);
      assertNoStripIntersections(rig.shown.geometry, offScrotTris, SCROT_RINGS, SCROT_SEGS);
      const coldZ = zSpan(rig.shown.geometry);

      rig.update("relaxed");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoStripIntersections(rig.shown.geometry, offShaftTris, SHAFT_RINGS, SHAFT_SEGS);
      assertNoStripIntersections(rig.shown.geometry, offScrotTris, SCROT_RINGS, SCROT_SEGS);

      rig.update("semi");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoStripIntersections(rig.shown.geometry, offShaftTris, SHAFT_RINGS, SHAFT_SEGS);
      assertNoStripIntersections(rig.shown.geometry, offScrotTris, SCROT_RINGS, SCROT_SEGS);
      const semiZ = zSpan(rig.shown.geometry);

      rig.update("aroused");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoStripIntersections(rig.shown.geometry, offShaftTris, SHAFT_RINGS, SHAFT_SEGS);
      assertNoStripIntersections(rig.shown.geometry, offScrotTris, SCROT_RINGS, SCROT_SEGS);
      const erectZ = zSpan(rig.shown.geometry);

      expect(semiZ).toBeGreaterThan(coldZ + 0.02);
      expect(erectZ).toBeGreaterThan(semiZ + 0.02);

      // Verify continuous UVs and nonzero UV area on every triangle (including caps).
      assertContinuousUVs(rig.shown.geometry);
    }

    // Verify camera clearance keeps near plane (0.05 m) strictly outside aroused male front mesh.
    const arousedSpec = specOf({
      gender: "male",
      genitals: "uncut, 7.5 inches, curved up",
      height: "184cm",
      weight: "84kg",
    });
    const arousedRig = createMalePelvis(model, maleSkin, arousedSpec, "aroused", mat);
    // Verify sculpted urethral meatus slit indentation & paired raised lateral meatal lips peak on the sampled tip rings.
    {
      const pArr = arousedRig.shown.geometry.getAttribute("position").array as Float32Array;
      const aArr = arousedRig.shown.geometry.getAttribute("anat").array as Float32Array;
      const stride = SHAFT_SEGS + 1;
      const ringTip = SHAFT_RINGS - 5; // s = 0.972: distal dome ring crossing both slit & flanking meatal lips
      const kVentral = Math.round(SHAFT_SEGS * 0.75);
      const kRightLip = Math.round(SHAFT_SEGS * 0.6);
      const kLeftLip = Math.round(SHAFT_SEGS * 0.9);
      const vSlit = ringTip * stride + kVentral;
      const vRight = ringTip * stride + kRightLip;
      const vLeft = ringTip * stride + kLeftLip;
      // Central meatus slit carries depressed AO relative to flanking lips and indents axially below both lip peaks.
      expect(aArr[4 * vSlit + 3]!).toBeLessThan(aArr[4 * vRight + 3]! - 0.25);
      expect(aArr[4 * vSlit + 3]!).toBeLessThan(aArr[4 * vLeft + 3]! - 0.25);
      expect(pArr[3 * vSlit + 2]!).toBeLessThan(pArr[3 * vRight + 2]! - 0.0004);
      expect(pArr[3 * vSlit + 2]!).toBeLessThan(pArr[3 * vLeft + 2]! - 0.0004);
    }
    const box = geometryBounds(arousedRig.shown.geometry);
    const frontClearance = rayBoxExit(0, 0.86, 0, 0, 0, 1, box, 0.09);
    expect(frontClearance - 0.05).toBeGreaterThan(box.maxZ + 0.02);

    // Verify floor-constrained low-angle panned camera stays strictly outside the foot.
    const bodyBoxes = bodyBoundsBoxes(maleSkin);
    const footBox = bodyBoxes[0]!;
    const lowRise = clampFloorRise(0.03, 0.28, -0.52);
    expect(lowRise).toBe(0);
    const lowClearance = rayBoxExit(
      0.1573,
      0.03,
      -0.2,
      Math.cos(lowRise) * Math.sin(0),
      Math.sin(lowRise),
      Math.cos(lowRise) * Math.cos(0),
      footBox,
      0.09,
    );
    const camZ = -0.2 + lowClearance * Math.cos(lowRise);
    expect(camZ - 0.05).toBeGreaterThan(footBox.maxZ + 0.02);

    // A detached blocker must not force an unobstructed close view past it.
    // Inward zoom should also converge across a gap between posed body parts.
    const headBox = bodyBoxes[bodyBoxes.length - 1]!;
    const margin = 0.09;
    const intervals: (readonly [number, number])[] = [];
    for (const offsetX of [-0.76, 0, 0.76]) {
      const iv = rayBoxInterval(-offsetX, 1.68, 0, 1, 0, 0, headBox, margin);
      if (iv !== null) intervals.push(iv);
    }
    expect(clearRayIntervals(0.28, intervals)).toBeCloseTo(0.28, 4);
    expect(clearRayIntervals(0.7, intervals)).toBeGreaterThan(0.95);
    expect(clearRayIntervals(0.96, intervals, "in", 0.28)).toBeLessThan(0.51);

    const cam = new THREE.PerspectiveCamera(24, 1, 0.05, 45);
    const stubCanvas = {
      clientHeight: 800,
      addEventListener: () => undefined,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
    } as unknown as HTMLCanvasElement;
    const ac = new AbortController();
    const orbit = new Orbit(cam, stubCanvas, () => undefined, ac.signal);
    orbit.clearance = (view, direction, floor) => {
      const dy = Math.sin(view.rise);
      const dz = Math.cos(view.rise);
      const ivs: (readonly [number, number])[] = [];
      for (const offsetZ of [-0.76, 0, 0.76]) {
        for (const b of bodyBoxes) {
          const iv = rayBoxInterval(view.x, view.y, view.z - offsetZ, 0, dy, dz, b, margin);
          if (iv !== null) ivs.push(iv);
        }
      }
      return clearRayIntervals(view.distance, ivs, direction, floor);
    };
    const far = { rise: 0, distance: 1.2, x: 0, y: 1.68, z: 0 };
    orbit.go(far, false);
    orbit.go({ ...far, distance: 0.28 }, true);
    let settledFrame = -1;
    for (let f = 1; f <= 120; f++) {
      if (!orbit.update(1 / 60)) {
        settledFrame = f;
        break;
      }
    }
    expect(settledFrame).toBeGreaterThan(0);
    expect(settledFrame).toBeLessThan(90);
    expect(cam.position.z).toBeCloseTo(0.28, 3);

    // Turning the subject leaves a clear camera in place.
    const position = cam.position.clone();
    orbit.rotate(-Math.PI / 2, 0);
    for (let i = 0; i < 60; i++) {
      orbit.stepTurn(4);
      orbit.update(1 / 60);
      expect(cam.position.distanceTo(position)).toBeLessThan(1e-6);
    }
    expect(orbit.yaw).toBeCloseTo(-Math.PI / 2, 5);

    // Repeated Closer clicks from 1.2 m step cleanly across the detached blocker to 0.28 m.
    orbit.go(far, false);
    for (let k = 0; k < 6; k++) orbit.zoom(0.8);
    expect(orbit.goal.distance).toBeCloseTo(0.28, 3);
    // Clay can magnify an undercut without pushing the near plane into the body.
    orbit.clay = true;
    orbit.zoom(0.25);
    for (let k = 0; k < 60; k++) orbit.update(1 / 60);
    expect(cam.position.z).toBeCloseTo(0.28, 3);
    expect(cam.zoom).toBe(3);
    orbit.zoom(1.5);
    for (let k = 0; k < 60; k++) orbit.update(1 / 60);
    expect(cam.zoom).toBeCloseTo(2);
    expect(cam.position.z).toBeCloseTo(0.28, 3);
    orbit.rotate(0, -1.2);
    expect(orbit.goal.rise).toBeCloseTo(-1.2);
    orbit.clay = false;
    expect(cam.zoom).toBe(1);
    expect(orbit.goal.rise).toBeCloseTo(-0.52);
    ac.abort();

    // Verify tangent on +x side of scrotum aligns with +z (+dP/du) and bitangent aligns with -y (+dP/dv).
    const scrotBase = SHAFT_RINGS * (SHAFT_SEGS + 1) + 2 * SHAFT_SEGS + 2;
    const scrotStride = SCROT_SEGS + 1;
    const scrotMidPosX = scrotBase + Math.floor(SCROT_RINGS * 0.48) * scrotStride + 0;
    const tang = arousedRig.shown.geometry.getAttribute("tangent").array as Float32Array;
    const norm = arousedRig.shown.geometry.getAttribute("normal").array as Float32Array;
    const tx = tang[4 * scrotMidPosX]!;
    const ty = tang[4 * scrotMidPosX + 1]!;
    const tz = tang[4 * scrotMidPosX + 2]!;
    const hand = tang[4 * scrotMidPosX + 3]!;
    const nx = norm[3 * scrotMidPosX]!;
    const ny = norm[3 * scrotMidPosX + 1]!;
    const nz = norm[3 * scrotMidPosX + 2]!;
    const by = (nz * tx - nx * tz) * hand;
    expect(Math.abs(tx * nx + ty * ny + tz * nz)).toBeLessThan(1e-4);
    expect(tz).toBeGreaterThan(0.9);
    expect(by).toBeLessThan(-0.9);

    // Verify leftLower = +1 lowers anatomical left (+x) and leftLower = -1 lowers anatomical right (-x).
    const makeAsym = (leftLower: 1 | -1) => {
      const s: FigureSpec = {
        ...arousedSpec,
        intimate: {
          ...arousedSpec.intimate,
          penis: { ...arousedSpec.intimate.penis, leftLower },
        },
      };
      const r = createMalePelvis(model, maleSkin, s, "aroused", mat);
      const p = r.shown.geometry.getAttribute("position").array as Float32Array;
      const scrotRow = Math.floor(SCROT_RINGS * 0.67);
      const leftIdx = scrotBase + scrotRow * scrotStride + 0; // phi = 0 (+x, anatomical left)
      const rightIdx = scrotBase + scrotRow * scrotStride + SCROT_SEGS / 2; // phi = pi (-x, anatomical right)
      return { leftY: p[3 * leftIdx + 1]!, rightY: p[3 * rightIdx + 1]! };
    };
    const leftDown = makeAsym(1);
    const rightDown = makeAsym(-1);
    expect(leftDown.leftY).toBeLessThan(leftDown.rightY - 0.001);
    expect(rightDown.rightY).toBeLessThan(rightDown.leftY - 0.001);
  });

  it("keeps skin and shadow coverage at the canal axis under compression", () => {
    const spec = specOf({
      gender: "female",
      genitals: "open vulva",
      height: "168cm",
      weight: "60kg",
    });
    const rig = createFemalePelvis(
      model,
      femaleSkin,
      spec,
      "relaxed",
      new THREE.MeshBasicMaterial(),
      vulvaBed(new THREE.Matrix4()),
    );
    const fine = refineTopology(topology, femaleSkin, 4);
    const hips = new THREE.Matrix4().makeRotationX(0.7);
    const leg = hips.clone().multiply(new THREE.Matrix4().makeTranslation(-0.02, 0, 0));
    const tissue = rig.tissue!;
    for (let i = 0; i < 30; i++) tissue.step(hips, leg, hips, 1 / 60, i === 0, 0);
    const mount = hips.clone().multiply(tissue.local);
    const projection = rig.opening!.clone().multiply(mount.clone().invert());
    for (const [pos, idx, transform] of [
      [fine, topology.coarseIndex, hips],
      [fine, topology.fineIndex, mount],
    ] as const) {
      // Check the supported region before and after the tissue transform.
      const m = projection.clone().multiply(transform);
      assertAxisRegistration(pos, idx, m);
    }
  });

  it("keeps the opening and both skin meshes registered through bilateral hip flexion", () => {
    const spec = specOf({
      gender: "female",
      height: "168cm",
      weight: "95kg",
      build: "plump",
      genitals: "open vulva",
    });
    const { rig, skin } = atOnce(new Engine(model).build(spec));
    const pelvis = createFemalePelvis(
      model,
      skin,
      spec,
      "relaxed",
      new THREE.MeshBasicMaterial(),
      vulvaBed(new THREE.Matrix4()),
    );
    const poser = new Poser(model);
    const evaluate = (time: number | null) =>
      poser.evaluate(
        rig.joints,
        rig.standingQuats,
        time === null ? null : sampleMotion("bend", time, 0, rig.legLength),
        rig.floorY,
        undefined,
        rig.ground,
      );
    const stand = evaluate(null);
    const hip = 16 * model.jointNames.indexOf("hips");
    const bind = new THREE.Matrix4().fromArray(stand.boneMatrices, hip).invert();
    const tpl = model.template;
    const anchors = pelvicAnchors(tpl, skin.subarray(0, 4 * model.skinCount), bind);
    const normals = areaNormals(tpl, model.skinQuads, model.skinCount);
    const packed = new Float32Array(anchors.length);
    const core: number[] = [];
    for (let i = 0; i < model.skinCount; i++) {
      packed.set(normals.subarray(3 * i, 3 * i + 3), 4 * i);
      if (anchors[4 * i + 3] === 1) core.push(i);
    }
    expect(core.length).toBeGreaterThan(0);
    const base = new PelvicFrame(model, stand, anchors, rig.unposedRestSkin, packed);
    const correction = new Float32Array(3);
    const controls = new Float32Array(anchors.length);
    // Compare the sparse fit against independent full skinning. Include a
    // partial bend, peak flexion and return to check time-independent seeks.
    for (const time of [0.8, 1.2, 2.4, 3.6, 4.8]) {
      const pose = evaluate(time);
      base.update(pose);
      const points = rig.unposedRestSkin.slice();
      for (let v = 0; v < model.skinCount; v++) {
        const j = 3 * v;
        if (Math.abs(tpl[j]!) > 0.065 || Math.abs(tpl[j + 1]! - 0.77) > 0.08) continue;
        correctiveOffset(
          tpl[j]!,
          tpl[j + 1]!,
          tpl[j + 2]!,
          normals[j]!,
          normals[j + 1]!,
          normals[j + 2]!,
          pose.drivers,
          correction,
          0,
        );
        for (let k = 0; k < 3; k++) points[j + k]! += correction[k]!;
      }
      const posed = poser.skinPoints(points, pose.dualQuats);
      const centre = new THREE.Vector3(),
        target = new THREE.Vector3();
      const p = new THREE.Vector3(),
        q = new THREE.Vector3();
      for (let v = 0; v < model.skinCount; v++) {
        const weight = anchors[4 * v + 3]!;
        p.fromArray(posed, 3 * v);
        if (weight > 0) {
          q.fromArray(anchors, 4 * v).applyMatrix4(base.live);
          if (weight === 1) {
            centre.add(p);
            target.add(q);
          }
          p.lerp(q, weight);
        }
        p.toArray(controls, 4 * v);
      }
      if (time === 2.4) expect(centre.distanceTo(target) / core.length).toBeLessThan(1e-6);
      expect(base.delta.determinant()).toBeCloseTo(1, 5);
      for (const v of core) {
        const reference = p.set(...limitVertex(model, skin, v)).applyMatrix4(base.delta);
        const live = q.set(...limitVertex(model, controls, v));
        expect(live.distanceTo(reference)).toBeLessThan(0.003);
      }
      // Trace the opening through actual subdivided positions, including
      // the leg-weighted neighbours of the fully supported control vertices.
      const leg = (name: string) => {
        const offset = 16 * model.jointNames.indexOf(name);
        return new THREE.Matrix4()
          .fromArray(pose.boneMatrices, offset)
          .multiply(new THREE.Matrix4().fromArray(stand.boneMatrices, offset).invert());
      };
      const tissue = pelvis.tissue!;
      tissue.step(base.delta, leg("left_leg"), leg("right_leg"), 1 / 60, true, 0);
      const mount = base.delta.clone().multiply(tissue.local);
      const projection = pelvis.opening!.clone().multiply(mount.invert());
      const fine = refineTopology(topology, controls, 4);
      assertAxisRegistration(fine, topology.coarseIndex, projection);
      assertAxisRegistration(fine, topology.fineIndex, projection.clone().multiply(tissue.world));
    }
  }, 30000);

  it("keeps the clay margins folded, the canal open and the two sides independently shaped", () => {
    const material = new THREE.MeshBasicMaterial();
    const shape = (genitals: string, name?: string) =>
      specOf({ ...(name ? { name } : {}), genitals, height: "168cm", weight: "60kg" });
    const inspect = (spec: FigureSpec, skin = femaleSkin) => {
      const bed = vulvaBed(new THREE.Matrix4());
      const rig = createFemalePelvis(model, skin, spec, "relaxed", material, bed, true);
      const mesh = rig.shown.geometry;
      const p = mesh.getAttribute("position");
      const { stride, center: half, rows } = VULVA_GRID;
      const projection = (side: number) => {
        let height = 0;
        for (let row = 0; row < rows; row++) {
          const center = row * stride + half;
          for (let i = 1; i < half; i++) {
            height = Math.max(height, bed.rows.getY(row) - p.getY(center - side * i));
          }
        }
        return height;
      };
      const left = projection(1);
      const right = projection(-1);
      // Check the actual return walls in a cut across the entrance.
      // A height field can have two peaks but cannot turn back in x.
      let throat = half;
      for (let i = half; i < rows * stride; i += stride) if (p.getY(i) > p.getY(throat)) throat = i;
      const shoulder = () => bed.rows.getY((throat - half) / stride);
      expect(p.getY(throat) - shoulder()).toBeGreaterThan(0.06);
      const axis = new THREE.Vector3().fromBufferAttribute(p, throat).applyMatrix4(rig.opening!);
      expect(Math.hypot(axis.x, axis.z)).toBeLessThan(0.25);
      // Above the entrance the free edge of the hood turns back under
      // itself along the midline, independently of the two lateral folds.
      let nearest = Infinity;
      let turn = 0;
      for (let i = half; i < throat; i += stride) {
        const { z } = axis.fromBufferAttribute(p, i).applyMatrix4(rig.opening!);
        if (z <= 1) break;
        nearest = Math.min(nearest, z);
        turn = Math.max(turn, z - nearest);
      }
      expect(turn).toBeGreaterThan(0.003);
      for (const side of [-1, 1]) {
        let outermost = 0;
        let undercut = 0;
        for (let i = 1; i <= half; i++) {
          const x = side * (p.getX(throat - side * i) - p.getX(throat));
          outermost = Math.max(outermost, x);
          undercut = Math.max(undercut, outermost - x);
        }
        expect(undercut).toBeGreaterThan(0.00015);
      }
      const lumenWidth = () => {
        let width = 0;
        for (let i = throat - half; i <= throat + half; i++) {
          if (p.getY(i) - shoulder() > 0.02) {
            width = Math.max(width, p.getX(i) - p.getX(throat));
          }
        }
        return width;
      };
      const previous = lumenWidth();
      assertNoStripIntersections(mesh, 0, rows, stride - 1, true);
      rig.update("aroused");
      expect(rig.caster.geometry.getAttribute("position")).toBe(p);
      expect(lumenWidth()).toBeGreaterThan(previous);
      expect(minTriangleArea(mesh)).toBeGreaterThan(1e-11);
      assertNoStripIntersections(mesh, 0, rows, stride - 1, true);
      return { left, right };
    };
    // This short cleft with a projecting hood used to intersect the
    // returning outer fold several rows behind the hood's own root.
    const covered = inspect(shape("closed vulva, tucked labia", "Sample Number 3"));
    // On the shorter side the inner margin must also clear the glans when
    // the cleft is at its shortest and the glans at its largest.
    const compact = shape("shaved, closed vulva", "Sample Number 0");
    Object.assign(compact.intimate.vulva, {
      cleftLength: 0.82,
      clitorisScale: 1.45,
      asymmetry: 0.55,
    });
    inspect(compact);
    // At minimum thigh clearance the two thick return walls still
    // have to fit either side of the centre on a tall body.
    const narrow = specOf({
      name: "Sample Number 0",
      height: "195cm",
      weight: "131kg",
      genitals: "shaved, closed vulva",
    });
    Object.assign(narrow.intimate.vulva, {
      majoraFullness: 0.62,
      majoraSpread: 0.55,
      minoraThickness: 1.45,
      minoraRuffle: 1,
      minoraScale: 0.45,
      asymmetry: 0.55,
    });
    inspect(narrow, posedSkin(model, narrow));
    const draped = inspect(shape("curtain labia"));
    const uneven = inspect(shape("asymmetric labia, left lip longer"));
    expect(draped.left + draped.right).toBeGreaterThan(covered.left + covered.right + 0.006);
    expect(uneven.left).toBeGreaterThan(uneven.right + 0.004);
  });

  it("morphs all 8 distinct female vulva/labia shapes across all states with valid topology, continuous UVs, and zero self-intersections", () => {
    const mat = new THREE.MeshBasicMaterial();
    const shapeSpecs = [
      ["closed", "shaved, neatly tucked closed innie"],
      ["tulip", "shaved, tulip vulva"],
      ["horseshoe", "shaved, horseshoe labia"],
      ["curtain", "shaved, curtain labia"],
      ["butterfly", "shaved, butterfly labia"],
      ["asymmetric", "shaved, asymmetric labia, left lip longer"],
      ["puffy", "shaved, puffy vulva"],
      ["open", "shaved, open vulva, parted outer lips"],
    ] as const;

    const rigs = new Map<string, ReturnType<typeof createFemalePelvis>>();
    for (const [key, genitals] of shapeSpecs) {
      const spec = specOf({ gender: "female", genitals, height: "168cm", weight: "60kg" });
      rigs.set(
        key,
        createFemalePelvis(model, femaleSkin, spec, "relaxed", mat, vulvaBed(new THREE.Matrix4())),
      );
    }
    const smallClitSpec = specOf({
      gender: "female",
      genitals: "small clitoris",
      height: "168cm",
      weight: "60kg",
    });
    const smallClit = createFemalePelvis(
      model,
      femaleSkin,
      smallClitSpec,
      "relaxed",
      mat,
      vulvaBed(new THREE.Matrix4()),
    );
    const contact = vulvaBed(new THREE.Matrix4());
    const plumpButterflySpec = specOf({
      gender: "female",
      age: "45",
      height: "160cm",
      weight: "95kg",
      build: "plump",
      genitals: "butterfly labia, prominent clitoris",
    });
    const plumpButterfly = createFemalePelvis(
      model,
      plumpFemaleSkin,
      plumpButterflySpec,
      "relaxed",
      mat,
      contact,
    );
    const landmarkSpecs = new Map<PelvisRig, { spec: FigureSpec; skin: Float32Array }>([
      [smallClit, { spec: smallClitSpec, skin: femaleSkin }],
      [plumpButterfly, { spec: plumpButterflySpec, skin: plumpFemaleSkin }],
    ]);

    const { rows, stride, center, floor, crown, margin, sulcus, back } = VULVA_GRID;
    // Capture relaxed rest coordinates per rig so we verify state-invariance (zero texture swimming).
    const relaxedRest = new Map<PelvisRig, Float32Array>();
    for (const rig of [...rigs.values(), smallClit, plumpButterfly]) {
      rig.update("relaxed");
      relaxedRest.set(rig, new Float32Array(rig.shown.geometry.getAttribute("rest").array));
    }
    for (const st of ["cold", "semi", "aroused", "relaxed"] as const) {
      for (const rig of [...rigs.values(), smallClit, plumpButterfly]) {
        rig.update(st);
        expect(allFinite(rig.shown.geometry)).toBe(true);
        expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
        expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
        assertContinuousUVs(rig.shown.geometry);
        const geo = rig.shown.geometry;
        // Material rest coordinates must remain bit-for-bit invariant across physiological states.
        const restNow = geo.getAttribute("rest").array;
        const restRef = relaxedRest.get(rig)!;
        for (let idx = 0; idx < restRef.length; idx++) {
          if (restNow[idx] !== restRef[idx])
            throw new Error(`Rest coordinate shifted in state ${st} at float ${idx}`);
        }
        // The entire shell is one strip sequence. This also catches crossings
        // between modules, which separate per-component checks would miss.
        assertNoStripIntersections(geo, 0, rows, stride - 1, true);
        const pos = geo.getAttribute("position");
        let bottom = center;
        let wall = Infinity;
        for (let r = 0; r < rows; r++) {
          const base = r * stride;
          const i = base + center;
          if (pos.getY(i) > pos.getY(bottom)) bottom = i;
          wall = Math.min(wall, pos.getY(base + back) - pos.getY(i));
          // A swinging thigh must clear the free edge even where it
          // flares past the outer shoulder or hangs below its opposite.
          if (rig === plumpButterfly) {
            const bounds = contact.rows;
            const mid = contact.chart.value.x;
            for (const side of [-1, 1]) {
              const radius = side > 0 ? bounds.getX(rows + r) : bounds.getZ(rows + r);
              const low = side > 0 ? bounds.getY(rows + r) : bounds.getW(rows + r);
              for (let k = floor; k < sulcus; k++) {
                const j = i - side * k;
                if (side * (pos.getX(j) - mid) > radius + 1e-6 || pos.getY(j) < low - 1e-6)
                  throw new Error(`Exposed fold beyond contact at row ${r}, column ${k}`);
              }
            }
          }
          // The UV seam must be coincident all the way along the return.
          for (let k = 0; k < 3; k++) {
            if (pos.array[base * 3 + k] !== pos.array[(base + stride - 1) * 3 + k])
              throw new Error(`Open seam at row ${r}`);
          }
        }
        expect(wall).toBeGreaterThan(0);
        expect(pos.getY(bottom) - pos.getY(bottom - crown)).toBeGreaterThan(0.055);
        const lip = bottom - Math.round(0.125 * (rows - 1)) * stride;
        const anat = geo.getAttribute("anat");
        const anat2 = geo.getAttribute("anat2");
        expect(anat.getW(bottom)).toBeLessThan(0.02);
        // The outer flank and anterior/posterior ends must join body skin cleanly (`join = 1`, `mucosal = 0`),
        // while the interior lining must mark both the clitoral glans and vestibular mucosa.
        expect(anat2.getW(center)).toBe(1);
        expect(anat2.getW((rows - 1) * stride + center)).toBe(1);
        expect(anat.getX(center)).toBe(0);
        expect(anat.getX(bottom)).toBeGreaterThan(0.8);
        let peakGlans = 0;
        for (let r = 0; r < rows; r++) {
          peakGlans = Math.max(peakGlans, anat.getZ(r * stride + center));
        }
        expect(peakGlans).toBeGreaterThan(0.6);
        const uv = geo.getAttribute("uv");
        // Verify glans (edge = 4.85) and frenulum (edge = 7.84) UV knots lock independently
        // to the fitted spine, cap, and state-scaled clitoris size across size extremes.
        const lm = landmarkSpecs.get(rig);
        if (lm) {
          const { spine, spineU, spineT, bodyScale } = measureFemalePelvis(model, lm.skin, lm.spec);
          const vSpec = lm.spec.intimate.vulva;
          const swelling = st === "aroused" ? 1 : st === "semi" ? 0.48 : 0;
          const cold = st === "cold" ? 1 : 0;
          const glansScale = vSpec.clitorisScale * (1 + 0.14 * swelling - 0.05 * cold);
          const length = 0.875 + (vSpec.cleftLength - 1) * 0.52;
          const cap = 0.284 + 0.055 * vSpec.hoodCoverage - 0.009 * swelling;
          const [, capY, capZ] = evalSpine(spine, spineU, spineT, 0.569 + (cap - 0.5) * length);
          const mm = bodyScale * 0.001;
          let glansCross = -1;
          let frenCross = -1;
          for (let r = 0; r < rows; r++) {
            const [, sy, sz] = evalSpine(spine, spineU, spineT, r / (rows - 1));
            const edge = (capZ - sz + 0.42 * (capY - sy)) / (mm * glansScale);
            if (glansCross < 0 && edge >= 4.85) glansCross = r;
            if (frenCross < 0 && edge >= 7.84) frenCross = r;
          }
          expect(glansCross).toBeGreaterThan(0);
          expect(frenCross).toBeGreaterThan(glansCross);
          expect(uv.getY(glansCross * stride + center) / VULVA_UV_SCALE).toBeCloseTo(0.195, 4);
          expect(uv.getY(frenCross * stride + center) / VULVA_UV_SCALE).toBeCloseTo(0.27, 4);
        }
        const innerSpan = uv.getY(bottom) - uv.getY(lip);
        const marginSpan = uv.getY(bottom - margin) - uv.getY(lip - margin);
        expect(innerSpan).toBeGreaterThan(0.85);
        // The recess has its own UV chart. Its depth must not compress
        // the adjacent free edge or open a crack at either root.
        expect(marginSpan).toBeLessThan(0.7);
        expect(innerSpan / marginSpan).toBeGreaterThan(1.5);
        const face = geo.index!.array;
        const normal = geo.getAttribute("normal");
        let shear = 0;
        let maxVStep = 0;
        for (let r = 0; r < rows - 1; r++) {
          for (let k = 0; k < stride - 1; k++) {
            const i = (r * (stride - 1) + k) * 6;
            const a = uv.getY(face[i]!);
            const b = uv.getY(face[i + 1]!);
            const c = uv.getY(face[i + 2]!);
            const d = uv.getY(face[i + 5]!);
            shear = Math.max(shear, Math.abs(a - b), Math.abs(c - d));
            maxVStep = Math.max(maxVStep, Math.abs(a - d), Math.abs(b - c));
            if (Math.abs(k - center) !== floor) continue;
            const isLeftSplit = k === center - floor;
            for (const [left, right] of [
              [face[i - 5]!, face[i]!],
              [face[i - 4]!, face[i + 5]!],
            ] as const) {
              for (let axis = 0; axis < 3; axis++) {
                if (
                  pos.array[3 * left + axis] !== pos.array[3 * right + axis] ||
                  normal.array[3 * left + axis] !== normal.array[3 * right + axis]
                )
                  throw new Error(`Split root at row ${r}, column ${k}`);
              }
              // Verify the actual indexed split vertices (including duplicated exterior roots)
              // stay strictly on their own chart sides across the 0.34..0.36 / 0.64..0.66 gutters
              // and carry identical anat/anat2 masks for seamless shader reconciliation.
              const uLeft = uv.getX(left) / VULVA_UV_SCALE;
              const uRight = uv.getX(right) / VULVA_UV_SCALE;
              if (isLeftSplit) {
                if (Math.abs(uLeft - 0.34) > 1e-4 || Math.abs(uRight - 0.36) > 1e-4)
                  throw new Error(`Left split gutter mismatch at row ${r}: ${uLeft} vs ${uRight}`);
              } else {
                if (Math.abs(uLeft - 0.64) > 1e-4 || Math.abs(uRight - 0.66) > 1e-4)
                  throw new Error(`Right split gutter mismatch at row ${r}: ${uLeft} vs ${uRight}`);
              }
              for (let ch = 0; ch < 4; ch++) {
                if (
                  anat.array[4 * left + ch] !== anat.array[4 * right + ch] ||
                  anat2.array[4 * left + ch] !== anat2.array[4 * right + ch]
                )
                  throw new Error(`Split root mask mismatch at row ${r}, column ${k}`);
              }
            }
          }
        }
        expect(shear).toBeLessThan(1 / (stride - 1));
        expect(maxVStep).toBeLessThan(0.25);
        // A ray must meet actual front-facing geometry at the centre and
        // around the rim, even on the sparse caster. Exclude the hidden back.
        const projected = new THREE.Vector3();
        const point = (i: number) =>
          projected.fromBufferAttribute(pos, i).applyMatrix4(rig.opening!).toArray();
        const m = rig.opening!.elements;
        const inRim = (i: number) =>
          Math.abs(pos.getX(i) * m[0] + m[12]) <= 1.5 &&
          Math.abs(pos.getY(i) * m[6] + pos.getZ(i) * m[10] + m[14]) <= 1.5;
        for (const mesh of [rig.shown, rig.caster]) {
          const rays = Array.from({ length: 17 }, (_, i) => {
            const a = (i * Math.PI) / 8;
            const x = i ? Math.cos(a) : 0;
            const z = i ? Math.sin(a) : 0;
            return { start: [x, -1, z] as const, end: [x, i ? 0.16 : 4, z] as const, hit: false };
          });
          const idx = mesh.geometry.index!.array;
          const step = mesh === rig.shown ? 1 : 2;
          const strip = (6 * (stride - 1)) / step;
          for (let t = 0; t < (strip * (rows - 1)) / step; t += 3) {
            const first = idx[t]!;
            if (t % strip >= (6 * 2 * center) / step || !inRim(first)) continue;
            const a = point(first);
            const b = point(idx[t + 1]!);
            const c = point(idx[t + 2]!);
            for (const ray of rays) ray.hit ||= segmentHitsTriangle(ray.start, ray.end, a, b, c);
          }
          expect(rays.filter((ray) => !ray.hit)).toEqual([]);
        }
        expect(rig.tissue).toBeDefined();
      }
    }

    // Morphological verification across distinct shapes at rest.
    const closed = rigs.get("closed")!;
    const curtain = rigs.get("curtain")!;
    const butterfly = rigs.get("butterfly")!;
    const asymmetric = rigs.get("asymmetric")!;
    const horseshoe = rigs.get("horseshoe")!;

    // Prominent curtain & butterfly petals extend lower below the cleft than tucked closed innie petals.
    expect(yMin(curtain.shown.geometry)).toBeLessThan(yMin(closed.shown.geometry) - 0.004);
    expect(yMin(butterfly.shown.geometry)).toBeLessThan(yMin(closed.shown.geometry) - 0.004);

    // Compare free edges, keeping the outer cushions out of the measurement.
    const edge = (geo: THREE.BufferGeometry, side: 1 | -1) => {
      const p = geo.getAttribute("position");
      let width = -Infinity;
      let low = Infinity;
      for (let i = center; i < rows * stride; i += stride) {
        width = Math.max(width, side * (p.getX(i - side * margin) - p.getX(i)));
        low = Math.min(low, p.getY(i - side * margin));
      }
      return { width, low };
    };
    const xSpan = (geo: THREE.BufferGeometry) => edge(geo, 1).width + edge(geo, -1).width;
    expect(xSpan(butterfly.shown.geometry)).toBeGreaterThan(xSpan(curtain.shown.geometry) + 0.003);
    expect(edge(asymmetric.shown.geometry, 1).low).toBeLessThan(
      edge(asymmetric.shown.geometry, -1).low - 0.005,
    );

    // Compare height above the groove in the anterior and posterior thirds.
    const reach = (geo: THREE.BufferGeometry, from: number, to: number) => {
      const p = geo.getAttribute("position");
      let sum = 0;
      const a = Math.round(from * (rows - 1)),
        b = Math.round(to * (rows - 1));
      for (let r = a; r <= b; r++) {
        const i = r * stride + center;
        sum += p.getY(i - sulcus) - p.getY(i - margin);
      }
      return sum / (b - a + 1);
    };
    const hsAnterior = reach(horseshoe.shown.geometry, 0.405, 0.52);
    const hsPosterior = reach(horseshoe.shown.geometry, 0.65, 0.765);
    const ctAnterior = reach(curtain.shown.geometry, 0.405, 0.52);
    const ctPosterior = reach(curtain.shown.geometry, 0.65, 0.765);
    expect(hsAnterior).toBeGreaterThan(hsPosterior * 1.15);
    expect(ctPosterior).toBeGreaterThan(ctAnterior * 1.15);

    // Verify female pubic hair grounding & cleft exclusion across tight (closed), wide (open), and puffy presets.
    const buildPubic = (genitals: string) => {
      const s = specOf({ gender: "female", genitals, height: "168cm", weight: "60kg" });
      const v = s.intimate.vulva;
      const strands = atOnce(
        growPubic(
          model,
          femaleSkin,
          "natural",
          s.intimate.anatomy,
          {
            majoraFullness: v.majoraFullness,
            majoraSpread: v.majoraSpread,
            monsFullness: v.monsFullness,
            cleftLength: v.cleftLength,
          },
          s.seed,
        ),
      );
      expect(strands).not.toBeNull();
      return { strands: strands!, vulva: v };
    };
    const closedPubic = buildPubic("closed vulva");
    const openPubic = buildPubic("open vulva");
    const puffyPubic = buildPubic("puffy vulva");
    for (const { strands, vulva } of [closedPubic, openPubic, puffyPubic]) {
      expect(strands.count).toBeGreaterThan(500);
      const spread01 = Math.min(1, Math.max(0, (vulva.majoraSpread - 0.55) / 0.9));
      const cleftMinX = 0.0125 + 0.0055 * spread01;
      for (let i = 0; i < strands.count; i++) {
        const base = 4 * i * strands.points;
        const rx = Math.abs(strands.at[base]!);
        const ry = strands.at[base + 1]!;
        // Roots below the mons transition (y < 0.795) must stay outside the hairless inner cleft.
        if (ry < 0.795) expect(rx).toBeGreaterThan(cleftMinX * 0.85);
      }
    }
    const avgMonsZ = (strands: NonNullable<ReturnType<typeof buildPubic>["strands"]>) => {
      let sum = 0;
      let count = 0;
      for (let i = 0; i < strands.count; i++) {
        const base = 4 * i * strands.points;
        const rx = Math.abs(strands.at[base]!);
        const ry = strands.at[base + 1]!;
        if (rx < 0.035 && ry > 0.805 && ry < 0.85) {
          sum += strands.at[base + 2]!;
          count++;
        }
      }
      return sum / Math.max(1, count);
    };
    // Puffy mons roots lift measurably further forward (+z) than flat open mons roots, matching surface.ts.
    expect(avgMonsZ(puffyPubic.strands)).toBeGreaterThan(avgMonsZ(openPubic.strands) + 0.001);
  }, 20_000);

  it("keeps HairMeshes.enabled live across setEnabled toggles", () => {
    const color = new THREE.Vector3(0.05, 0.04, 0.03);
    const strands = {
      count: 4,
      points: 3,
      at: new Float32Array(4 * 3 * 4),
      own: new Float32Array(4 * 4),
    };
    vi.stubGlobal("GPUBufferUsage", {});
    const hair = hairMeshes(
      fakeRenderer(),
      strands,
      { root: tsl.uniform(color), tip: tsl.uniform(color) },
      tsl.uniform(1000),
      null,
    );
    expect(hair.enabled).toBe(true);
    hair.setEnabled(false);
    expect(hair.enabled).toBe(false);
    expect(hair.shown.visible).toBe(false);
    expect(hair.caster.visible).toBe(false);
    hair.setEnabled(true);
    expect(hair.enabled).toBe(true);
    expect(hair.shown.visible).toBe(true);
    expect(hair.caster.visible).toBe(true);
    hair.dispose();
    vi.unstubAllGlobals();
  });

  it("re-wakes Studio when a deferred compilation settles after blocking a selection redraw", async () => {
    const queued: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => {
      queued.push(cb);
      return queued.length;
    };
    try {
      const studio = Object.create(Studio.prototype) as {
        compiling: Set<Promise<void>>;
        blocked: boolean;
        samples: number;
        frame: number;
        last: number;
        life: AbortController;
        trackCompile(work: Promise<void>): Promise<void>;
        wake(): void;
        tick(time: number): void;
      };
      studio.compiling = new Set();
      studio.blocked = false;
      studio.samples = 64;
      studio.frame = 0;
      studio.last = 0;
      studio.life = new AbortController();

      // Deferred live-attachment compilation starts; user changes selection and schedules a frame.
      const deferred = Promise.withResolvers<void>();
      const tracked = studio.trackCompile(deferred.promise);
      studio.wake();
      expect(queued).toHaveLength(1);

      // The scheduled frame fires before compilation finishes and is suppressed by the compile gate.
      queued.shift()!(16);
      expect(studio.frame).toBe(0);
      expect(studio.blocked).toBe(true);
      expect(queued).toHaveLength(0);

      // Even after the invite was aborted without another show(), settling wakes a fresh redraw.
      deferred.resolve();
      await tracked;
      expect(studio.blocked).toBe(false);
      expect(studio.frame).toBeGreaterThan(0);
      expect(queued).toHaveLength(1);

      // Settling a compilation that never blocked a frame leaves an idle studio at rest.
      queued.length = 0;
      studio.frame = 0;
      const idle = Promise.withResolvers<void>();
      const idleTracked = studio.trackCompile(idle.promise);
      idle.resolve();
      await idleTracked;
      expect(queued).toHaveLength(0);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });
});
