import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Fitter } from "../body/fit.ts";
import { growPubic } from "../body/groom.ts";
import { type BodyModel, mix } from "../body/model.ts";
import { bodyVolume, compose } from "../body/person.ts";
import { Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { createFemalePelvis, createMalePelvis } from "./anatomy.ts";
import { bodyBoundsBoxes, geometryBounds } from "./figure.ts";
import {
  anchorOnSurface,
  chestMuscleOffset,
  createNipples,
  nippleStateMetrics,
} from "./nipples.ts";
import { tsl } from "./nodes.ts";
import { clampFloorRise, clearRayIntervals, Orbit, rayBoxExit, rayBoxInterval } from "./orbit.ts";
import { hairMeshes } from "./strands.ts";
import { Studio } from "./studio.ts";
import { type Level, subdivide } from "./subdivide.ts";

let model: BodyModel;
let femaleSkin: Float32Array;
let maleSkin: Float32Array;
let plumpFemaleSkin: Float32Array;
let level1: Level;
let level2: Level;
let refinedTemplate: Float32Array;

function applyLevel3(level: Level, src: Float32Array, stride: number): Float32Array {
  const out = new Float32Array(level.count * 3);
  for (let v = 0; v < level.count; v++) {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = level.offset[v]!; i < level.offset[v + 1]!; i++) {
      const u = level.index[i]!;
      const w = level.weight[i]!;
      x += src[stride * u]! * w;
      y += src[stride * u + 1]! * w;
      z += src[stride * u + 2]! * w;
    }
    out[3 * v] = x;
    out[3 * v + 1] = y;
    out[3 * v + 2] = z;
  }
  return out;
}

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

/** Verifies every triangle (body and caps) has continuous UVs and strictly positive UV area. */
function assertContinuousUVs(geo: THREE.BufferGeometry): void {
  const uv = geo.getAttribute("uv").array as Float32Array;
  const idx = geo.getIndex()!.array;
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
    expect(Math.abs(ua - ub)).toBeLessThan(0.25);
    expect(Math.abs(ub - uc)).toBeLessThan(0.25);
    expect(Math.abs(uc - ua)).toBeLessThan(0.25);
    const det = (ub - ua) * (vc - va) - (uc - ua) * (vb - va);
    expect(Math.abs(det)).toBeGreaterThan(1e-6);
  }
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
  for (const [e0, e1] of [
    [a0, a1],
    [a1, a2],
    [a2, a0],
  ] as const) {
    if (segmentHitsTriangle(e0, e1, b0, b1, b2)) return true;
  }
  for (const [e0, e1] of [
    [b0, b1],
    [b1, b2],
    [b2, b0],
  ] as const) {
    if (segmentHitsTriangle(e0, e1, a0, a1, a2)) return true;
  }
  return false;
}

