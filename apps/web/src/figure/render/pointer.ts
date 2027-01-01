import { type PerspectiveCamera, type Ray, Raycaster, Vector2, Vector3 } from "three/webgpu";
import { clamp } from "../body/model.ts";
import { type ContactMode, Gesture } from "./response.ts";

export interface Target {
  distance: number;
  take: (gesture: Gesture) => void;
  finish?: (gesture: Gesture) => void;
}

interface Sample {
  clientX: number;
  clientY: number;
  timeStamp: number;
}

interface Press {
  hand: Gesture;
  start: Sample;
  last: Sample;
  pending: Sample[];
  scale: number;
  moved: boolean;
  keyboard: boolean;
  waiting?: number;
  finish?: (gesture: Gesture) => void;
}

/** One press stays attached to its original target, including when a
 * different person passes in front or the pointer leaves the canvas. */
export class Fingertip {
  private mode: ContactMode | undefined;
  private placed: Gesture | undefined;
  private press: Press | undefined;
  private hover?: number;
  private version = 0;
  private readonly keys = new Vector2();
  private readonly caster = new Raycaster();
  private readonly projected = new Vector3();
  pick?: (ray: Ray) => Promise<Target | null>;
  focus?: () => Vector3 | undefined;

  private readonly canvas: HTMLCanvasElement;
  private readonly camera: PerspectiveCamera;
  private readonly turn: (dx: number, dy: number) => void;

  constructor(
    canvas: HTMLCanvasElement,
    camera: PerspectiveCamera,
    turn: (dx: number, dy: number) => void,
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.turn = turn;
  }

  setMode(mode?: ContactMode) {
    if (this.mode === mode) return;
    this.cancel();
    this.releasePose();
    this.mode = mode;
  }

  get hasPose() {
    return !!this.placed && !this.placed.cancelled;
  }

  releasePose() {
    if (this.placed) this.placed.cancelled = true;
    this.placed = undefined;
  }

  private ray({ clientX, clientY }: Sample) {
    const box = this.canvas.getBoundingClientRect();
    const screen = new Vector2(
      (2 * (clientX - box.left)) / box.width - 1,
      1 - (2 * (clientY - box.top)) / box.height,
    );
    this.caster.setFromCamera(screen, this.camera);
    return this.caster.ray.clone();
  }

  private mark(kind: "aim" | "press" | "drag" | "", x?: number, y?: number) {
    const marker = this.canvas.parentElement?.querySelector<HTMLElement>("[data-fingertip]");
    if (!marker) return;
    if (x !== undefined && y !== undefined) marker.style.transform = `translate3d(${x}px,${y}px,0)`;
    if (marker.dataset.fingertip !== kind) marker.dataset.fingertip = kind;
  }

  track() {
    const p = this.press;
    if (!p?.scale || p.hand.released) return;
    // Face framing and wheel zoom move the camera under a resting pointer.
    if (p.hand.mode === "stroke" && !p.hand.ray.origin.equals(this.camera.position))
      p.hand.ray.copy(this.ray(p.last));
    if (p.keyboard) return;
    if (p.hand.cancelled) return this.mark("");
    const { x, y } = this.projected.copy(p.hand.anchor).project(this.camera);
    const left = ((1 + x) * this.canvas.clientWidth) / 2,
      top = ((1 - y) * this.canvas.clientHeight) / 2;
    this.mark(p.moved ? "drag" : "press", left, top);
  }

  leave() {
    this.version++;
    if (this.hover !== undefined) clearTimeout(this.hover);
    delete this.canvas.dataset.overFigure;
  }

  point(sample: Sample) {
    if (!this.pick || (this.press && !this.press.hand.released)) return;
    if (this.hover !== undefined) clearTimeout(this.hover);
    const version = ++this.version;
    // Never read a moving mesh continuously for a cursor. Confirm only
    // when the pointer rests, and throw away results from an old view.
    this.hover = window.setTimeout(async () => {
      const hit = await this.pick?.(this.ray(sample)).catch(() => null);
      if (version === this.version) this.canvas.toggleAttribute("data-over-figure", !!hit);
    }, 105);
  }

  start(sample: Sample, keyboard = false, scrollable = false) {
    this.cancel();
    if (!keyboard) this.mark("");
    if (!this.pick) return;
    const press: Press = {
      hand: new Gesture(sample.timeStamp, this.mode),
      start: sample,
      last: sample,
      pending: [],
      scale: 0,
      moved: false,
      keyboard,
    };
    this.press = press;
    // Let a vertical swipe over chat become a native scroll before it
    // touches the body. A tap or a sideways stroke commits immediately.
    if (scrollable) press.waiting = window.setTimeout(() => this.engage(press), 115);
    else this.engage(press);
  }

