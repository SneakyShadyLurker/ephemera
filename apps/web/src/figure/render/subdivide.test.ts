import { describe, expect, it } from "vitest";
import { atOnce } from "../body/work.ts";
import {
  applyLevel3,
  composeLevels,
  type Level,
  subdivide,
  subdivideRegion,
  triangles,
} from "./subdivide.ts";

const CUBE = Uint32Array.from([
  0, 1, 2, 3, 7, 6, 5, 4, 0, 4, 5, 1, 1, 5, 6, 2, 2, 6, 7, 3, 3, 7, 4, 0,
]);
const CORNERS = Float32Array.from([
  -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
]);
const pointsOf = (level: Level, from: Float32Array) => {
  const flat = applyLevel3(level, from);
  return Array.from({ length: level.count }, (_, v) => [...flat.subarray(3 * v, 3 * v + 3)]);
};

describe("a refined mesh", () => {
  it("follows Catmull and Clark on a cube, a single refined side like the whole", () => {
    const full = atOnce(subdivide(CUBE, 8));
    const points = pointsOf(full, CORNERS);
    // A corner of three quads moves to 5/9 of the way out, an edge's middle to 3/4, a side's stays.
    expect(points[6]).toEqual([5 / 9, 5 / 9, 5 / 9].map((value) => expect.closeTo(value, 6)));
    const far = points.map((point) => Math.hypot(...point));
    expect(far.filter((value) => Math.abs(value - Math.hypot(0.75, 0.75)) < 1e-6)).toHaveLength(12);
    expect(far.filter((value) => Math.abs(value - 1) < 1e-6)).toHaveLength(6);
    const side = atOnce(subdivideRegion(CUBE, 8, Uint8Array.of(1, 0, 0, 0, 0, 0)));
    const local = pointsOf(side, CORNERS);
    expect(Array.from(side.quads, (v) => local[v])).toEqual(
      Array.from(full.quads.subarray(0, 16), (v) => points[v]),
    );
  });

  it("keeps an open rim on its own curve", () => {
    // Three quads in a row.
    const strip = Uint32Array.from([0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6]);
    const flat = Float32Array.from(
      [0, 1, 2, 3, 0, 1, 2, 3].flatMap((x, i) => [x, i < 4 ? 0 : 1, 0]),
    );
    const points = pointsOf(atOnce(subdivide(strip, 8)), flat);
    expect(points[1]).toEqual([1, 0, 0].map((value) => expect.closeTo(value, 6)));
    expect(points[6]).toEqual([2, 1, 0].map((value) => expect.closeTo(value, 6)));
  });

  it("stays closed where finer patches meet coarser ones, one inside the other", () => {
    const one = atOnce(subdivide(CUBE, 8));
    const two = atOnce(subdivide(one.quads, one.count));
    const coarse = applyLevel3(two, applyLevel3(one, CORNERS));
    const above = ({ quads }: Level, points: Float32Array, z: number) =>
      Uint8Array.from({ length: quads.length / 4 }, (_, q) => {
        const corners = [...quads.subarray(4 * q, 4 * q + 4)];
        return Number(corners.reduce((sum, v) => sum + points[3 * v + 2]!, 0) > 4 * z);
      });
    const three = atOnce(subdivideRegion(two.quads, two.count, above(two, coarse, 0.1)));
    const fine = applyLevel3(three, coarse);
    const four = atOnce(
      subdivideRegion(three.quads, three.count, above(three, fine, 0.45), three.interiorChild),
    );
    const sequential = applyLevel3(four, fine);
    applyLevel3(atOnce(composeLevels(three, four)), coarse).forEach((value, i) => {
      expect(Math.abs(value - sequential[i]!)).toBeLessThan(1e-6);
    });
    const mesh = [...three.frozenTris, ...four.frozenTris, ...triangles(four.quads)];
    const open = new Set<string>();
    for (let i = 0; i < mesh.length; i++) {
      const [a, b] = [mesh[i], mesh[i % 3 === 2 ? i - 2 : i + 1]];
      if (!open.delete(`${b}:${a}`)) open.add(`${a}:${b}`);
    }
    expect(open.size).toBe(0);
  });
});
