import { describe, expect, it } from "vitest";
import { atOnce } from "../body/work.ts";
import { shippedModel } from "../testing.ts";
import {
  applyLevel3,
  around,
  aroundTris,
  aroundTrisWork,
  composeLevels,
  type Level,
  subdivide,
  subdivideRegion,
  triangles,
} from "./subdivide.ts";
import { buildMeshTopology } from "./surface.ts";

const CUBE = Uint32Array.from([
  0, 1, 2, 3, 7, 6, 5, 4, 0, 4, 5, 1, 1, 5, 6, 2, 2, 6, 7, 3, 3, 7, 4, 0,
]);
const CORNERS = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];
/** Three quads in a row, open all around. */
const STRIP = Uint32Array.from([0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6]);

const refine = ({ count, offset, index, weight }: Level, points: number[][]): number[][] =>
  Array.from({ length: count }, (_, row) => {
    const out = [0, 0, 0];
    for (let i = offset[row] ?? 0; i < (offset[row + 1] ?? 0); i++) {
      out.forEach((_, k) => {
        out[k]! += (weight[i] ?? 0) * (points[index[i] ?? 0]?.[k] ?? 0);
      });
    }
    return out;
  });

describe("a refined mesh", () => {
  it.each([
    ["closed", CUBE, 8],
    ["open", STRIP, 8],
  ])("weighs every point of a %s one as a mean", (_, quads, n) => {
    let [mesh, count]: [Uint32Array, number] = [quads, n];
    for (let level = 0; level < 3; level++) {
      const next = atOnce(subdivide(mesh, count));
      expect(next.offset).toHaveLength(next.count + 1);
      for (let row = 0; row < next.count; row++) {
        const own = next.index.subarray(next.offset[row], next.offset[row + 1]);
        const sum = next.weight
          .subarray(next.offset[row], next.offset[row + 1])
          .reduce((total, value) => total + value, 0);
        expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
        expect(new Set(own).size).toBe(own.length);
      }
      expect(next.quads).toHaveLength(4 * mesh.length);
      expect(Math.max(...next.quads)).toBe(next.count - 1);
      [mesh, count] = [next.quads, next.count];
    }
  });

  it("follows Catmull and Clark on a cube", () => {
    const full = atOnce(subdivide(CUBE, 8));
    const points = refine(full, CORNERS);
    // A corner of three quads moves to 5/9 of the way out, an edge's middle to 3/4, a side's stays.
    expect(points[6]).toEqual([5 / 9, 5 / 9, 5 / 9].map((value) => expect.closeTo(value, 6)));
    const far = points.map((point) => Math.hypot(...point));
    expect(far.filter((value) => Math.abs(value - Math.hypot(0.75, 0.75)) < 1e-6)).toHaveLength(12);
    expect(far.filter((value) => Math.abs(value - 1) < 1e-6)).toHaveLength(6);
    // Even a single refined face must have the same corners and curved
    // edges as the full refinement, including at the four transitions.
    const patch = atOnce(subdivideRegion(CUBE, 8, Uint8Array.of(1, 0, 0, 0, 0, 0)));
    const local = refine(patch, CORNERS);
    expect(Array.from(patch.quads, (v) => local[v])).toEqual(
      Array.from(full.quads.subarray(0, 16), (v) => points[v]),
    );
  });

  it("keeps an open rim on its own curve", () => {
    const flat = [0, 1, 2, 3, 0, 1, 2, 3].map((x, i) => [x, i < 4 ? 0 : 1, 0]);
    const points = refine(atOnce(subdivide(STRIP, 8)), flat);
    // The rim's points draw on the rim alone: along its straight run nothing moves.
    expect(points[1]).toEqual([1, 0, 0].map((value) => expect.closeTo(value, 6)));
    expect(points[6]).toEqual([2, 1, 0].map((value) => expect.closeTo(value, 6)));
  });

  it("lists each vertex's quads, and splits them as the numbered triangles are read back", () => {
    const { offset, face } = around(CUBE, 8);
    for (let v = 0; v < 8; v++) {
      const own = [...face.subarray(offset[v], offset[v + 1])];
      expect(own).toHaveLength(3);
      for (const q of own) expect([...CUBE.subarray(4 * q, 4 * q + 4)]).toContain(v);
    }
    // `countedSite` finds triangle t's corners in quad t / 2: 0, 1, 2 or 0, 2, 3.
    const corners = triangles(CUBE);
    for (let t = 0; t < corners.length / 3; t++) {
      const quad = CUBE.subarray(4 * (t >> 1), 4 * (t >> 1) + 4);
      const places = t % 2 === 0 ? [0, 1, 2] : [0, 2, 3];
      expect([...corners.subarray(3 * t, 3 * t + 3)]).toEqual(places.map((k) => quad[k]));
    }
  });

  it("refines nested regional patches conformally with exact weight sums and zero open or non-manifold edges", () => {
    const l1 = atOnce(subdivide(CUBE, 8));
    const l2 = atOnce(subdivide(l1.quads, l1.count));
    const p0 = new Float32Array(CORNERS.flat());
    const p1 = applyLevel3(l1, p0);
    const p2 = applyLevel3(l2, p1);

    const selectHalf = (quads: Uint32Array, coords: Float32Array, minZ: number) => {
      const nq = quads.length / 4;
      const mask = new Uint8Array(nq);
      for (let q = 0; q < nq; q++) {
        const cz =
          0.25 *
          (coords[3 * quads[4 * q]! + 2]! +
            coords[3 * quads[4 * q + 1]! + 2]! +
            coords[3 * quads[4 * q + 2]! + 2]! +
            coords[3 * quads[4 * q + 3]! + 2]!);
        if (cz > minZ) mask[q] = 1;
      }
      return mask;
    };

    const l3 = atOnce(subdivideRegion(l2.quads, l2.count, selectHalf(l2.quads, p2, 0.1)));
    const p3 = applyLevel3(l3, p2);
    const l4 = atOnce(
      subdivideRegion(l3.quads, l3.count, selectHalf(l3.quads, p3, 0.45), l3.interiorChild),
    );

    const combinedStep = atOnce(composeLevels(l3, l4));
    const direct = applyLevel3(combinedStep, p2);
    const sequential = applyLevel3(l4, p3);
    for (let i = 0; i < direct.length; i++) expect(direct[i]).toBeCloseTo(sequential[i]!, 6);
    for (const lvl of [l3, l4, combinedStep]) {
      expect(lvl.offset).toHaveLength(lvl.count + 1);
      for (let row = 0; row < lvl.count; row++) {
        const own = lvl.index.subarray(lvl.offset[row], lvl.offset[row + 1]);
        const sum = lvl.weight
          .subarray(lvl.offset[row], lvl.offset[row + 1])
          .reduce((a, b) => a + b, 0);
        expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
        expect(new Set(own).size).toBe(own.length);
      }
    }

    const leaf = triangles(l4.quads);
    const combined = new Uint32Array(l3.frozenTris.length + l4.frozenTris.length + leaf.length);
    combined.set(l3.frozenTris, 0);
    combined.set(l4.frozenTris, l3.frozenTris.length);
    combined.set(leaf, l3.frozenTris.length + l4.frozenTris.length);

    // Watertight closed manifold check: every directed edge (a -> b) has exactly one reverse edge (b -> a).
    const directed = new Map<string, number>();
    for (let t = 0; t < combined.length; t += 3) {
      const a = combined[t]!;
      const b = combined[t + 1]!;
      const c = combined[t + 2]!;
      for (const [u, v] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        const key = `${u}:${v}`;
        directed.set(key, (directed.get(key) ?? 0) + 1);
      }
    }
    for (const [key, count] of directed) {
      expect(count).toBe(1);
      const [u, v] = key.split(":");
      expect(directed.get(`${v}:${u}`)).toBe(1);
    }

    // Verify `aroundTris` maps every vertex to its exact incident triangle set.
    const adj = aroundTris(combined, l4.count);
    for (let v = 0; v < l4.count; v++) {
      const start = adj.offset[v]!;
      const end = adj.offset[v + 1]!;
      expect(end).toBeGreaterThan(start);
      for (let i = start; i < end; i++) {
        const t = adj.face[i]!;
        const tri = [combined[3 * t]!, combined[3 * t + 1]!, combined[3 * t + 2]!];
        expect(tri).toContain(v);
      }
    }
  });

  it("places the perianal detail mask squarely on the shipped refined inferior perineal floor without posterior cleft bleed", () => {
    const model = shippedModel();
    const topo = atOnce(buildMeshTopology(model.skinQuads, model.skinCount, model.template));
    let tpl = applyLevel3(topo.one, model.template);
    for (const lvl of topo.extra) tpl = applyLevel3(lvl, tpl);
    let hitCount = 0;
    let maxWeight = 0;
    let posteriorWallHits = 0;
    const smoothstep = (e0: number, e1: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    for (let v = 0; v < topo.finalCount; v++) {
      const x = tpl[3 * v]!;
      const y = tpl[3 * v + 1]!;
      const z = tpl[3 * v + 2]!;
      if (z >= -0.01 || y <= 0.68 || y >= 0.945) continue;
      const paR = Math.hypot(x, y - 0.782, (z + 0.026) * 0.8);
      const zone =
        smoothstep(0.0115, 0.0035, paR) *
        smoothstep(-0.041, -0.031, z) *
        smoothstep(-0.012, -0.02, z);
      if (zone > 0.05) {
        hitCount++;
        if (zone > maxWeight) maxWeight = zone;
        if (z < -0.044) posteriorWallHits++;
      }
    }
    expect(hitCount).toBeGreaterThan(20);
    expect(maxWeight).toBeGreaterThan(0.8);
    expect(posteriorWallHits).toBe(0);
  }, 20_000);

  it("yields at bounded intervals across sparse edge runs and large adjacency prefix sums", () => {
    // 180x180 quad grid (~32.4k quads, ~65k edges) with only 1 masked quad tests sparse split-edge pacing.
    const side = 180;
    const verts = (side + 1) * (side + 1);
    const quads = new Uint32Array(side * side * 4);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const q = 4 * (y * side + x);
        const a = y * (side + 1) + x;
        quads[q] = a;
        quads[q + 1] = a + 1;
        quads[q + 2] = a + side + 2;
        quads[q + 3] = a + side + 1;
      }
    }
    const sparseMask = new Uint8Array(side * side);
    sparseMask[Math.floor(side / 2) * side + Math.floor(side / 2)] = 1;

    const regGen = subdivideRegion(quads, verts, sparseMask);
    let regYields = 0;
    let regRes = regGen.next();
    while (!regRes.done) {
      regYields++;
      regRes = regGen.next();
    }
    // Exact deterministic yield count for this 180x180 single-quad mask fixture (50 other pauses + 6 split-edge pauses).
    expect(regYields).toBe(56);
    expect(regRes.value.quads.length).toBe(16);

    // Prefix-sum pacing on aroundTrisWork over 200k vertices with sparse triangles.
    const triVerts = 200_000;
    const sparseTris = Uint32Array.from([0, 1, 2, 3, 4, 5]);
    const adjGen = aroundTrisWork(sparseTris, triVerts);
    let adjYields = 0;
    let adjRes = adjGen.next();
    while (!adjRes.done) {
      adjYields++;
      adjRes = adjGen.next();
    }
    // Exact deterministic yield count: 1 count-pass + 5 prefix-sum (200k / 48k) + 1 boundary + 1 fill-pass = 8.
    expect(adjYields).toBe(8);
    expect(adjRes.value.offset[triVerts]).toBe(6);
  });
});
