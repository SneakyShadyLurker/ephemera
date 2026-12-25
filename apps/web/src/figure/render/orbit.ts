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

const NEAREST = 0.42;
const FARTHEST = 18;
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
  /** Whether the view still follows a preset, so a new size may frame it again. */
  framed = true;
  /** Half the width around the centre that may be looked at. */
  reach = 0.4;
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

  rotate(turn: number, rise: number): void {
    this.goal.turn += turn;
    this.goal.rise = Math.min(1.3, Math.max(-0.06, this.goal.rise + rise));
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
    goal.y = Math.min(2, Math.max(0.03, goal.y + dy * scale));
    this.moved();
  }

  /** Nearer below 1, keeping the point under `at` where it is. */
  zoom(factor: number, at?: { clientX: number; clientY: number }): void {
    const before = this.goal.distance;
    this.goal.distance = Math.min(FARTHEST, Math.max(NEAREST, before * factor));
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
    if (!glide) Object.assign(this.now, this.goal);
    this.framed = true;
    this.wake();
  }

  /** Goes along with someone who steps aside, so that a close view stays on them. */
  follow(dx: number): void {
    this.goal.x += dx;
    this.now.x += dx;
  }

  /** Moves the camera along; true while it still travels. */
  update(seconds: number): boolean {
    const { now, goal, camera } = this;
    const k = 1 - Math.exp(-seconds * 11);
    let far = 0;
    for (const key of KEYS) {
      const left = goal[key] - now[key];
      far = Math.max(far, Math.abs(left));
      now[key] += left * k;
    }
    const travelling = far > 0.0006;
    if (!travelling) Object.assign(now, goal);
    const flat = now.distance * Math.cos(now.rise);
    camera.position.set(
      now.x + flat * Math.sin(now.turn),
      Math.max(0.03, now.y + now.distance * Math.sin(now.rise)),
      now.z + flat * Math.cos(now.turn),
    );
    camera.lookAt(now.x, now.y, now.z);
    return travelling;
  }
}