/** Checks that nonadjacent ring strips of a tube component never self-intersect. */
function assertNoNonadjacentStripIntersections(
  geo: THREE.BufferGeometry,
  triOffset: number,
  rings: number,
  segs: number,
): void {
  const p = geo.getAttribute("position").array as Float32Array;
  const idx = geo.getIndex()!.array;
  const stripTris = segs * 2;
  const strips = rings - 1;
  const bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  }[] = [];
  for (let r = 0; r < strips; r++) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const start = (triOffset + r * stripTris) * 3;
    const end = start + stripTris * 3;
    for (let i = start; i < end; i++) {
      const vi = idx[i]!;
      const x = p[3 * vi]!;
      const y = p[3 * vi + 1]!;
      const z = p[3 * vi + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    bounds.push({ minX, maxX, minY, maxY, minZ, maxZ });
  }
  for (let r1 = 0; r1 < strips; r1++) {
    const b1 = bounds[r1]!;
    for (let r2 = r1 + 2; r2 < strips; r2++) {
      const b2 = bounds[r2]!;
      if (
        b1.maxX < b2.minX ||
        b2.maxX < b1.minX ||
        b1.maxY < b2.minY ||
        b2.maxY < b1.minY ||
        b1.maxZ < b2.minZ ||
        b2.maxZ < b1.minZ
      )
        continue;
      for (let t1 = 0; t1 < stripTris; t1++) {
        const i1 = (triOffset + r1 * stripTris + t1) * 3;
        const a0 = idx[i1]!;
        const a1 = idx[i1 + 1]!;
        const a2 = idx[i1 + 2]!;
        const aMinX = Math.min(p[3 * a0]!, p[3 * a1]!, p[3 * a2]!);
        const aMaxX = Math.max(p[3 * a0]!, p[3 * a1]!, p[3 * a2]!);
        const aMinY = Math.min(p[3 * a0 + 1]!, p[3 * a1 + 1]!, p[3 * a2 + 1]!);
        const aMaxY = Math.max(p[3 * a0 + 1]!, p[3 * a1 + 1]!, p[3 * a2 + 1]!);
        const aMinZ = Math.min(p[3 * a0 + 2]!, p[3 * a1 + 2]!, p[3 * a2 + 2]!);
        const aMaxZ = Math.max(p[3 * a0 + 2]!, p[3 * a1 + 2]!, p[3 * a2 + 2]!);
        if (
          aMaxX < b2.minX ||
          b2.maxX < aMinX ||
          aMaxY < b2.minY ||
          b2.maxY < aMinY ||
          aMaxZ < b2.minZ ||
          b2.maxZ < aMinZ
        )
          continue;
        const tri1: [number, number, number] = [a0, a1, a2];
        for (let t2 = 0; t2 < stripTris; t2++) {
          const i2 = (triOffset + r2 * stripTris + t2) * 3;
          const b0 = idx[i2]!;
          const b1 = idx[i2 + 1]!;
          const b2v = idx[i2 + 2]!;
          if (
            aMaxX < Math.min(p[3 * b0]!, p[3 * b1]!, p[3 * b2v]!) ||
            Math.max(p[3 * b0]!, p[3 * b1]!, p[3 * b2v]!) < aMinX ||
            aMaxY < Math.min(p[3 * b0 + 1]!, p[3 * b1 + 1]!, p[3 * b2v + 1]!) ||
            Math.max(p[3 * b0 + 1]!, p[3 * b1 + 1]!, p[3 * b2v + 1]!) < aMinY ||
            aMaxZ < Math.min(p[3 * b0 + 2]!, p[3 * b1 + 2]!, p[3 * b2v + 2]!) ||
            Math.max(p[3 * b0 + 2]!, p[3 * b1 + 2]!, p[3 * b2v + 2]!) < aMinZ
          )
            continue;
          expect(trianglesIntersect(p, tri1, [b0, b1, b2v])).toBe(false);
        }
      }
    }
  }
}

