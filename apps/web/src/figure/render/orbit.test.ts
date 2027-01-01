import * as THREE from "three/webgpu";
import { expect, it } from "vitest";
import { clearRayIntervals, Orbit, rayBoxInterval } from "./orbit.ts";
import { Fingertip, type Target } from "./pointer.ts";
import type { Gesture } from "./response.ts";

const head = { minX: -0.1, maxX: 0.1, minY: 1.5, maxY: 1.8, minZ: -0.12, maxZ: 0.12 };

it("keeps a quick flick while picking and discards a late hit after cancellation", async () => {
  const canvas = {
    dataset: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 }),
  } as unknown as HTMLCanvasElement;
  const turns: number[] = [],
    contacts: Gesture[] = [];
  const tip = new Fingertip(canvas, new THREE.PerspectiveCamera(), (dx) => turns.push(dx));
  const strokes: number[] = [];
  const hit: Target = {
    distance: 2,
    take: (hand) => contacts.push(hand),
    finish: (hand) => strokes.push(hand.travel.x),
  };
  const start = { clientX: 240, clientY: 240, timeStamp: 50 };
  for (const [answer, cancel] of [
    [hit, false],
    [null, false],
    [hit, true],
  ] as const) {
    const pick = Promise.withResolvers<Target | null>();
    tip.pick = () => pick.promise;
    tip.start(start);
    tip.key("Blur", false);
    tip.move({ ...start, clientX: 260, timeStamp: 60 });
    if (cancel) tip.cancel();
    else tip.release();
    pick.resolve(answer);
    await pick.promise;
    await Promise.resolve();
  }
  expect(contacts).toHaveLength(1);
  expect(contacts[0]!.released).toBe(true);
  expect(contacts[0]!.speed.x).toBeGreaterThan(0);
  expect(turns).toEqual([20]);
  expect(strokes).toEqual([contacts[0]!.travel.x]);
  expect(strokes[0]).toBeGreaterThan(0);
});

it.each(["left", "right"])("turns only while both buttons are held, %s first", async (first) => {
  const canvas = Object.assign(new EventTarget(), {
    dataset: {},
    clientHeight: 500,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 }),
    setPointerCapture: () => undefined,
  }) as unknown as HTMLCanvasElement;
  const camera = new THREE.PerspectiveCamera();
  const orbit = new Orbit(camera, canvas, () => undefined, new AbortController().signal);
  const contact = Promise.withResolvers<Gesture>();
  orbit.fingertip.pick = async () => ({ distance: 2, take: contact.resolve });
  const mouse = (type: string, buttons: number, clientX: number, button = -1) =>
    canvas.dispatchEvent(
      Object.assign(new Event(type), {
        pointerType: "mouse",
        pointerId: 1,
        buttons,
        button,
        clientX,
        clientY: 250,
      }),
    );
  const [down, other, single] = first === "left" ? ([0, 2, 1] as const) : ([2, 0, 2] as const);
  mouse("pointerdown", single, 250, down);
  const hand = first === "left" ? await contact.promise : undefined;
  // Only the first press and last release get down/up events.
  mouse("pointermove", 3, 250, other);
  mouse("pointermove", 3, 300);
  mouse("pointermove", single, 300, other);
  mouse("pointermove", single, 200);
  mouse("pointerup", 0, 200, down);
  orbit.stepTurn(240);
  expect(orbit.yaw).toBeGreaterThan(0);
  expect(orbit.goal.x).toBe(0);
  if (hand) expect(hand.cancelled).toBe(true);
});

it("comes close to one person of a row past the next one, and never inside a head", () => {
  const camera = new THREE.PerspectiveCamera(24, 1, 0.05, 45);
  const canvas = {
    clientHeight: 800,
    addEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
  } as unknown as HTMLCanvasElement;
  const orbit = new Orbit(camera, canvas, () => undefined, new AbortController().signal);
  // Three heads behind each other along the view.
  orbit.clearance = (view, direction, floor) => {
    const [y, z] = [Math.sin(view.rise), Math.cos(view.rise)];
    const blocked = [-0.76, 0, 0.76].flatMap((offset) => {
      const between = rayBoxInterval(view.x, view.y, view.z - offset, 0, y, z, head, 0.09);
      return between ? [between] : [];
    });
    return clearRayIntervals(view.distance, blocked, direction, floor);
  };
  const far = { rise: 0, distance: 1.2, x: 0, y: 1.68, z: 0 };
  orbit.go(far, false);
  for (let click = 0; click < 6; click++) orbit.zoom(0.8);
  expect(orbit.goal.distance).toBeCloseTo(0.28, 3);
  let frames = 0;
  while (orbit.update(1 / 60) && frames < 120) frames++;
  expect(frames).toBeLessThan(90);
  expect(camera.position.z).toBeCloseTo(0.28, 3);

  // Turning the people leaves the camera where it is.
  const place = camera.position.clone();
  orbit.rotate(-Math.PI / 2, 0);
  for (let i = 0; i < 60; i++) {
    orbit.stepTurn(4);
    orbit.update(1 / 60);
  }
  expect(orbit.yaw).toBeCloseTo(-Math.PI / 2, 5);
  expect(camera.position.distanceTo(place)).toBeLessThan(1e-6);
});
