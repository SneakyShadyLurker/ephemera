import { Texture } from "three/webgpu";
import { expect, it, vi } from "vitest";
import { projectPortrait } from "../body/portrait.ts";
import { atOnce } from "../body/work.ts";
import { Engine, type Shape } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { type Build, buildFigure, type Figure } from "./figure.ts";
import { Studio } from "./studio.ts";

// Keep the real Studio invitation and CPU build. Stand in only for GPU resources.
vi.mock("./figure.ts", async (original) => ({
  ...(await original<typeof import("./figure.ts")>()),
  Figure: class {
    shape?: Shape;
    embody(build: Build): ReturnType<Figure["embody"]> {
      this.shape = build.shape;
      return { passes: [], scalp: undefined };
    }
    surfacePasses() {
      return [];
    }
    syncAttached() {}
    dispose() {}
  },
}));

it("keeps supplied landmarks and active cast changes out of the studio's ordinary cache", async () => {
  const engine = new Engine(shippedModel());
  const spec = { ...specOf({ age: "28" }), statedAdult: true };
  const original = atOnce(buildFigure(engine, spec));
  const key = JSON.stringify(spec);
  const cache = { get: vi.fn(() => original), set: vi.fn() };
  const scans = Promise.withResolvers<{ pores: Texture }>();
  const loadScans = vi.spyOn(scans.promise, "then");
  const guests = new Set();
  const figures = new Map([["subject", original]]);
  const built = new Map([["subject", key]]);
  const studio: Studio = Object.assign(Object.create(Studio.prototype), {
    stock: { engine },
    scans: scans.promise,
    renderer: { compileComputeAsync: async () => {} },
    darkroom: { counting: null },
    cache,
    guests,
    figures,
    rehearsed: new Set([`skin:${spec.intimate.anatomy}`]),
    built,
    scene: { add: vi.fn() },
    compiling: new Set(),
    life: new AbortController(),
  });
  const signal = new AbortController().signal;
  const invite = studio.invite.bind(studio, "subject", spec, signal);
  await expect(studio.invite("subject", { ...spec, statedAdult: false }, signal)).rejects.toThrow(
    "explicit adult age",
  );
  expect(cache.get).not.toHaveBeenCalled();
  const marks = projectPortrait(engine.model, original.shape.skin);
  expect(await invite()).toBe(original.shape);
  await expect(invite([])).rejects.toThrow(RangeError);
  await expect(invite({ ...marks, leftEye: marks.rightEye })).rejects.toThrow(RangeError);
  expect(loadScans).not.toHaveBeenCalled();
  // A later failure in a valid build must still cancel the pending GPU work.
  vi.spyOn(engine, "build").mockImplementationOnce(function* () {
    yield;
    throw new Error("Body solve failed");
  });
  await expect(invite(marks)).rejects.toThrow("Body solve failed");
  expect(loadScans).toHaveBeenCalled();
  scans.resolve({ pores: new Texture() });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(guests.size).toBe(0);
  expect(figures.get("subject")).toBe(original);
  const result = await invite({ ...marks, chin: [marks.chin[0], marks.chin[1] + 4] });
  expect(result.skin).not.toEqual(original.shape.skin);
  expect(built.has("subject")).toBe(false);
  const live = { ...spec, liveCast: true as const, pregnancyWeeks: 28 };
  const changed = await studio.invite("subject", live, signal);
  expect(changed.waist).toBeGreaterThan(original.shape.waist);
  expect(await studio.invite("subject", live, signal)).toBe(changed);
  expect(cache.get).not.toHaveBeenCalled();
  expect(cache.set).not.toHaveBeenCalled();
  expect(await invite()).toBe(original.shape);
  expect(cache.get).toHaveBeenCalledWith(key);
  expect(built.get("subject")).toBe(key);
  expect(guests.size).toBe(1);
}, 15000);