  private engage(press: Press) {
    if (!this.pick || this.press !== press) return;
    clearTimeout(press.waiting);
    delete press.waiting;
    const sample = press.start;
    const ray = this.ray(sample);
    press.hand.ray.copy(ray);
    const scale =
      2 / (this.camera.projectionMatrix.elements[5]! * this.canvas.getBoundingClientRect().height);
    const cosine = -ray.direction.dot(
      new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 2),
    );
    void this.pick(ray)
      .catch(() => null)
      .then((target) => {
        if (this.press !== press) return;
        if (!target) {
          this.press = undefined;
          const dx = press.last.clientX - sample.clientX,
            dy = press.last.clientY - sample.clientY;
          if (!press.keyboard && (dx || dy)) this.turn(dx, dy);
          return;
        }
        press.scale = scale * target.distance * cosine;
        if (target.finish) press.finish = target.finish;
        this.releasePose();
        target.take(press.hand);
        press.last = sample;
        for (const point of press.pending) this.move(point);
        press.pending.length = 0;
        if (press.hand.released) this.finish(press);
        else if (press.keyboard) this.mark(press.moved ? "drag" : "press");
        else this.track();
      });
  }

  move(sample: Sample): boolean {
    const p = this.press;
    if (!p) return false;
    const { clientX: x, clientY: y } = sample;
    const last = p.moved ? p.last : p.start;
    p.last = sample;
    if (!p.scale) {
      p.pending.push(sample);
      if (p.waiting !== undefined) {
        const across = Math.abs(x - p.start.clientX);
        const down = Math.abs(y - p.start.clientY);
        if (across > 5 && across > down) this.engage(p);
        else if (down > 5 && down > across) this.cancel();
      }
      return true;
    }
    const dx = x - last.clientX,
      dy = y - last.clientY;
    if (!p.moved && Math.hypot(dx, dy) < 2.5) return true;
    if (dx || dy) {
      p.moved = true;
      const delta = new Vector3(dx, -dy, 0)
        .multiplyScalar(p.scale)
        .applyQuaternion(this.camera.quaternion);
      p.hand.move(delta, sample.timeStamp);
      if (p.hand.mode !== "grab") p.hand.ray.copy(this.ray(sample));
      if (p.keyboard && !p.hand.released) this.mark("drag");
    }
    return true;
  }

  release() {
    const p = this.press;
    if (!p) return;
    p.hand.released = true;
    if (p.waiting !== undefined) this.engage(p);
    this.mark(p.keyboard ? "aim" : "");
    if (p.scale) this.finish(p);
  }

  private finish(p: Press) {
    this.press = undefined;
    if (p.hand.grip && p.hand.placing) this.placed = p.hand;
    p.finish?.(p.hand);
  }

  cancel() {
    this.leave();
    if (!this.press) return;
    clearTimeout(this.press.waiting);
    this.press.hand.cancelled = true;
    this.mark("");
    this.press = undefined;
  }

  aim(reset: boolean) {
    const box = this.canvas.getBoundingClientRect();
    // Chat can clip the lower part of the canvas behind the story.
    const height = Math.min(box.height, this.canvas.parentElement?.clientHeight ?? box.height);
    if (reset) {
      const focus = this.focus?.()?.project(this.camera);
      this.keys.set(box.width * 0.5, height * 0.4);
      if (focus && Math.abs(focus.x) < 1 && Math.abs(focus.y) < 1) {
        this.keys.set(((1 + focus.x) * box.width) / 2, ((1 - focus.y) * box.height) / 2);
      }
    }
    this.keys.x = clamp(this.keys.x, 0, box.width);
    this.keys.y = clamp(this.keys.y, 0, height);
    const sample = {
      clientX: this.keys.x + box.left,
      clientY: this.keys.y + box.top,
      timeStamp: performance.now(),
    };
    this.mark("aim", this.keys.x, this.keys.y);
    return sample;
  }

  key(key: string, down: boolean, shift = false) {
    // A canvas press can move focus away from the keyboard control after
    // pointerdown. Its blur must leave that new pointer gesture intact.
    if (this.press && !this.press.keyboard && key !== "Escape") return false;
    if (key === "Escape" || key === "Blur") {
      if (key === "Escape") this.releasePose();
      this.cancel();
      if (key === "Blur") this.mark("");
      else this.aim(false);
    } else if (key === " " || key === "Enter") {
      if (down && !this.press) this.start(this.aim(false), true);
      else if (!down) this.release();
    } else if (down && key.startsWith("Arrow")) {
      const step = shift ? 3 : 16;
      this.keys.x += step * (Number(key === "ArrowRight") - Number(key === "ArrowLeft"));
      this.keys.y += step * (Number(key === "ArrowDown") - Number(key === "ArrowUp"));
      this.move(this.aim(false));
    } else return false;
    return true;
  }
}
