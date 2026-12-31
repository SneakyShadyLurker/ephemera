import { expect, it } from "vitest";
import { sky, skyTexture } from "./daylight.ts";
import { spread } from "./samples.ts";

it("puts exactly one sample into every box of any even cut", () => {
  const count = 64;
  for (const use of [0, 1, 2, 3, 4]) {
    const points = Array.from({ length: count }, (_, i) => spread(i, use));
    for (let wide = 1; wide <= count; wide *= 2) {
      const high = count / wide;
      const boxes = points.map(([u, v]) => Math.floor(u * wide) * high + Math.floor(v * high));
      expect(new Set(boxes).size).toBe(count);
    }
  }
});

it("measures the same light on an open floor as the environment map", () => {
  const { map, floor } = skyTexture();
  map.dispose();
  // Independent cosine-weighted directions over the upper hemisphere.
  const count = 4096;
  let measured = 0;
  for (let i = 0; i < count; i++) {
    const [u, v] = spread(i, 1);
    const [x, z] = [Math.cos(2 * Math.PI * v), Math.sin(2 * Math.PI * v)];
    const r = Math.sqrt(u);
    measured += (sky(r * x, Math.sqrt(1 - u), r * z)[1] * Math.PI) / count;
  }
  expect(Math.abs(measured / floor - 1)).toBeLessThan(0.01);
});