/** Finds the exact 2x full-mesh subdivided skin position matching template `(tx, ty)` with `z >= 0.08`. */
function exactRefinedSurfacePoint(
  skin: Float32Array,
  tx: number,
  ty: number,
): [number, number, number] {
  const refinedSkin = applyLevel3(level2, applyLevel3(level1, skin, 4), 3);
  const Q = level2.quads;
  let bestZ = -Infinity;
  let bestPos: [number, number, number] = [0, 0, 0];
  for (let q = 0; q < Q.length; q += 4) {
    const a = Q[q]!;
    const b = Q[q + 1]!;
    const c = Q[q + 2]!;
    const d = Q[q + 3]!;
    for (const [i0, i1, i2] of [
      [a, b, c],
      [a, c, d],
    ] as const) {
      const zAvg =
        (refinedTemplate[3 * i0 + 2]! +
          refinedTemplate[3 * i1 + 2]! +
          refinedTemplate[3 * i2 + 2]!) /
        3;
      if (zAvg < 0.08) continue;
      const ax = refinedTemplate[3 * i0]!;
      const ay = refinedTemplate[3 * i0 + 1]!;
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
  level1 = atOnce(subdivide(model.skinQuads, model.skinCount));
  level2 = atOnce(subdivide(level1.quads, level1.count));
  refinedTemplate = applyLevel3(level2, applyLevel3(level1, model.template, 3), 3);
});

describe("high-poly intimate anatomy meshes", () => {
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
    const perNipple = 22 * 44 + 2;
    const pt = (vi: number): [number, number, number] => [
      pos[3 * vi]!,
      pos[3 * vi + 1]!,
      pos[3 * vi + 2]!,
    ];
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const base = sideIdx * perNipple;
      const backCap = base + 22 * 44;
      const tipCap = backCap + 1;
      const lastRing = base + 21 * 44;
      const tipP = pt(tipCap);
      const backP = pt(backCap);
      for (let k = 0; k < 44; k++) {
        const ringP = pt(lastRing + k);
        for (let j = 0; j < 44; j++) {
          const jn = (j + 1) % 44;
          expect(segmentHitsTriangle(ringP, tipP, backP, pt(base + jn), pt(base + j))).toBe(false);
        }
      }
    }

    // Left and right nipples carry orthonormal tangents with opposite mirror handedness.
    const leftSample = 12 * 44;
    const rightSample = perNipple + 12 * 44;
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
      for (let i = 0; i < nipIdx.length; i += 3) {
        const a = nipIdx[i]!;
        const b = nipIdx[i + 1]!;
        const c = nipIdx[i + 2]!;
        const det =
          (anatArr[4 * b]! - anatArr[4 * a]!) * (anatArr[4 * c + 1]! - anatArr[4 * a + 1]!) -
          (anatArr[4 * c]! - anatArr[4 * a]!) * (anatArr[4 * b + 1]! - anatArr[4 * a + 1]!);
        expect(Math.abs(det)).toBeGreaterThan(1e-7);
      }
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
    const leftTipIdx = 22 * 44 + 1;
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

  it("morphs male pelvic anatomy cleanly with continuous UVs, zero strip intersections, accurate tangents, right-lower support and camera clearance", () => {
    const mat = new THREE.MeshBasicMaterial();
    const maleTubeTris = (rings: number, segs: number) => (rings - 1) * segs * 2 + segs * 2;
    const offShaftTris = 0;
    const offScrotTris = maleTubeTris(68, 56);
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
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offShaftTris, 68, 56);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offScrotTris, 42, 52);
      const coldZ = zSpan(rig.shown.geometry);

      rig.update("relaxed");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offShaftTris, 68, 56);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offScrotTris, 42, 52);

      rig.update("semi");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offShaftTris, 68, 56);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offScrotTris, 42, 52);
      const semiZ = zSpan(rig.shown.geometry);

      rig.update("aroused");
      expect(allFinite(rig.shown.geometry)).toBe(true);
      expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
      expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offShaftTris, 68, 56);
      assertNoNonadjacentStripIntersections(rig.shown.geometry, offScrotTris, 42, 52);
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

    // Verify a distant group neighbor does not force an unobstructed close side view past the neighbor,
    // and that Orbit.update & repeated inward zoom converge across the detached neighbor instead of stalling.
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
      const cosR = Math.cos(view.rise);
      const dx = cosR * Math.sin(view.turn);
      const dy = Math.sin(view.rise);
      const dz = cosR * Math.cos(view.turn);
      const ivs: (readonly [number, number])[] = [];
      for (const offsetX of [-0.76, 0, 0.76]) {
        for (const b of bodyBoxes) {
          const iv = rayBoxInterval(view.x - offsetX, view.y, view.z, dx, dy, dz, b, margin);
          if (iv !== null) ivs.push(iv);
        }
      }
      return clearRayIntervals(view.distance, ivs, direction, floor);
    };
    orbit.go({ turn: Math.PI / 2, rise: 0, distance: 1.2, x: 0, y: 1.68, z: 0 }, false);
    orbit.go({ turn: Math.PI / 2, rise: 0, distance: 0.28, x: 0, y: 1.68, z: 0 }, true);
    let settledFrame = -1;
    for (let f = 1; f <= 120; f++) {
      if (!orbit.update(1 / 60)) {
        settledFrame = f;
        break;
      }
    }
    expect(settledFrame).toBeGreaterThan(0);
    expect(settledFrame).toBeLessThan(90);
    expect(cam.position.x).toBeCloseTo(0.28, 3);

    // Repeated Closer clicks from 1.2 m step cleanly across the detached neighbor to 0.28 m.
    orbit.go({ turn: Math.PI / 2, rise: 0, distance: 1.2, x: 0, y: 1.68, z: 0 }, false);
    for (let k = 0; k < 6; k++) orbit.zoom(0.8);
    expect(orbit.goal.distance).toBeCloseTo(0.28, 3);
    ac.abort();

    // Verify tangent on +x side of scrotum aligns with +z (+dP/du) and bitangent aligns with -y (+dP/dv).
    const scrotBase = 68 * 57 + 2 * 56 + 2;
    const scrotMidPosX = scrotBase + 20 * 53 + 0;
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
      const leftIdx = scrotBase + 28 * 53 + 0; // phi = 0 (+x, anatomical left)
      const rightIdx = scrotBase + 28 * 53 + 26; // phi = pi (-x, anatomical right)
      return { leftY: p[3 * leftIdx + 1]!, rightY: p[3 * rightIdx + 1]! };
    };
    const leftDown = makeAsym(1);
    const rightDown = makeAsym(-1);
    expect(leftDown.leftY).toBeLessThan(leftDown.rightY - 0.001);
    expect(rightDown.rightY).toBeLessThan(rightDown.leftY - 0.001);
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
      rigs.set(key, createFemalePelvis(model, femaleSkin, spec, "relaxed", mat));
    }
    const smallClit = createFemalePelvis(
      model,
      femaleSkin,
      specOf({ gender: "female", genitals: "small clitoris", height: "168cm", weight: "60kg" }),
      "relaxed",
      mat,
    );
    const plumpButterfly = createFemalePelvis(
      model,
      plumpFemaleSkin,
      specOf({
        gender: "female",
        age: "45",
        height: "160cm",
        weight: "95kg",
        build: "plump",
        genitals: "butterfly labia, prominent clitoris",
      }),
      "relaxed",
      mat,
    );

    const tubeTris = (rings: number, segs: number) => (rings - 1) * segs * 2 + segs * 2;
    const offMinLTris = 0;
    const offMinRTris = offMinLTris + tubeTris(48, 26);
    const offHoodTris = offMinRTris + tubeTris(48, 26);
    const offClitTris = offHoodTris + tubeTris(28, 24);
    const offVestTris = offClitTris + tubeTris(18, 22);

    for (const st of ["relaxed", "cold", "semi", "aroused"] as const) {
      for (const rig of [...rigs.values(), smallClit, plumpButterfly]) {
        rig.update(st);
        expect(allFinite(rig.shown.geometry)).toBe(true);
        expect(signedVolume(rig.shown.geometry)).toBeGreaterThan(0);
        expect(minTriangleArea(rig.shown.geometry)).toBeGreaterThan(1e-11);
        assertContinuousUVs(rig.shown.geometry);
        assertNoNonadjacentStripIntersections(rig.shown.geometry, offMinLTris, 48, 26);
        assertNoNonadjacentStripIntersections(rig.shown.geometry, offMinRTris, 48, 26);
        assertNoNonadjacentStripIntersections(rig.shown.geometry, offHoodTris, 28, 24);
        assertNoNonadjacentStripIntersections(rig.shown.geometry, offClitTris, 18, 22);
        assertNoNonadjacentStripIntersections(rig.shown.geometry, offVestTris, 28, 22);
      }
    }

    // Morphological verification across distinct shapes at rest.
    for (const rig of rigs.values()) rig.update("relaxed");
    const closed = rigs.get("closed")!;
    const curtain = rigs.get("curtain")!;
    const butterfly = rigs.get("butterfly")!;
    const asymmetric = rigs.get("asymmetric")!;
    const horseshoe = rigs.get("horseshoe")!;

    // Prominent curtain & butterfly petals extend lower below the cleft than tucked closed innie petals.
    expect(yMin(curtain.shown.geometry)).toBeLessThan(yMin(closed.shown.geometry) - 0.004);
    expect(yMin(butterfly.shown.geometry)).toBeLessThan(yMin(closed.shown.geometry) - 0.004);

    // Butterfly wings flare significantly wider laterally than sleek vertical curtain petals.
    const xSpan = (geo: THREE.BufferGeometry) => {
      const p = geo.getAttribute("position").array as Float32Array;
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < p.length; i += 3) {
        if (p[i]! < lo) lo = p[i]!;
        if (p[i]! > hi) hi = p[i]!;
      }
      return hi - lo;
    };
    expect(xSpan(butterfly.shown.geometry)).toBeGreaterThan(xSpan(curtain.shown.geometry) + 0.003);

    // Asymmetric (left lip longer) drops markedly lower on the left petal (component 0) than the right petal (component 1).
    const minVertCount = 48 * 27 + 2 * 26 + 2;
    const compYMin = (geo: THREE.BufferGeometry, vStart: number, vCount: number) => {
      const p = geo.getAttribute("position").array as Float32Array;
      let lo = Infinity;
      for (let v = vStart; v < vStart + vCount; v++) {
        if (p[3 * v + 1]! < lo) lo = p[3 * v + 1]!;
      }
      return lo;
    };
    expect(compYMin(asymmetric.shown.geometry, 0, minVertCount)).toBeLessThan(
      compYMin(asymmetric.shown.geometry, minVertCount, minVertCount) - 0.005,
    );

    // Horseshoe peaks anteriorly (upper rings s~0.25-0.38) while curtain drapes posteriorly (s~0.55-0.75).
    const ringExtent = (geo: THREE.BufferGeometry, ringStart: number, ringEnd: number) => {
      const p = geo.getAttribute("position").array as Float32Array;
      const stride = 27;
      let sum = 0;
      let count = 0;
      for (let r = ringStart; r <= ringEnd; r++) {
        let minY = Infinity;
        let maxY = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let k = 0; k < 26; k++) {
          const vi = r * stride + k;
          const y = p[3 * vi + 1]!;
          const z = p[3 * vi + 2]!;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        sum += Math.hypot(maxY - minY, maxZ - minZ);
        count++;
      }
      return sum / count;
    };
    const hsAnterior = ringExtent(horseshoe.shown.geometry, 8, 17);
    const hsPosterior = ringExtent(horseshoe.shown.geometry, 27, 36);
    const ctAnterior = ringExtent(curtain.shown.geometry, 8, 17);
    const ctPosterior = ringExtent(curtain.shown.geometry, 27, 36);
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
    const hair = hairMeshes(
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
