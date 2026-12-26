import { describe, expect, it, vi } from "vitest";
import { edgesOf } from "./model.ts";
import { earlier, readFile, receive, squeeze, unsqueeze, writeFile } from "./packing.ts";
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

describe("the body model's file on its way here", () => {
  const head = { steps: {}, counts: {}, joints: [], regions: [] };
  const mesh = Uint32Array.from({ length: 5000 }, (_, i) => i * 7);
  const rest = Uint8Array.from({ length: 90_001 }, (_, i) => i % 251);
  const whole = writeFile(head, { mesh, rest });
  /** The file in pieces of `size` bytes; the last ones wait for `open`. */
  const inPieces = (size: number, open: Promise<void>, until = whole.length) =>
    new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let at = 0; at < until; at += size) {
          if (at > whole.length / 2) await open;
          controller.enqueue(whole.slice(at, Math.min(until, at + size)));
        }
        controller.close();
      },
    });

  it.each([1000, 3, whole.length])(
    "can be read from its first part on, %i bytes at a time",
    async (size) => {
      const open = Promise.withResolvers<void>();
      if (size === whole.length) open.resolve();
      const { file, rest: others } = await receive(inPieces(size, open.promise), "mesh");
      expect(file.part("mesh", "Uint32Array")).toEqual(mesh);
      open.resolve();
      await others;
      expect(file.part("rest", "Uint8Array")).toEqual(rest);
    },
  );

  it("says so when it ends too soon", async () => {
    const { rest: others } = await receive(
      inPieces(1000, Promise.resolve(), whole.length - 500),
      "mesh",
    );
    await expect(others).rejects.toThrow("too soon");
    await expect(receive(inPieces(10, Promise.resolve(), 60), "mesh")).rejects.toThrow("too soon");
  });
});

describe("a mesh's edges", () => {
  it.each([3, 4] as const)(
    "are named once each, in the order of its faces of %i corners",
    (corners) => {
      const faces = Uint32Array.from({ length: 60 * corners }, (_, i) => {
        const [face, corner] = [Math.floor(i / corners), i % corners];
        return (face * 5 + corner * (1 + (face % 3))) % 40;
      });
      const seen = new Map<string, number[]>();
      for (let i = 0; i < faces.length; i++) {
        const [a, b] = [faces[i]!, faces[i - (i % corners) + ((i + 1) % corners)]!];
        const name = [Math.min(a, b), Math.max(a, b)].join();
        if (!seen.has(name)) seen.set(name, [a, b]);
      }
      expect([...edgesOf(faces, 40, corners)]).toEqual([...seen.values()].flat());
    },
  );
});

describe("long calculations", () => {
  it("let what came in meanwhile be heard between two slices", async () => {
    const order: string[] = [];
    const queue: (() => void)[] = [];
    // A page's tasks, one after another: `yield` jumps the queue, `postTask` joins it.
    const run = () => queue.shift()?.();
    vi.stubGlobal("scheduler", {
      yield: () => new Promise<void>((resolve) => queue.unshift(resolve)),
      postTask: (task: () => void) =>
        new Promise<void>((resolve) => {
          queue.push(() => {
            task();
            resolve();
          });
        }),
    });
    const slow = function* () {
      for (let slice = 0; slice < 3; slice++) {
        const until = performance.now() + 10;
        while (performance.now() < until);
        order.push("slice");
        if (slice === 0) queue.push(() => order.push("download"));
        yield;
      }
      return undefined;
    };
    const done = paced(slow(), new AbortController().signal);
    let over = false;
    void done.then(() => {
      over = true;
    });
    while (!over) {
      await Promise.resolve();
      run();
    }
    expect(order.indexOf("download")).toBe(1);
    vi.unstubAllGlobals();
  });

  it("stop between two slices once nobody waits for them", async () => {
    vi.stubGlobal("scheduler", { postTask: async (task: () => void) => task() });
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
