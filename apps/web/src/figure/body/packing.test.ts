import { describe, expect, it, vi } from "vitest";
import { earlier, readFile, squeeze, unsqueeze, writeFile } from "./packing.ts";
import { atOnce, paced } from "./work.ts";

describe("the body model's file", () => {
  // Two quads that share an edge, and a vertex no quad touches.
  const before = earlier([Uint32Array.from([0, 1, 2, 3, 1, 4, 5, 2])], 7);

  it("knows each vertex's neighbours before it, once and in order", () => {
    const lists = [...before.from.subarray(1)].map((end, v) => [
      ...before.to.subarray(before.from[v], end),
    ]);
    // The untouched vertex takes the one before it instead.
    expect(lists).toEqual([[], [0], [1], [0, 2], [1], [2, 4], [5]]);
  });

  it("keeps every direction within half a step", () => {
    const step = 4e-6;
    const directions = Float32Array.from({ length: 2 * 7 * 3 }, (_, i) => 0.05 * Math.sin(i * 1.7));
    const back = atOnce(unsqueeze(squeeze(directions, 7, step, before), 7, before));
    back.forEach((value, i) => {
      expect(Math.abs(value * step - (directions[i] ?? 0))).toBeLessThanOrEqual(step * 0.51);
    });
  });

  it("refuses a difference its two bytes cannot hold", () => {
    expect(() =>
      squeeze(
        Float32Array.from({ length: 21 }, (_, i) => i),
        7,
        1e-6,
        before,
      ),
    ).toThrow();
  });

  it("reads back what it wrote, and nothing of another kind", () => {
    const head = { steps: { a: 0.5 }, counts: { n: 7 }, joints: ["neck"], regions: ["head"] };
    const file = writeFile(head, {
      a: Uint8Array.from([1, 2, 3]),
      b: Float32Array.from([0.25, -8]),
    });
    const { head: read, part } = readFile(file.buffer);
    expect(read).toMatchObject(head);
    expect([...part("a", "Uint8Array")]).toEqual([1, 2, 3]);
    expect([...part("b", "Float32Array")]).toEqual([0.25, -8]);
    expect(() => part("b", "Uint8Array")).toThrow();
  });
});

describe("long calculations", () => {
  it("stop between two slices once nobody waits for them", async () => {
    vi.stubGlobal("scheduler", { yield: () => Promise.resolve() });
    const life = new AbortController();
    let steps = 0;
    const endless = function* () {
      for (;;) {
        if (++steps === 5) life.abort();
        yield;
      }
    };
    await expect(paced(endless(), life.signal)).rejects.toThrow();
    vi.unstubAllGlobals();
  });
});
