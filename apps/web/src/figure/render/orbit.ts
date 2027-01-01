import type { FigureView } from "@ephemera/core";
import type * as THREE from "three/webgpu";
import { clamp } from "../body/model.ts";
import { MOTION_HZ } from "../sim/dynamic.ts";
import { Fingertip } from "./pointer.ts";

/** Views the studio frames itself. */
export type Pose = FigureView | "turned";

export interface View {
  /** Camera elevation above the horizontal in radians. */
  rise: number;
  /** Metres from what is looked at. */
  distance: number;
  x: number;
  y: number;
  z: number;
}

export interface BoundsBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/**
 * Returns the ray interval `[tMin, tMax]` (clamped to `t >= 0`) where `O + t * D`
 * intersects `box` expanded by `margin`, or `null` if disjoint.
 */
export function rayBoxInterval(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  box: BoundsBox,
  margin: number,
): readonly [number, number] | null {
  let tMin = -Infinity;
  let tMax = Infinity;
  const slab = (o: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-8) return o >= lo && o <= hi;
    let t0 = (lo - o) / d;
    let t1 = (hi - o) / d;
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    return tMax >= Math.max(0, tMin);
  };
  if (!slab(ox, dx, box.minX - margin, box.maxX + margin)) return null;
  if (!slab(oy, dy, box.minY - margin, box.maxY + margin)) return null;
  if (!slab(oz, dz, box.minZ - margin, box.maxZ + margin)) return null;
  return [Math.max(0, tMin), Math.max(0, tMax)];
}

/**
 * Resolves `candidate` distance against blocking ray intervals `[lo, hi]`,
 * leaving unobstructed close views untouched when a distant figure starts farther along the ray.
 * When `direction === "in"`, advances across a detached blocker to its unobstructed near edge
 * if space exists at or above `floor`; otherwise exits outward past the blocker.
 */
export function clearRayIntervals(
  candidate: number,
  intervals: readonly (readonly [number, number])[],
  direction: "out" | "in" = "out",
  floor = 0,
): number {
  const d = Math.max(floor, candidate);
  if (intervals.length === 0) return d;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [lo, hi] of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && lo <= last[1] + 1e-6) {
      if (hi > last[1]) last[1] = hi;
    } else {
      merged.push([lo, hi]);
    }
  }
  for (let i = 0; i < merged.length; i++) {
    const [lo, hi] = merged[i]!;
    if (d < lo - 1e-6) return d;
    if (d < hi) {
      if (direction === "in") {
        const prevHi = i > 0 ? merged[i - 1]![1] : 0;
        const gapLo = Math.max(floor, prevHi);
        if (gapLo < lo - 1e-6) {
          return Math.max(gapLo, lo - 1e-4);
        }
      }
      return hi;
    }
  }
  return d;
}

const FLOOR_Y = 0.03;
/** Metres in front of the eye that are never drawn, at the least; `Studio` moves this out where it can. */
export const NEAR = 0.05;
const NEAREST = 0.28;
const FARTHEST = 18;
const MIN_RISE = -0.52;

const bothMouseButtons = (event: PointerEvent) =>
  event.pointerType === "mouse" && (event.buttons & 3) === 3;

/** Vertical span at unit distance. Panning targets the goal lens, while
 * shading and strand width follow the current projection. */
export function viewSpan(camera: THREE.PerspectiveCamera, zoom = camera.zoom): number {
  return (2 * Math.tan((camera.fov * Math.PI) / 360)) / zoom;
}

/** Constrains negative `rise` so `y + distance * sin(rise) >= FLOOR_Y`, keeping clearance and placement rays identical. */
function clampFloorRise(y: number, distance: number, rise: number): number {
  if (rise >= 0) return rise;
  const minSin = Math.max(-1, Math.min(0, (FLOOR_Y - y) / Math.max(1e-4, distance)));
  return Math.max(rise, Math.asin(minSin));
}
const KEYS = Object.keys({
  rise: 0,
  distance: 0,
  x: 0,
  y: 0,
  z: 0,
} satisfies View) as (keyof View)[];

