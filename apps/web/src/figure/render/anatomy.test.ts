import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import type { BodyModel } from "../body/model.ts";
import {
  growMajoraPubic,
  growPubic,
  resnapMajoraPubic,
  resnapMonsPubic,
  snapPubicToSurface,
} from "../body/pubic.ts";
import { atOnce } from "../body/work.ts";
import { Engine, type Shape } from "../sim/engine.ts";
import { anchorOnSurface, CURVY, MAN, shippedModel, specOf, wardrobe } from "../testing.ts";
import { createMalePelvis, SHAFT_RINGS, SHAFT_SEGS } from "./anatomy.ts";
import {
  attachmentFrame,
  createNipples,
  NIPPLE_RINGS,
  NIPPLE_SEGS,
  nippleSideDimensions,
} from "./nipples.ts";
import { buildMeshTopology, type MeshTopology, OFFSET_MASK, unpackLevelPair } from "./surface.ts";
import { createFemalePelvis, joinVulvaPoint, VULVA_UV_SCALE, vulvaBed } from "./vulva.ts";

let model: BodyModel;
let body: (spec: FigureSpec) => Shape;
let topology: MeshTopology;
/** The template's vertices on the refined mesh. */
let place: Float32Array;
beforeAll(() => {
  model = shippedModel();
  body = wardrobe(new Engine(model));
  topology = atOnce(buildMeshTopology(model.skinQuads, model.skinCount, model.template));
  place = refined(topology, model.template, 3);
});

/** Points of the coarse skin, `stride` apart, on the refined mesh the page draws. */
function refined({ levels }: MeshTopology, points: Float32Array, stride: 3 | 4) {
  let from = points;
  let step: number = stride;
  for (const level of levels) {
    const { count, offset } = level;
    const to = new Float32Array(3 * count);
    for (let v = 0; v < count; v++) {
      const start = offset[v]! & OFFSET_MASK;
      const end = offset[v + 1]! & OFFSET_MASK;
      if (start === end) {
        for (let k = 0; k < 3; k++) to[3 * v + k] = from[step * v + k]!;
      } else {
        for (let i = start; i < end; i++) {
          const [idx, w] = unpackLevelPair(level, i);
          for (let k = 0; k < 3; k++) to[3 * v + k]! += w * from[step * idx + k]!;
        }
      }
    }
    from = to;
    step = 3;
  }
  return from;
}

type Point = readonly [number, number, number];
type Triangle = readonly [Point, Point, Point];
const material = new THREE.MeshBasicMaterial();

