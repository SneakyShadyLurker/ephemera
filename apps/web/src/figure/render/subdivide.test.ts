import { describe, expect, it } from "vitest";
import { atOnce } from "../body/work.ts";
import { around, type Level, subdivide, triangles } from "./subdivide.ts";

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
    const points = refine(atOnce(subdivide(CUBE, 8)), CORNERS);
    // A corner of three quads moves to 5/9 of the way out, an edge's middle to 3/4, a side's stays.
    expect(points[6]).toEqual([5 / 9, 5 / 9, 5 / 9].map((value) => expect.closeTo(value, 6)));
    const far = points.map((point) => Math.hypot(...point));
    expect(far.filter((value) => Math.abs(value - Math.hypot(0.75, 0.75)) < 1e-6)).toHaveLength(12);
    expect(far.filter((value) => Math.abs(value - 1) < 1e-6)).toHaveLength(6);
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
});