/** Turn the figures, tilt the camera, zoom towards the pointer and pan. */
export class Orbit {
  readonly fingertip: Fingertip;
  readonly cancelGesture: () => void;
  readonly goal: View = { rise: 0.04, distance: 5, x: 0, y: 0.86, z: 0 };
  private readonly now: View = { ...this.goal };
  private targetYaw = 0;
  private heading = 0;
  private speed = 0;
  private manualTurn = false;
  /** Shared by the row. Positive yaw turns a forward-facing figure to screen right. */
  get yaw(): number {
    return this.heading;
  }
  /** Distance to the point in focus, including while gliding between views. */
  get distance(): number {
    return this.now.distance;
  }
  /** Turning in place keeps automatic camera framing until a tilt, pan or zoom. */
  framed = true;
  private inspecting = false;
  private lens = 1;
  get clay(): boolean {
    return this.inspecting;
  }
  /** Inspect undercuts in clay without relaxing floor or body clearance. */
  set clay(enabled: boolean) {
    this.inspecting = enabled;
    if (!enabled) {
      this.lens = this.camera.zoom = 1;
      this.goal.rise = Math.max(this.goal.rise, MIN_RISE);
      this.now.rise = Math.max(this.now.rise, MIN_RISE);
    }
  }
  /** Half the width around the centre that may be looked at. */
  reach = 0.4;
  /** Depth of the person under the centre of a staggered group view. */
  subjectDepth: (() => number | undefined) | undefined;
  /** Resolves safe camera distance along the viewing ray so the near plane never clips shown geometry. */
  clearance: (view: View, direction?: "out" | "in", floor?: number) => number = (
    view,
    _dir,
    floor = NEAREST,
  ) => Math.max(NEAREST, floor, view.distance);
  private readonly camera: THREE.PerspectiveCamera;
  private readonly canvas: HTMLCanvasElement;
  private readonly wake: () => void;
  /** Told when someone takes the view into their own hands. */
  freed: () => void = () => undefined;

  constructor(
    camera: THREE.PerspectiveCamera,
    canvas: HTMLCanvasElement,
    wake: () => void,
    signal: AbortSignal,
  ) {
    this.camera = camera;
    this.canvas = canvas;
    this.wake = wake;
    const turn = (dx: number, dy: number) => this.rotate(dx * 0.0065, dy * 0.005);
    const tip = new Fingertip(canvas, camera, turn);
    this.fingertip = tip;
    const held = new Map<number, { x: number; y: number; chorded: boolean }>();
    let spread = 0;
    // Discard the captured pointer too. A rebuild in the middle of a grab
    // must not turn its remaining movement into a new background drag.
    this.cancelGesture = () => {
      held.clear();
      spread = 0;
      tip.cancel();
    };
    const listen = <K extends keyof HTMLElementEventMap>(
      type: K,
      heard: (event: HTMLElementEventMap[K]) => void,
      options: AddEventListenerOptions = {},
    ) => canvas.addEventListener(type, heard, { ...options, signal });
    listen("pointerdown", (event) => {
      canvas.setPointerCapture(event.pointerId);
      const chorded = bothMouseButtons(event);
      held.set(event.pointerId, { x: event.clientX, y: event.clientY, chorded });
      spread = 0;
      if (held.size === 1 && event.button === 0 && !chorded && !event.shiftKey && !event.altKey) {
        tip.start(
          event,
          false,
          event.pointerType === "touch" && canvas.hasAttribute("data-story-scroll"),
        );
      } else tip.cancel();
    });
    const lift = (event: PointerEvent) => {
      if (!held.delete(event.pointerId)) return;
      if (event.type === "pointerup") {
        tip.move(event);
        tip.release();
      } else tip.cancel();
      spread = 0;
    };
    listen("pointerup", lift);
    listen("pointercancel", lift);
    listen("lostpointercapture", lift);
    listen("pointerleave", () => tip.leave());
    canvas.ownerDocument?.defaultView?.addEventListener("blur", this.cancelGesture, { signal });
    listen("contextmenu", (event) => event.preventDefault());
    listen("pointermove", (event) => {
      const last = held.get(event.pointerId);
      if (last === undefined) {
        if (!held.size && event.pointerType === "mouse" && !event.buttons) tip.point(event);
        return;
      }
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      last.x = event.clientX;
      last.y = event.clientY;
      const [a, b] = [...held.values()];
      if (a && b) {
        const wide = Math.hypot(a.x - b.x, a.y - b.y);
        if (spread > 0 && wide > 0) this.zoom(spread / wide);
        spread = wide;
        this.pan(dx / 2, dy / 2);
      } else if (bothMouseButtons(event)) {
        // The second button changes on pointermove. Cancel even a pending pick,
        // then ignore single-button movement until the last button comes up.
        if (!last.chorded) tip.cancel();
        last.chorded = true;
        turn(dx, dy);
      } else if (!last.chorded && !tip.move(event)) {
        if ((event.buttons & 2) !== 0 || event.shiftKey) this.pan(dx, dy);
        else turn(dx, dy);
      }
    });
    listen(
      "wheel",
      (event) => {
        event.preventDefault();
        this.zoom(Math.exp(event.deltaY * 0.0012), event);
      },
      { passive: false },
    );
  }