/** Whether the open segment from `p` to `q` passes through a triangle (Möller and Trumbore). */
function pierces(p: Point, q: Point, [a, b, c]: Triangle): boolean {
  const [dx, dy, dz] = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const [ex, ey, ez] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [fx, fy, fz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const [hx, hy, hz] = [dy * fz - dz * fy, dz * fx - dx * fz, dx * fy - dy * fx];
  const det = ex * hx + ey * hy + ez * hz;
  if (Math.abs(det) < 1e-14) return false;
  const [sx, sy, sz] = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const u = (sx * hx + sy * hy + sz * hz) / det;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const [qx, qy, qz] = [sy * ez - sz * ey, sz * ex - sx * ez, sx * ey - sy * ex];
  const v = (dx * qx + dy * qy + dz * qz) / det;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const t = (fx * qx + fy * qy + fz * qz) / det;
  return t > 1e-5 && t < 1 - 1e-5;
}

/** Pairs of triangles that pass through each other without sharing a corner. */
function crossings(
  points: ArrayLike<number>,
  index: ArrayLike<number>,
  include: (corner: number) => boolean = () => true,
): number {
  const faces: number[] = [];
  for (let t = 0; t < index.length; t += 3) if (include(index[t]!)) faces.push(t);
  // Corners that coincide are one, so that a seam's two sides are neighbours.
  const seen = new Map<string, number>();
  const names = Uint32Array.from({ length: 3 * faces.length }, (_, i) => {
    const v = 3 * index[faces[Math.floor(i / 3)]! + (i % 3)]!;
    const key = `${points[v]},${points[v + 1]},${points[v + 2]}`;
    if (!seen.has(key)) seen.set(key, seen.size);
    return seen.get(key)!;
  });
  const low = new Float64Array(3 * faces.length).fill(Infinity);
  const high = new Float64Array(3 * faces.length).fill(-Infinity);
  let edge = 0;
  for (let i = 0; i < names.length; i++) {
    const f = 3 * Math.floor(i / 3);
    for (let k = 0; k < 3; k++) {
      const value = points[3 * index[faces[f / 3]! + (i % 3)]! + k]!;
      low[f + k] = Math.min(low[f + k]!, value);
      high[f + k] = Math.max(high[f + k]!, value);
    }
    if (i % 3 === 2) edge += (high[f]! - low[f]! + high[f + 1]! - low[f + 1]!) / 2;
  }
  // Cells about as large as a triangle hold a handful each.
  const size = (1.5 * edge) / faces.length;
  const corners = (face: number) =>
    [0, 1, 2].map((c) =>
      [0, 1, 2].map((k) => points[3 * index[faces[face]! + c]! + k]!),
    ) as unknown as Triangle;
  const cells = new Map<number, number[]>();
  const compared = new Int32Array(faces.length).fill(-1);
  let found = 0;
  for (let face = 0; face < faces.length; face++) {
    const f = 3 * face;
    const [x0, x1, y0, y1, z0, z1] = [0, 1, 2].flatMap((k) =>
      [low[f + k]!, high[f + k]!].map((value) => Math.floor(value / size) + 4096),
    );
    for (let x = x0!; x <= x1!; x++)
      for (let y = y0!; y <= y1!; y++)
        for (let z = z0!; z <= z1!; z++) {
          const key = (x * 8192 + y) * 8192 + z;
          const cell = cells.get(key);
          if (!cell) {
            cells.set(key, [face]);
            continue;
          }
          for (const other of cell) {
            if (compared[other] === face) continue;
            compared[other] = face;
            const o = 3 * other;
            let near = true;
            for (let k = 0; k < 3; k++) {
              near &&= low[f + k]! <= high[o + k]! && low[o + k]! <= high[f + k]!;
              for (let j = 0; j < 3; j++) near &&= names[f + k] !== names[o + j];
            }
            if (!near) continue;
            const [one, two] = [corners(face), corners(other)];
            if (
              [0, 1, 2].some(
                (k) =>
                  pierces(one[k]!, one[(k + 1) % 3]!, two) ||
                  pierces(two[k]!, two[(k + 1) % 3]!, one),
              )
            )
              found++;
          }
          cell.push(face);
        }
  }
  return found;
}

/** A closed mesh that faces outwards and carries its texture unbroken. None of the `parts` of its
 * index passes through itself. */
function expectSound(
  geometry: THREE.BufferGeometry,
  parts: readonly ArrayLike<number>[] = [geometry.getIndex()!.array],
) {
  const points = geometry.getAttribute("position").array;
  const index = geometry.getIndex()!.array;
  let volume = 0;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let t = 0; t < index.length; t += 3) {
    a.fromArray(points, 3 * index[t]!);
    b.fromArray(points, 3 * index[t + 1]!);
    c.fromArray(points, 3 * index[t + 2]!);
    volume += a.dot(b.cross(c)) / 6;
  }
  expect(volume).toBeGreaterThan(0);
  for (const part of parts) expect(crossings(points, part)).toBe(0);
  const uv = geometry.getAttribute("uv")?.array;
  let step = 0;
  for (let i = 0; uv && i < index.length; i++) {
    const next = i % 3 === 2 ? i - 2 : i + 1;
    step = Math.max(step, Math.abs(uv[2 * index[i]!]! - uv[2 * index[next]!]!));
  }
  expect(step).toBeLessThan(0.25);
}

