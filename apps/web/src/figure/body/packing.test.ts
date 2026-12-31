import { afterEach, describe, expect, it, vi } from "vitest";
import { earlier, readFile, receive, squeeze, unsqueeze, writeFile } from "./packing.ts";
import { atOnce, paced } from "./work.ts";

afterEach(() => vi.unstubAllGlobals());

describe("the body model's file", () => {
  const head = { steps: { a: 0.5 }, counts: { n: 7 }, joints: ["neck"], regions: ["head"] };

  it("keeps every direction within half a step", () => {
    const step = 4e-6;
    const before = earlier([Uint32Array.from([0, 1, 2, 3, 1, 4, 5, 2])], 7);
    const directions = Float32Array.from({ length: 2 * 7 * 3 }, (_, i) => 0.05 * Math.sin(i * 1.7));
    const back = atOnce(unsqueeze(squeeze(directions, 7, step, before), 7, before));
    back.forEach((value, i) => {
      expect(Math.abs(value * step - directions[i]!)).toBeLessThanOrEqual(step * 0.51);
    });
  });

  const mesh = Uint32Array.from({ length: 5000 }, (_, i) => i * 7);
  const others = Uint8Array.from({ length: 90_001 }, (_, i) => i % 251);
  const whole = writeFile(head, { mesh, others });
  /** The file in pieces; those of its second half wait for `open`. */
  const inPieces = (open: Promise<void>, until = whole.length) =>
    new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let at = 0; at < until; at += 1000) {
          if (at > whole.length / 2) await open;
          controller.enqueue(whole.slice(at, Math.min(until, at + 1000)));
        }
        controller.close();
      },
    });

  it("can be read from its first part on while the rest arrives", async () => {
    const open = Promise.withResolvers<void>();
    const { file, rest } = await receive(inPieces(open.promise), "mesh");
    expect(file.part("mesh", "Uint32Array")).toEqual(mesh);
    open.resolve();
    await rest;
    expect(file.part("others", "Uint8Array")).toEqual(others);
    expect(file.head).toMatchObject(head);
    expect(() => readFile(whole.buffer).part("mesh", "Uint8Array")).toThrow();
  });

  it("says so when it ends too soon", async () => {
    const { rest } = await receive(inPieces(Promise.resolve(), whole.length - 500), "mesh");
    await expect(rest).rejects.toThrow("too soon");
  });
});

describe("long calculations", () => {
  it("let what came in meanwhile be heard between two slices", async () => {
    const order: string[] = [];
    const queue: (() => void)[] = [];
    // A page's tasks, one after another: `yield` jumps the queue, `postTask` joins it.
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
    };
    let over = false;
    void paced(slow(), new AbortController().signal).then(() => {
      over = true;
    });
    while (!over) {
      await Promise.resolve();
      queue.shift()?.();
    }
    expect(order.indexOf("download")).toBe(1);
  });

  it("stop between two slices once nobody waits for them", async () => {
    vi.stubGlobal("scheduler", { postTask: async (task: () => void) => task() });
    const life = new AbortController();
    const endless = function* () {
      for (let step = 0; ; step++) {
        if (step === 5) life.abort();
        yield;
      }
    };
    await expect(paced(endless(), life.signal)).rejects.toThrow();
  });
});