  private moved(): void {
    if (this.framed && !this.manualTurn) this.freed();
    this.framed = false;
    this.wake();
  }

  /** Returns a safe distance along the floor-constrained camera ray, stepping inward across detached blockers when moving in. */
  private minSafe(
    view: View,
    candidate: number,
    direction: "out" | "in" = "out",
    floor = NEAREST,
  ): { distance: number; rise: number } {
    const minFloor = Math.max(NEAREST, floor);
    let distance = Math.max(minFloor, candidate);
    let rise = clampFloorRise(view.y, distance, view.rise);
    let dir: "out" | "in" = direction;
    for (let iter = 0; iter < 8; iter++) {
      const need = Math.max(minFloor, this.clearance({ ...view, distance, rise }, dir, minFloor));
      if (dir === "out") {
        if (need <= distance + 1e-5) break;
      } else {
        if (Math.abs(need - distance) <= 1e-5) break;
        if (need > distance + 1e-5) dir = "out";
      }
      distance = need;
      rise = clampFloorRise(view.y, distance, view.rise);
    }
    return { distance, rise };
  }

  /** Enforces live subject clearance (e.g. after a state change moves geometry toward the camera). */
  clampDistance(): void {
    this.goal.distance = this.minSafe(this.goal, this.goal.distance).distance;
    this.now.distance = this.minSafe(this.now, this.now.distance).distance;
  }

  /** Slide the pivot along the viewing ray without moving the camera.
   * Distance and tilt then refer to the person on this line of sight. */
  private refocus(): void {
    const { goal } = this;
    const z = this.subjectDepth?.();
    if (z === undefined || z === goal.z) return;
    const rise = clampFloorRise(goal.y, goal.distance, goal.rise);
    const shift = (z - goal.z) / Math.cos(rise);
    goal.z = z;
    goal.y = clamp(goal.y + shift * Math.sin(rise), FLOOR_Y, 2);
    goal.distance = Math.max(NEAREST, goal.distance - shift);
  }

  rotate(yaw: number, rise: number): void {
    // Take over a preset glide at the visible heading. Keep subsequent
    // pointer deltas and button taps additive between simulation ticks.
    if (yaw && !this.manualTurn) {
      if (this.framed) this.freed();
      this.manualTurn = true;
      this.targetYaw = this.heading;
    }
    this.targetYaw += yaw;
    if (rise) {
      this.refocus();
      this.goal.rise = clamp(this.goal.rise + rise, this.clay ? -1.3 : MIN_RISE, 1.3);
      this.goal.distance = this.minSafe(this.goal, this.goal.distance).distance;
      this.moved();
    } else this.wake();
  }

  /** Presets take the short way from the current pose, even midway through a drag. */
  turnTo(yaw: number, glide: boolean): void {
    this.manualTurn = false;
    const full = 2 * Math.PI;
    this.targetYaw = yaw + full * Math.round((this.heading - yaw) / full);
    if (!glide) {
      this.heading = this.targetYaw;
      this.speed = 0;
    }
  }