describe("the refined skin", () => {
  it("leaves no hole in the mesh that casts the shadow", () => {
    const { coarseIndex: index, mediumCount } = topology;
    const directed = new Map<number, number>();
    for (let t = 0; t < index.length; t += 3) {
      const a = index[t]!;
      const b = index[t + 1]!;
      const c = index[t + 2]!;
      expect(a).toBeLessThan(mediumCount);
      expect(b).toBeLessThan(mediumCount);
      expect(c).toBeLessThan(mediumCount);
      expect(a !== b && b !== c && c !== a).toBe(true);
      for (const [from, to] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        const key = from * mediumCount + to;
        directed.set(key, (directed.get(key) ?? 0) + 1);
      }
    }
    for (const [key, count] of directed) {
      expect(count).toBe(1);
      const from = Math.floor(key / mediumCount);
      const to = key - from * mediumCount;
      expect(directed.get(to * mediumCount + from)).toBe(1);
    }
  });

  it("does not pass through itself in the folds of a thin old body with a heavy chest", () => {
    const spec = specOf({ breasts: "athletic breasts", ass: "saggy drooping butt" });
    const shape = body({ ...spec, age: 90, height: 145, weight: 32, breast: 1600 });
    const found = crossings(refined(topology, shape.skin, 4), topology.fineIndex, (v) => {
      const x = Math.abs(place[3 * v]!);
      const [y, z] = [place[3 * v + 1]!, place[3 * v + 2]!];
      // Include both lips of the fold and the medial arm behind the insertion.
      const armpit = x >= 0.1 && x <= 0.36 && y >= 1.04 && y <= 1.4 && z >= -0.11 && z <= 0.12;
      const underChest = x < 0.16 && y > 1.05 && y < 1.15 && z > 0.04;
      const cleft = x < 0.04 && y > 0.68 && y < 0.795 && z < -0.02;
      return armpit || underChest || cleft;
    });
    expect(found).toBe(0);
  });

  it("carries what is attached to it exactly, however it is bent", () => {
    const { skin } = body(CURVY);
    const [x, y] = [0.105, 1.24];
    const { stencil } = anchorOnSurface(model, skin, x, y);
    const moved = skin.slice();
    for (let i = 0; i < moved.length; i += 4) {
      moved[i]! += 0.09 * (skin[i + 1]! - y);
      moved[i + 1]! += 0.011 * Math.sin(22 * skin[i]!);
      moved[i + 2]! += 0.015 * Math.cos(32 * skin[i + 1]! + 7 * skin[i]!);
    }
    const points = refined(topology, moved, 4);
    // The refined triangle in front over the same place of the template.
    const at = new THREE.Vector3();
    const weights = new THREE.Vector3();
    const corner = (from: Float32Array, v: number) => new THREE.Vector3().fromArray(from, 3 * v);
    let nearest = Infinity;
    for (let t = 0; t < topology.fineIndex.length; t += 3) {
      const own = topology.fineIndex.subarray(t, t + 3);
      const [a, b, c] = Array.from(own, (v) => corner(place, v)) as [
        THREE.Vector3,
        THREE.Vector3,
        THREE.Vector3,
      ];
      if (a.z < 0.08 || Math.hypot(a.x - x, a.y - y) > 0.01) continue;
      for (const p of [a, b, c]) p.z = 0;
      if (!THREE.Triangle.getBarycoord(at.set(x, y, 0), a, b, c, weights)) continue;
      if (Math.min(...weights.toArray()) < -1e-6) continue;
      const [p, q, r] = Array.from(own, (v) => corner(points, v)) as [
        THREE.Vector3,
        THREE.Vector3,
        THREE.Vector3,
      ];
      at.set(0, 0, 0)
        .addScaledVector(p, weights.x)
        .addScaledVector(q, weights.y)
        .addScaledVector(r, weights.z);
      const frame = attachmentFrame(moved, stencil);
      nearest = Math.min(nearest, at.distanceTo(new THREE.Vector3().fromArray(frame, 12)));
    }
    expect(nearest).toBeLessThan(1e-5);
  });
});

