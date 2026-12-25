import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Fitter } from "../body/fit.ts";
import { type BodyModel, mix } from "../body/model.ts";
import { bodyVolume, compose } from "../body/person.ts";
import { Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { shippedModel, specOf } from "../testing.ts";
import { bareFeetMeshes } from "./feet.ts";
import { type Level, subdivide } from "./subdivide.ts";
import { retractBareFeet } from "./surface.ts";

let model: BodyModel;
let footQuads: Uint32Array;
let footVertMap: Uint32Array;
let one: Level;
let two: Level;
let skins: Readonly<Record<"slim" | "muscular", Float32Array>>;

/** Extracts a compact submesh covering both feet + lower ankles (y < 0.14 m) so 2x Catmull-Clark runs in ~15 ms. */
function extractFootSubmesh(m: BodyModel) {
  const { template: T, skinQuads: Q } = m;
  const keepVert = new Map<number, number>();
  const vertList: number[] = [];
  const quads: number[] = [];
  for (let q = 0; q < Q.length; q += 4) {
    const c = [Q[q]!, Q[q + 1]!, Q[q + 2]!, Q[q + 3]!] as const;
    if (!c.some((v) => T[3 * v + 1]! < 0.14)) continue;
    for (const v of c) {
      let local = keepVert.get(v);
      if (local === undefined) {
        local = vertList.length;
        keepVert.set(v, local);
        vertList.push(v);
      }
      quads.push(local);
    }
  }
  return {
    quads: Uint32Array.from(quads),
    vertMap: Uint32Array.from(vertList),
  };
}

/** Poses a body with Fitter + Poser (feet have zero soft-tissue displacement, matching Engine.build in <50ms). */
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
  const P = poser.standing(body.P, joints)(body.P);
  const floor = fitter.floor(P);
  const out = new Float32Array(4 * m.n);
  for (let v = 0; v < m.n; v++) {
    out[4 * v] = P[3 * v]!;
    out[4 * v + 1] = P[3 * v + 1]! - floor;
    out[4 * v + 2] = P[3 * v + 2]!;
  }
  return out;
}

beforeAll(() => {
  model = shippedModel();
  const sub = extractFootSubmesh(model);
  footQuads = sub.quads;
  footVertMap = sub.vertMap;
  one = atOnce(subdivide(footQuads, footVertMap.length));
  two = atOnce(subdivide(one.quads, one.count));
  skins = {
    slim: posedSkin(model, specOf({ height: "168cm", weight: "60kg", breasts: "EU 75C" })),
    muscular: posedSkin(
      model,
      specOf({ height: "190cm", weight: "98kg", build: "very muscular" }, "male"),
    ),
  };
});

/** Applies one Catmull-Clark level matrix to a packed vec4 vertex buffer on CPU. */
function applyLevel(level: Level, src: Float32Array): Float32Array {
  const dst = new Float32Array(4 * level.count);
  for (let v = 0; v < level.count; v++) {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = level.offset[v]!; i < level.offset[v + 1]!; i++) {
      const idx = 4 * level.index[i]!;
      const w = level.weight[i]!;
      x += src[idx]! * w;
      y += src[idx + 1]! * w;
      z += src[idx + 2]! * w;
    }
    dst[4 * v] = x;
    dst[4 * v + 1] = y;
    dst[4 * v + 2] = z;
  }
  return dst;
}