  /** A critically damped turn on the solver clock. Bound both acceleration
   * and speed so even a coalesced swipe cannot teleport the attachments. */
  stepTurn(ticks: number): void {
    const omega = 26;
    for (let i = 0; i < ticks; i++) {
      const left = this.targetYaw - this.heading;
      if (Math.abs(left) < 1e-5 && Math.abs(this.speed) < 0.001) {
        this.heading = this.targetYaw;
        this.speed = 0;
        break;
      }
      const acceleration = clamp(omega * (omega * left - 2 * this.speed), -90, 90);
      this.speed = clamp(this.speed + acceleration / MOTION_HZ, -6, 6);
      this.heading += this.speed / MOTION_HZ;
    }
  }

  private pan(dx: number, dy: number): void {
    const { goal, camera, canvas } = this;
    if (this.framed) this.refocus();
    const scale = (goal.distance * viewSpan(camera, this.lens)) / Math.max(1, canvas.clientHeight);
    goal.x = clamp(goal.x - dx * scale, -this.reach, this.reach);
    goal.y = Math.min(2, Math.max(FLOOR_Y, goal.y + dy * scale));
    this.refocus();
    goal.distance = this.minSafe(goal, goal.distance).distance;
    this.moved();
  }

  /** Nearer below 1, keeping the point under `at` where it is. */
  zoom(factor: number, at?: { clientX: number; clientY: number }): void {
    this.refocus();
    const distance = this.goal.distance;
    const before = distance / this.lens;
    const maxD = Math.max(FARTHEST, this.reach * 14, distance);
    const desired = Math.min(maxD, before * factor);
    // At a physical stop, continue into the details optically. Zooming
    // back out unwinds the lens before moving the camera away.
    if (this.lens === 1 || desired >= distance) {
      this.goal.distance = this.minSafe(this.goal, desired, factor < 1 ? "in" : "out").distance;
    }
    this.lens = this.clay ? clamp(this.goal.distance / desired, 1, 3) : 1;
    this.moved();
    if (at === undefined) return;
    const box = this.canvas.getBoundingClientRect();
    const k = (before * this.lens) / this.goal.distance - 1;
    this.pan(
      -(at.clientX - box.left - box.width / 2) * k,
      -(at.clientY - box.top - box.height / 2) * k,
    );
  }

  /** Frames the row independently of the figures' turn. */
  go(view: View, glide: boolean): void {
    this.lens = 1;
    if (!glide) this.camera.zoom = 1;
    Object.assign(this.goal, view);
    this.goal.distance = this.minSafe(this.goal, this.goal.distance).distance;
    if (!glide) Object.assign(this.now, this.goal);
    this.framed = true;
    this.wake();
  }

  /** Goes along with someone who steps aside, so that a close view stays on them. */
  follow(dx: number, z: number): void {
    this.goal.x += dx;
    this.now.x += dx;
    this.now.z += z - this.goal.z;
    this.goal.z = z;
  }

  /** Smoothly tracks a moving look-at target (e.g. Face preset following head during Bend) only while still framed. */
  trackTarget(x: number, y: number, z: number): void {
    if (!this.framed) return;
    this.goal.x = x;
    this.goal.y = y;
    this.goal.z = z;
  }

  /** Moves the camera along; true while it still travels. */
  update(seconds: number): boolean {
    const { now, goal, camera } = this;
    const prevDistance = now.distance;
    const k = 1 - Math.exp(-seconds * 11);
    const lensChange = this.lens - camera.zoom;
    camera.zoom += lensChange * k;
    let far = Math.abs(lensChange);
    for (const key of KEYS) {
      const left = goal[key] - now[key];
      far = Math.max(far, Math.abs(left));
      now[key] += left * k;
    }
    const travelling = far > 0.0006;
    if (!travelling) {
      Object.assign(now, goal);
      camera.zoom = this.lens;
    }
    const movingIn = goal.distance < prevDistance - 1e-6;
    const safe = movingIn
      ? this.minSafe(now, now.distance, "in", Math.max(NEAREST, goal.distance))
      : this.minSafe(now, now.distance, "out", NEAREST);
    now.distance = safe.distance;
    const flat = now.distance * Math.cos(safe.rise);
    camera.position.set(
      now.x,
      Math.max(FLOOR_Y, now.y + now.distance * Math.sin(safe.rise)),
      now.z + flat,
    );
    camera.lookAt(now.x, now.y, now.z);
    return travelling;
  }
}
