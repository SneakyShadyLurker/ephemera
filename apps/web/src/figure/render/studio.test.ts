import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Work } from "../body/work.ts";
import { motionSubsteps } from "../sim/dynamic.ts";
import type { Shape } from "../sim/engine.ts";
import { specOf } from "../testing.ts";
import { type Build, buildFigure } from "./figure.ts";
import { Studio } from "./studio.ts";

// The real studio on stand-ins for the body's calculation and the graphics chip.
vi.mock("./figure.ts", async (original) => ({
  ...(await original<typeof import("./figure.ts")>()),
  buildFigure: vi.fn(),
  Figure: class {
    shape?: Shape;
    embody({ shape }: Build) {
      this.shape = shape;
      return { passes: [], scalp: undefined };
    }
    surfacePasses() {
      return [];
    }
    syncAttached() {}
    dispose() {}
  },
}));

vi.mock("../body/brows.ts", async (original) => ({
  ...(await original<typeof import("../body/brows.ts")>()),
  lashes: () => undefined,
}));

const studioOf = (state: object) =>
  Object.assign(Object.create(Studio.prototype), {
    compiling: new Set(),
    life: new AbortController(),
    ...state,
  });

let frames: FrameRequestCallback[];
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => frames.push(draw));
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("devicePixelRatio", 1);
});
afterEach(() => vi.unstubAllGlobals());

it("builds a figure once for each description, and keeps a chat's figure out of the tab's cache", async () => {
  const cache = new Map<string, Build>();
  const guests = new Set();
  const spec = { ...specOf({}), statedAdult: true };
  const studio: Studio = studioOf({
    stock: { engine: { model: null } },
    scans: Promise.resolve({ pores: new THREE.Texture() }),
    atlas: {},
    renderer: { compileComputeAsync: async () => {} },
    darkroom: { counting: null },
    rehearsed: new Set([`skin:${spec.intimate.anatomy}`]),
    scene: { add() {} },
    figures: new Map(),
    built: new Map(),
    cache,
    guests,
  });
  const building = vi.mocked(buildFigure);
  building.mockImplementation(function* (_engine, { height }): Work<Build> {
    yield;
    if (height === 150) throw new Error("Body solve failed");
    return { shape: { height } } as Build;
  });
  const { signal } = new AbortController();
  const portrait = {
    kind: "gnm-coefficients",
    coefficients: [0.5],
    portrait: {
      kind: "gnm",
      local: new Uint16Array(),
      offsets: new Float32Array(),
      seam: new Uint8Array(),
    },
  } as const;
  const invite = (of: FigureSpec, face?: typeof portrait) => studio.invite("one", of, signal, face);

  await expect(invite({ ...spec, statedAdult: false })).rejects.toThrow("explicit adult age");
  const card = await invite(spec);
  expect(await invite(spec)).toBe(card);
  const matched = await invite(spec, portrait);
  expect(matched).not.toBe(card);
  expect(building).toHaveBeenCalledTimes(2);
  expect(cache.size).toBe(2);
  // Back and forth between the card and the match, both come from the tab.
  expect(await invite(spec)).toBe(card);
  expect(await invite(spec, portrait)).toBe(matched);
  expect(building).toHaveBeenCalledTimes(2);

  await expect(invite({ ...spec, height: 150 })).rejects.toThrow("Body solve failed");
  expect(studio.knows("one", spec, portrait)).toBe(true);
  const live = await invite({ ...spec, liveCast: true });
  expect(await invite({ ...spec, liveCast: true })).toBe(live);
  expect(cache.size).toBe(2);
  expect(guests.size).toBe(1);
});

it("draws the frame that a late shader held up", async () => {
  const studio = studioOf({ blocked: false, samples: 64, frame: 0, last: 0 }) as {
    blocked: boolean;
    trackCompile(work: Promise<void>): Promise<void>;
    wake(): void;
    tick(time: number): void;
  };
  const shader = Promise.withResolvers<void>();
  const compiled = studio.trackCompile(shader.promise);
  studio.wake();
  frames.shift()?.(16);
  expect(studio.blocked).toBe(true);
  expect(frames).toHaveLength(0);
  shader.resolve();
  await compiled;
  expect(frames).toHaveLength(1);
});

it.each([
  [15, 1],
  [59.94, 1],
  [144, 1],
  [360, 1],
  [60, 0.25],
] as const)("moves people for a second at %d Hz and %dx speed", async (hz, speed) => {
  const steps: number[] = [];
  const studio = studioOf({
    blocked: false,
    canvas: { clientWidth: 800, clientHeight: 600 },
    last: 0,
    motion: "idle",
    motionTime: 0,
    motionAccum: 0,
    motionPrimed: true,
    clothed: true,
    pose: "front",
    shown: ["one"],
    figures: new Map([
      [
        "one",
        {
          needsMotionSync: () => false,
          stepMotion: (_r: unknown, _m: unknown, _t: number, dt: number) => steps.push(dt),
          publishDisplay: () => false,
          sievesFor: () => [],
          away: () => 2,
        },
      ],
    ]),
    orbit: {
      yaw: 0,
      goal: {},
      update: () => false,
      stepTurn: () => false,
      fingertip: { track() {} },
    },
    renderer: { updateFrame() {} },
    darkroom: { width: 800, height: 600, focus: {}, resize: () => false, expose() {} },
    camera: new THREE.PerspectiveCamera(),
    pixel: {},
    lightSample: { value: new THREE.Vector2() },
    viewProj: new THREE.Matrix4(),
    frustum: { setFromProjectionMatrix() {} },
    activeFigures: [],
    activeSieves: [],
    computeBatch: [],
    bar: 56,
    room: { light: { shadow: {} }, frame() {} },
    samples: 0,
    pending: 0,
    frame: 0,
    device: { queue: { onSubmittedWorkDone: async () => {} } },
    nearest: () => 0.05,
  });
  studio.setMotion("idle", false, speed === 0.25);
  const count = Math.ceil(hz);
  for (let frame = 1; frame <= count; frame++) {
    studio.tick(Math.min(1000, (1000 * frame) / hz));
    await Promise.resolve();
  }
  expect(steps.reduce((sum, dt) => sum + motionSubsteps(dt), 0)).toBe(240 * speed);
  expect(studio.motionTime).toBeCloseTo(speed, 9);
});
