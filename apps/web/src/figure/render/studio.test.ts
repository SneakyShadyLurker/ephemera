import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Work } from "../body/work.ts";
import { motionSubsteps } from "../sim/dynamic.ts";
import type { Shape } from "../sim/engine.ts";
import { specOf } from "../testing.ts";
import { type Build, buildFigure } from "./figure.ts";
import { Orbit } from "./orbit.ts";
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
  building.mockImplementation(function* (_engine, subject): Work<Build> {
    yield;
    const { height } = subject;
    if (height === 150) throw new Error("Body solve failed");
    return { spec: subject, shape: { height } } as Build;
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

it("fits a staggered Standing group in a chat column and restores stride room for movement", () => {
  const canvas = {
    dataset: {},
    clientWidth: 280,
    clientHeight: 850,
    addEventListener() {},
  } as unknown as HTMLCanvasElement;
  const camera = new THREE.PerspectiveCamera(24, canvas.clientWidth / canvas.clientHeight);
  const orbit = new Orbit(camera, canvas, () => {}, new AbortController().signal);
  const person = (height: number, standingHalf: number) => ({
    shape: { height },
    spec: specOf({}),
    standingHalf,
    half: 0.46,
    rowHalf: 0.6,
    group: new THREE.Group(),
    stand(x: number, z: number, mark: number) {
      this.group.position.set(x, 0, z);
      return mark + 1;
    },
  });
  const people = [person(145, 0.32), person(205, 0.54), person(160, 0.39)];
  const shown = ["a", "b", "c"];
  const studio: Studio = studioOf({
    canvas,
    camera,
    orbit,
    shown,
    bar: 56,
    motion: "walk",
    posed() {},
    room: { arrange() {} },
    figures: new Map(shown.map((id, i) => [id, people[i]])),
  });
  studio.setMotion("standing", true);
  orbit.update(0);
  camera.updateMatrixWorld();
  const [left, middle, right] = people.map(({ group }) => group.position) as [
    THREE.Vector3,
    THREE.Vector3,
    THREE.Vector3,
  ];
  expect(middle.z).toBeLessThan(Math.min(left.z, right.z));
  expect(right.x - left.x).toBeLessThan(1.5);
  for (const [i, { group, standingHalf }] of people.entries()) {
    const next = people[i + 1];
    if (next)
      expect(group.position.distanceTo(next.group.position)).toBeGreaterThanOrEqual(
        standingHalf + next.standingHalf - 1e-6,
      );
    for (let angle = 0; angle < 2 * Math.PI; angle += 0.1) {
      const point = new THREE.Vector3(
        standingHalf * Math.cos(angle),
        1,
        standingHalf * Math.sin(angle),
      );
      expect(Math.abs(point.add(group.position).project(camera).x)).toBeLessThan(1);
    }
  }
  // Taking over a tilted preset keeps the image still. Zoom and tilt
  // around the rear sitter, then follow them out to the flat row.
  const before = camera.position.clone();
  orbit.zoom(1);
  orbit.update(2);
  expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
  orbit.zoom(0.01);
  orbit.rotate(0, 0.3);
  orbit.update(2);
  const distanceFromMiddle = () => (camera.position.z - middle.z) / Math.cos(orbit.goal.rise);
  expect(distanceFromMiddle()).toBeCloseTo(0.28);
  studio.setMotion("walk");
  orbit.update(2);
  expect(distanceFromMiddle()).toBeCloseTo(0.28);
  expect(right.x - left.x).toBeGreaterThan(2.4);
  expect([left.z, middle.z, right.z]).toEqual([0, 0, 0]);
});

it.each(["resolves", "rejects"])(
  "unblocks drawing and disposal when a late shader %s",
  async (outcome) => {
    const studio = studioOf({ blocked: false, samples: 64, frame: 0, last: 0 }) as {
      blocked: boolean;
      trackCompile(work: Promise<void>): Promise<void>;
      compiled(): Promise<unknown>;
      wake(): void;
      tick(time: number): void;
    };
    const shader = Promise.withResolvers<void>();
    const compiled = studio.trackCompile(shader.promise);
    const disposal = studio.compiled();
    studio.wake();
    frames.shift()?.(16);
    expect(studio.blocked).toBe(true);
    expect(frames).toHaveLength(0);
    if (outcome === "rejects") {
      const failure = new Error("Shader failed");
      shader.reject(failure);
      await expect(compiled).rejects.toBe(failure);
    } else {
      shader.resolve();
      await compiled;
    }
    await disposal;
    expect(frames).toHaveLength(1);
  },
);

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
