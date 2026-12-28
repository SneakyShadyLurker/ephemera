import type * as THREE from "three/webgpu";

/** Views the studio frames itself. */
export type Pose = "front" | "turned" | "side" | "back" | "face";

export interface View {
  /** Radians around the body, 0 from the front, and above the level. */
  turn: number;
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
 * Returns the positive exit distance along unit ray `O + t * D` from `box`
 * expanded by `margin` on every face, or `0` if the ray misses it for `t >= 0`.
 */
export function rayBoxExit(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  box: BoundsBox,
  margin: number,
): number {
  const interval = rayBoxInterval(ox, oy, oz, dx, dy, dz, box, margin);
  return interval === null ? 0 : interval[1];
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

/** Constrains negative `rise` so `y + distance * sin(rise) >= FLOOR_Y`, keeping clearance and placement rays identical. */
export function clampFloorRise(y: number, distance: number, rise: number): number {
  if (rise >= 0) return rise;
  const minSin = Math.max(-1, Math.min(0, (FLOOR_Y - y) / Math.max(1e-4, distance)));
  return Math.max(rise, Math.asin(minSin));
}
const KEYS = Object.keys({
  turn: 0,
  rise: 0,
  distance: 0,
  x: 0,
  y: 0,
  z: 0,
} satisfies View) as (keyof View)[];

/** Turn, zoom towards the pointer and pan, with a little glide. */
export class Orbit {
  readonly goal: View = { turn: 0.42, rise: 0.04, distance: 5, x: 0, y: 0.86, z: 0 };
  private readonly now: View = { ...this.goal };
  /** Distance to the point in focus, including while gliding between views. */
  get distance(): number {
    return this.now.distance;
  }
  /** Whether the view still follows a preset, so a new size may frame it again. */
  framed = true;
  /** Half the width around the centre that may be looked at. */
  reach = 0.4;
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
    const held = new Map<number, readonly [number, number]>();
    let spread = 0;
    const listen = <K extends keyof HTMLElementEventMap>(
      type: K,
      heard: (event: HTMLElementEventMap[K]) => void,
      options: AddEventListenerOptions = {},
    ) => canvas.addEventListener(type, heard, { ...options, signal });
    listen("pointerdown", (event) => {
      canvas.setPointerCapture(event.pointerId);
      held.set(event.pointerId, [event.clientX, event.clientY]);
      spread = 0;
    });
    const lift = (event: PointerEvent) => {
      held.delete(event.pointerId);
      spread = 0;
    };
    listen("pointerup", lift);
    listen("pointercancel", lift);
    listen("contextmenu", (event) => event.preventDefault());
    listen("pointermove", (event) => {
      const last = held.get(event.pointerId);
      if (last === undefined) return;
      const dx = event.clientX - last[0];
      const dy = event.clientY - last[1];
      held.set(event.pointerId, [event.clientX, event.clientY]);
      const [a, b] = [...held.values()];
      if (a && b) {
        const wide = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (spread > 0) this.zoom(spread / wide);
        spread = wide;
        this.pan(dx / 2, dy / 2);
      } else if ((event.buttons & 2) !== 0 || event.shiftKey) this.pan(dx, dy);
      else this.rotate(-dx * 0.0065, dy * 0.005);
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
    if (this.framed) this.freed();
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

  rotate(turn: number, rise: number): void {
    this.goal.turn += turn;
    this.goal.rise = Math.min(1.3, Math.max(-0.52, this.goal.rise + rise));
    this.goal.distance = this.minSafe(this.goal, this.goal.distance).distance;
    this.moved();
  }

  private pan(dx: number, dy: number): void {
    const { goal, camera, canvas } = this;
    const scale =
      (2 * goal.distance * Math.tan((camera.fov * Math.PI) / 360)) /
      Math.max(1, canvas.clientHeight);
    const within = (v: number) => Math.min(this.reach, Math.max(-this.reach, v));
    goal.x = within(goal.x - Math.cos(goal.turn) * dx * scale);
    goal.z = within(goal.z + Math.sin(goal.turn) * dx * scale);
    goal.y = Math.min(2, Math.max(FLOOR_Y, goal.y + dy * scale));
    goal.distance = this.minSafe(goal, goal.distance).distance;
    this.moved();
  }

  /** Nearer below 1, keeping the point under `at` where it is. */
  zoom(factor: number, at?: { clientX: number; clientY: number }): void {
    const before = this.goal.distance;
    const maxD = Math.max(FARTHEST, this.reach * 14, before);
    const desired = Math.min(maxD, before * factor);
    this.goal.distance = this.minSafe(
      this.goal,
      desired,
      factor < 1 ? "in" : "out",
      NEAREST,
    ).distance;
    this.moved();
    if (at === undefined) return;
    const box = this.canvas.getBoundingClientRect();
    const k = before / this.goal.distance - 1;
    this.pan(
      -(at.clientX - box.left - box.width / 2) * k,
      -(at.clientY - box.top - box.height / 2) * k,
    );
  }

  /** Goes to a view, the short way around. */
  go(view: View, glide: boolean): void {
    const full = 2 * Math.PI;
    const turn = view.turn + full * Math.round((this.goal.turn - view.turn) / full);
    Object.assign(this.goal, view, { turn });
    this.goal.distance = this.minSafe(this.goal, this.goal.distance).distance;
    if (!glide) Object.assign(this.now, this.goal);
    this.framed = true;
    this.wake();
  }

  /** Goes along with someone who steps aside, so that a close view stays on them. */
  follow(dx: number): void {
    this.goal.x += dx;
    this.now.x += dx;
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
    let far = 0;
    for (const key of KEYS) {
      const left = goal[key] - now[key];
      far = Math.max(far, Math.abs(left));
      now[key] += left * k;
    }
    const travelling = far > 0.0006;
    if (!travelling) Object.assign(now, goal);
    const movingIn = goal.distance < prevDistance - 1e-6;
    const safe = movingIn
      ? this.minSafe(now, now.distance, "in", Math.max(NEAREST, goal.distance))
      : this.minSafe(now, now.distance, "out", NEAREST);
    now.distance = safe.distance;
    const flat = now.distance * Math.cos(safe.rise);
    camera.position.set(
      now.x + flat * Math.sin(now.turn),
      Math.max(FLOOR_Y, now.y + now.distance * Math.sin(safe.rise)),
      now.z + flat * Math.cos(now.turn),
    );
    camera.lookAt(now.x, now.y, now.z);
    return travelling;
  }
}