describe("the attached anatomy", () => {
  it.each(["inverted", "puffy", "prominent"] as const)(
    "shapes sound %s nipples in every state",
    (shape) => {
      const { skin, bust, areolaRadius, nipple } = body(CURVY);
      const { nipples } = specOf({ breasts: `${shape} nipples` }).intimate;
      expect(nipples.shape).toBe(shape);
      const spec = { ...CURVY, intimate: { ...CURVY.intimate, nipples } };
      const anchors = [
        anchorOnSurface(model, skin, nipple[0], nipple[1]),
        anchorOnSurface(model, skin, -nipple[0], nipple[1]),
      ] as const;
      const rig = createNipples(anchors, { nipple, areolaRadius, bust }, spec, "relaxed", material);
      const heights = (["relaxed", "aroused"] as const).map((state) => {
        rig.update(state);
        expectSound(rig.shown.geometry);
        const tip = new THREE.Vector3().fromBufferAttribute(
          rig.shown.geometry.getAttribute("position"),
          NIPPLE_RINGS * NIPPLE_SEGS + 1,
        );
        return tip
          .sub(new THREE.Vector3(...anchors[0].pos))
          .dot(new THREE.Vector3(...anchors[0].N));
      }) as [number, number];
      expect(heights[1]).toBeGreaterThan(heights[0]);
      if (shape === "inverted") expect(heights[0]).toBeLessThan(0);
    },
  );

  it("responds across the puffiness and inversion sliders without a jump at 25%", () => {
    for (const shape of ["classic", "puffy", "flat", "inverted"] as const) {
      const at = (value: number) => {
        const nipples = { ...CURVY.intimate.nipples, shape, inversion: value, puffiness: value };
        const spec = { ...CURVY, intimate: { ...CURVY.intimate, nipples } };
        const { height, metrics } = nippleSideDimensions(spec, 0.6, 0.025, "relaxed", 1);
        return { relief: height - metrics.invertDip, dome: metrics.areolaDomeLift };
      };
      let prev = at(0);
      for (const value of [0.05, 0.25, 0.26, 0.8, 1]) {
        const next = at(value);
        expect(next.dome).toBeGreaterThan(prev.dome);
        expect(next.relief).toBeLessThan(prev.relief);
        if (value === 0.26) expect(prev.relief - next.relief).toBeLessThan(0.001);
        prev = next;
      }
    }
  });

  it("shapes a sound male pelvis that grows with its state", () => {
    const spec = { ...MAN, intimate: specOf({ genitals: "uncut, 7.5 inches" }, "male").intimate };
    const rig = createMalePelvis(model, body(MAN).skin, spec, "cold", material);
    // The scrotum starts inside the shaft's root.
    const shaft = 3 * 2 * SHAFT_RINGS * SHAFT_SEGS;
    const reach = (["cold", "aroused"] as const).map((state) => {
      rig.update(state);
      const index = rig.shown.geometry.getIndex()!.array;
      expectSound(rig.shown.geometry, [index.slice(0, shaft), index.slice(shaft)]);
      rig.shown.geometry.computeBoundingBox();
      return rig.shown.geometry.boundingBox!.max.z;
    }) as [number, number];
    expect(reach[1]).toBeGreaterThan(reach[0] + 0.04);
  });

  it.each([
    "closed vulva, tucked labia",
    "butterfly labia, prominent clitoris",
    "asymmetric labia",
  ])("shapes a sound female pelvis in every state: %s", (genitals) => {
    const spec = { ...CURVY, intimate: specOf({ genitals }).intimate };
    const bed = vulvaBed(new THREE.Matrix4());
    const rig = createFemalePelvis(model, body(CURVY).skin, spec, "relaxed", material, bed);
    for (const state of ["relaxed", "aroused"] as const) {
      rig.update(state);
      // The shadow's mesh has the same points with a quarter of the triangles.
      expectSound(rig.shown.geometry, [rig.caster.geometry.getIndex()!.array]);
    }
  });

  it("leaves no gap between the skin and the opening under pressure", () => {
    const { skin } = body(CURVY);
    const bed = vulvaBed(new THREE.Matrix4());
    const rig = createFemalePelvis(model, skin, CURVY, "relaxed", material, bed);
    const hips = new THREE.Matrix4().makeRotationX(0.7);
    const leg = hips.clone().multiply(new THREE.Matrix4().makeTranslation(-0.02, 0, 0));
    for (let i = 0; i < 30; i++) rig.tissue!.step(hips, leg, hips, 1 / 60, i === 0, 0);
    const mount = hips.clone().multiply(rig.tissue!.local);
    const toOpening = rig.opening!.clone().multiply(mount.clone().invert());
    const points = refined(topology, skin, 4);
    for (const [index, moved] of [
      [topology.coarseIndex, hips],
      [topology.fineIndex, mount],
    ] as const) {
      const matrix = toOpening.clone().multiply(moved);
      let hits = 0;
      for (let t = 0; t < index.length; t += 3) {
        const own = index.subarray(t, t + 3);
        const near = Math.abs(place[3 * own[0]!]!) < 0.04;
        if (!near || Math.abs(place[3 * own[0]! + 1]! - 0.77) > 0.055) continue;
        const corners = Array.from(own, (v) =>
          new THREE.Vector3()
            .fromArray(points, 3 * v)
            .applyMatrix4(matrix)
            .toArray(),
        ) as unknown as Triangle;
        if (pierces([0, -1, 0], [0, 1, 0], corners)) hits++;
      }
      expect(hits).toBeGreaterThan(0);
    }
  });

  it("re-anchors outer-majora pubic roots and includes standing thigh contact in joinVulvaPoint", () => {
    const { skin } = body(CURVY);
    const bed = vulvaBed(new THREE.Matrix4());
    const rig = createFemalePelvis(model, skin, CURVY, "relaxed", material, bed);
    const majora = growMajoraPubic(rig.shown.geometry, "natural", CURVY.seed, VULVA_UV_SCALE);
    expect(majora).not.toBeNull();
    rig.update("aroused");
    resnapMajoraPubic(majora!, rig.shown.geometry);
    const pos = rig.shown.geometry.getAttribute("position").array;
    const norm = rig.shown.geometry.getAttribute("normal").array;
    for (let k = 0; k < majora!.count; k++) {
      const a = majora!.triVerts[3 * k]!;
      const b = majora!.triVerts[3 * k + 1]!;
      const c = majora!.triVerts[3 * k + 2]!;
      const u = majora!.bary[2 * k]!;
      const v = majora!.bary[2 * k + 1]!;
      const w0 = 1 - u - v;
      const sx = w0 * pos[3 * a]! + u * pos[3 * b]! + v * pos[3 * c]!;
      const sy = w0 * pos[3 * a + 1]! + u * pos[3 * b + 1]! + v * pos[3 * c + 1]!;
      const sz = w0 * pos[3 * a + 2]! + u * pos[3 * b + 2]! + v * pos[3 * c + 2]!;
      const nx = w0 * norm[3 * a]! + u * norm[3 * b]! + v * norm[3 * c]!;
      const ny = w0 * norm[3 * a + 1]! + u * norm[3 * b + 1]! + v * norm[3 * c + 1]!;
      const nz = w0 * norm[3 * a + 2]! + u * norm[3 * b + 2]! + v * norm[3 * c + 2]!;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const o = 4 * k * majora!.points;
      const dist =
        (majora!.at[o]! - sx) * nx * inv +
        (majora!.at[o + 1]! - sy) * ny * inv +
        (majora!.at[o + 2]! - sz) * nz * inv;
      expect(dist).toBeCloseTo(0.00022, 6);
    }
    // Standing thigh-contact band (`support === 0` outside the vulva apron) still applies lateral contact travel.
    const delta: [number, number, number] = [0, 0, 0];
    joinVulvaPoint(bed, 0.036, 0.77, 0.075, 0.012, 0.77, 0.075, delta);
    expect(delta[0]).toBeGreaterThan(0);

    // State changes recompute active/buried mons root membership in place and restore on reversal.
    const deform = (
      rx: number,
      ry: number,
      rz: number,
      px: number,
      py: number,
      pz: number,
      out: [number, number, number],
    ) => joinVulvaPoint(bed, rx, ry, rz, px, py, pz, out);
    rig.update("relaxed");
    const baseMons = atOnce(
      growPubic(model, skin, "full", "female", CURVY.intimate.vulva, CURVY.seed),
    );
    expect(baseMons).not.toBeNull();
    const snapped = snapPubicToSurface(baseMons!, deform);
    expect(snapped).not.toBeNull();
    const relaxedCount = snapped!.activeCount;
    rig.update("aroused");
    const arousedCount = resnapMonsPubic(baseMons!, snapped!, deform);
    const freshAroused = snapPubicToSurface(baseMons!, deform);
    expect(arousedCount).toBe(freshAroused!.activeCount);
    expect(snapped!.own).toEqual(freshAroused!.own);
    expect(snapped!.at).toEqual(freshAroused!.at);
    rig.update("relaxed");
    expect(resnapMonsPubic(baseMons!, snapped!, deform)).toBe(relaxedCount);
  });
});
