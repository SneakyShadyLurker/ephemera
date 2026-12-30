import { describe, expect, it } from "vitest";
import { sky, skyTexture } from "./daylight.ts";
import { spread } from "./samples.ts";

/** Every way to cut the unit square into `count` equal boxes, a power of two to a side. */
const cuts = (count: number): (readonly [number, number])[] =>
  Array.from({ length: Math.log2(count) + 1 }, (_, k) => [2 ** k, count / 2 ** k]);

describe("subpixel and lighting samples", () => {
  it.each([4, 16, 64, 128])("put exactly one of %i points in every box of any cut", (count) => {
    for (const use of [0, 1, 2, 3, 4]) {
      const points = Array.from({ length: count }, (_, i) => spread(i, use));
      for (const [wide, high] of cuts(count)) {
        const boxes = new Set(
          points.map(([u, v]) => Math.floor(u * wide) * high + Math.floor(v * high)),
        );
        expect(boxes.size).toBe(count);
      }
    }
  });

  it("move their uses independently of each other", () => {
    const along = (use: number) => Array.from({ length: 256 }, (_, i) => spread(i, use)[0] - 0.5);
    const together = (a: number[], b: number[]) =>
      a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0) / (a.length / 12);
    expect(together(along(0), along(0))).toBeCloseTo(1, 1);
    for (const use of [1, 2, 3, 4]) {
      expect(Math.abs(together(along(0), along(use)))).toBeLessThan(0.2);
    }
  });

  it("measure the same light on an open floor as the environment map", () => {
    const { map, floor } = skyTexture();
    // Independent cosine-weighted directions over the upper hemisphere.
    const count = 4096;
    let measured = 0;
    for (let i = 0; i < count; i++) {
      const [u, v] = spread(i, 1);
      const x = Math.sqrt(u) * Math.cos(2 * Math.PI * v);
      const z = Math.sqrt(u) * Math.sin(2 * Math.PI * v);
      const y = Math.sqrt(1 - u);
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
      measured += (sky(x, y, z)[1] * Math.PI) / count;
    }
    map.dispose();
    expect(Math.abs(measured / floor - 1)).toBeLessThan(0.01);
  });
});