describe("bare feet geometry and retraction", () => {
  const cases = [
    ["168 cm slim woman", "slim"],
    ["190 cm muscular man", "muscular"],
  ] as const;

  it.each(cases)("keeps adjacent toes separated beyond the interdigital web on %s", (_, key) => {
    const { shown } = bareFeetMeshes(model, skins[key], new THREE.MeshBasicMaterial());
    const pos = shown.geometry.getAttribute("position") as THREE.BufferAttribute;
    // Each toe in feet.ts emits 28 rings * 28 segs + 2 caps = 786 vertices; 5 toes on left (+x) foot first.
    const vertsPerToe = 28 * 28 + 2;
    const toeXRange = (toeIndex: number, zMin: number, zMax: number) => {
      const base = toeIndex * vertsPerToe;
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < vertsPerToe; i++) {
        const z = pos.getZ(base + i);
        if (z < zMin || z > zMax) continue;
        const x = pos.getX(base + i);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      return [minX, maxX] as const;
    };
    let bigTipZ = -Infinity;
    for (let i = 0; i < vertsPerToe; i++) bigTipZ = Math.max(bigTipZ, pos.getZ(i));
    const [, toe0Max] = toeXRange(0, bigTipZ - 0.02, bigTipZ - 0.01);
    const [toe1Min, toe1Max] = toeXRange(1, bigTipZ - 0.02, bigTipZ - 0.01);
    expect(toe1Min).toBeGreaterThan(toe0Max);
    const [toe2Min, toe2Max] = toeXRange(2, bigTipZ - 0.026, bigTipZ - 0.016);
    expect(toe2Min).toBeGreaterThan(toe1Max - 0.0005);
    const [toe3Min] = toeXRange(3, bigTipZ - 0.032, bigTipZ - 0.024);
    expect(toe3Min).toBeGreaterThan(toe2Max - 0.0005);
    shown.geometry.dispose();
  });

  it.each(cases)(
    "keeps forward toe-cap edges monotone in z before and after subdivision on %s",
    (_, key) => {
      const orig = skins[key].slice(0, 4 * model.skinCount);
      const retracted = orig.slice();
      retractBareFeet(model, retracted);

      const checkEdges = (quads: Uint32Array, before: Float32Array, after: Float32Array) => {
        let reversed = 0;
        for (let q = 0; q < quads.length; q += 4) {
          for (let e = 0; e < 4; e++) {
            const a = quads[q + e]!;
            const b = quads[q + ((e + 1) & 3)]!;
            if (Math.abs(before[4 * a]!) < 0.09 || before[4 * a + 1]! > 0.065) continue;
            if (before[4 * a + 2]! < 0.065) continue;
            const dz0 = before[4 * b + 2]! - before[4 * a + 2]!;
            const dx0 = Math.abs(before[4 * b]! - before[4 * a]!);
            if (dz0 <= 0.002 || dx0 > dz0 * 0.5) continue;
            const dz1 = after[4 * b + 2]! - after[4 * a + 2]!;
            if (dz1 < -1e-5) reversed++;
          }
        }
        return reversed;
      };

      const packFoot = (full: Float32Array) => {
        const out = new Float32Array(4 * footVertMap.length);
        for (let i = 0; i < footVertMap.length; i++) {
          const v = footVertMap[i]!;
          out[4 * i] = full[4 * v]!;
          out[4 * i + 1] = full[4 * v + 1]!;
          out[4 * i + 2] = full[4 * v + 2]!;
        }
        return out;
      };
      const origFoot = packFoot(orig);
      const retFoot = packFoot(retracted);
      expect(checkEdges(footQuads, origFoot, retFoot)).toBe(0);
      const origSub = applyLevel(two, applyLevel(one, origFoot));
      const retSub = applyLevel(two, applyLevel(one, retFoot));
      expect(checkEdges(two.quads, origSub, retSub)).toBe(0);
    },
  );

  it("never creates spurious toenail coverage by interpolating across triangle edges", () => {
    const { shown } = bareFeetMeshes(model, skins.slim, new THREE.MeshBasicMaterial());
    const anat = shown.geometry.getAttribute("anat") as THREE.BufferAttribute;
    const index = shown.geometry.getIndex()!;
    const smoothstep = (e0: number, e1: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const nailCoverage = (u: number, v: number, mask: number) => {
      const edge = Math.max(Math.abs(u), Math.abs(v + u * u * Math.sign(v) * 0.24));
      return smoothstep(1.03, 0.96, edge) * smoothstep(0.5, 0.85, mask);
    };

    let spurious = 0;
    for (let t = 0; t < index.count; t += 3) {
      const tri = [index.getX(t), index.getX(t + 1), index.getX(t + 2)] as const;
      for (const [a, b] of [
        [tri[0], tri[1]],
        [tri[1], tri[2]],
        [tri[2], tri[0]],
      ] as const) {
        const ca = nailCoverage(anat.getX(a), anat.getY(a), anat.getZ(a));
        const cb = nailCoverage(anat.getX(b), anat.getY(b), anat.getZ(b));
        if (ca > 0.01 || cb > 0.01) continue;
        // Skip legitimate diagonal chords across a rounded nail corner where both vertices sit inside the dorsal mask (anat.z === 1).
        if (anat.getZ(a) > 0.99 && anat.getZ(b) > 0.99) continue;
        // Across any mask transition or exterior skin edge, interpolation must never produce a spurious nail patch.
        for (const f of [0.12, 0.25, 0.5, 0.75, 0.88]) {
          const u = anat.getX(a) + f * (anat.getX(b) - anat.getX(a));
          const v = anat.getY(a) + f * (anat.getY(b) - anat.getY(a));
          const m = anat.getZ(a) + f * (anat.getZ(b) - anat.getZ(a));
          if (nailCoverage(u, v, m) > 0.05) spurious++;
        }
      }
    }
    expect(spurious).toBe(0);
    shown.geometry.dispose();
  });
});
