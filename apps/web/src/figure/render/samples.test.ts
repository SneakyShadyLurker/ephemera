import { describe, expect, it, vi } from "vitest";
import { sky, skyTexture } from "./light.ts";
import { OrbitSamples, spread } from "./samples.ts";

/** Every way to cut the unit square into `count` equal boxes, a power of two to a side. */
const cuts = (count: number): (readonly [number, number])[] =>
  Array.from({ length: Math.log2(count) + 1 }, (_, k) => [2 ** k, count / 2 ** k]);

it("adds orbit samples only with spare time and backs off on a busy GPU", async () => {
  const budget = new OrbitSamples();
  const idle = { onSubmittedWorkDone: async () => undefined };
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  try {
    expect(budget.count).toBe(1);
    await budget.submitted(idle, 72);
    expect(budget.count).toBe(1);
    await budget.submitted(idle, 96);
    expect(budget.count).toBe(2);
    await budget.submitted(idle, 90);
    expect(budget.count).toBe(2);
    await budget.submitted(idle, 95);
    await budget.submitted(idle, 95);
    expect(budget.count).toBe(4);
    const work = Promise.withResolvers<undefined>();
    const busy = { onSubmittedWorkDone: vi.fn(() => work.promise) };
    const pending = budget.submitted(busy, 96);
    expect(budget.count).toBe(1);
    await budget.submitted(busy, 99);
    expect(busy.onSubmittedWorkDone).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(121);
    work.resolve(undefined);
    await pending;
    expect(budget.count).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

describe("the frames of a still view", () => {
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
    const count = 128;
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
