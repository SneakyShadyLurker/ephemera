import type { FigureSpec, FigureState, Rgb } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { type Lashes, lashes } from "../body/brows.ts";
import { paced } from "../body/work.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { backdrop, Darkroom } from "./darkroom.ts";
import { type Build, buildFigure, CASTERS, Figure } from "./figure.ts";
import { SkySampler, StudioLighting, skyFull, skyShare, skyTexture } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { clearRayIntervals, Orbit, type Pose, type View } from "./orbit.ts";
import { loadScans, type Scans } from "./skin.ts";
import { releaseHairBufferPool } from "./strands.ts";
import { Weave, type WeaveTopology } from "./surface.ts";
import { backdropAt } from "./tone.ts";

const { float, mix, output, positionWorld, smoothstep, uniform, vec3, vec4 } = tsl;

/** Differently lit frames a still view gathers. */
const SAMPLES = 160;
/** CSS pixels at the foot of the canvas that the page's own bar covers. */
const BAR = 56;
/** Metres between two people who stand beside each other. */
const ROOM = 0.1;

/** The browser gives no graphics device to draw with. */
export class NoGraphics extends Error {
  override name = "NoGraphics";
  constructor() {
    super("No WebGPU device");
  }
}

/** The backdrop's middle and edge, in linear light before toning. */
export interface Backdrop {
  centre: Rgb;
  edge: Rgb;
}

/** The van der Corput sequence: evenly spread numbers from 0 to 1. */
function halton(i: number, base: number): number {
  let share = 1;
  let out = 0;
  for (let n = i + 1; n > 0; n = Math.floor(n / base)) {
    share /= base;
    out += share * (n % base);
  }
  return out;
}

interface Softbox {
  light: THREE.DirectionalLight;
  at: readonly [number, number, number];
  wide: number;
  tall: number;
  colour: Rgb;
  /** Which sequences move it over its area. */
  bases: readonly [number, number];
}

export interface BuildCache {
  get(key: string): Build | undefined;
  set(key: string, build: Build): void;
}

export interface StudioOptions {
  topology?: WeaveTopology;
  cache?: BuildCache;
}

/** A daylight studio with a camera that walks around whoever stands in it. */
export class Studio {
  readonly orbit: Orbit;
  private readonly renderer: THREE.WebGPURenderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly engine: Engine;
  private readonly weave: Weave;
  private readonly scans: Scans;
  private readonly lashes: Lashes;
  private readonly cache: BuildCache | undefined;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, 0.05, 45);
  private readonly darkroom: Darkroom;
  private readonly sampler = new SkySampler();
  private readonly boxes: readonly Softbox[];
  private readonly skies: readonly [THREE.DirectionalLight, THREE.DirectionalLight];
  private readonly floorLight = uniform(1);
  private readonly pixel: Uniform<number> = uniform(0.001);
  private readonly centre = uniform(new THREE.Vector3(0.27, 0.27, 0.275));
  private readonly edge = uniform(new THREE.Vector3(0.075, 0.077, 0.084));
  private readonly figures = new Map<string, Figure>();
  /** What each figure was built from, as text: the same words need no second body. */
  private readonly built = new Map<string, string>();
  private shown: readonly string[] = [];
  private clothed = false;
  private state: FigureState = "relaxed";
  private bar = BAR;
  /** True after a discrete scene/clothing change so the next moving frame drops stale history. */
  private stale = false;
  private pose: Pose = "turned";
  /** Told of every fixed view taken. */
  posed: (pose: Pose) => void = () => undefined;
  private samples = 0;
  /** Frames drawn in motion, which picks how each is shifted. */
  private turned = 0;
  private frame = 0;
  private last = 0;
  private slow = 0;
  private pace = 1;
  private readonly life = new AbortController();

  private constructor(
    canvas: HTMLCanvasElement,
    renderer: THREE.WebGPURenderer,
    engine: Engine,
    weave: Weave,
    scans: Scans,
    cache?: BuildCache,
  ) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.engine = engine;
    this.weave = weave;
    this.scans = scans;
    this.cache = cache;
    this.lashes = lashes(engine.model);
    this.darkroom = new Darkroom(renderer);
    const lamp = (size: number) => {
      const light = new THREE.DirectionalLight(0xffffff, 1);
      light.castShadow = true;
      light.shadow.mapSize.set(size, size);
      light.shadow.camera.near = 0.5;
      light.shadow.camera.far = 9;
      light.shadow.camera.layers.set(CASTERS);
      light.shadow.bias = -0.00012;
      light.shadow.normalBias = 0.0016;
      light.shadow.radius = 4;
      this.scene.add(light, light.target);
      return light;
    };
    this.boxes = [
      {
        light: lamp(2048),
        at: [-2.4, 2.5, 2.7],
        wide: 1.7,
        tall: 1.7,
        colour: [2.9, 2.74, 2.56],
        bases: [2, 3],
      },
      {
        light: lamp(2048),
        at: [3.1, 2.6, -1.8],
        wide: 0.9,
        tall: 2,
        colour: [1.85, 1.97, 2.14],
        bases: [5, 2],
      },
      {
        light: lamp(1024),
        at: [3, 0.9, 2.2],
        wide: 2.4,
        tall: 2.2,
        colour: [0.36, 0.38, 0.41],
        bases: [3, 5],
      },
    ];
    this.skies = [lamp(1024), lamp(1024)];
    this.skies.forEach((light, i) => {
      light.userData.sky = i + 1;
    });
    this.furnish();
    this.orbit = new Orbit(this.camera, canvas, () => this.wake(), this.life.signal);
    this.orbit.clearance = (view, direction, floor) => this.viewClearance(view, direction, floor);
    const size = new ResizeObserver(() => {
      if (this.orbit.framed) this.look(this.pose, false);
      this.wake();
    });
    size.observe(canvas);
    document.addEventListener("visibilitychange", () => this.wake(), { signal: this.life.signal });
    this.life.signal.addEventListener("abort", () => size.disconnect());
  }

  /** Sets the studio up on a canvas; rejects where the browser gives no graphics device. */
  static async open(
    canvas: HTMLCanvasElement,
    engine: Engine,
    lost: () => void,
    signal: AbortSignal,
    options?: StudioOptions,
  ): Promise<Studio> {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    signal.throwIfAborted();
    if (!adapter) throw new NoGraphics();
    const most = 512 * 1024 * 1024;
    const { limits } = adapter;
    const renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: false,
      powerPreference: "high-performance",
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(most, limits.maxStorageBufferBindingSize),
        maxBufferSize: Math.min(most, limits.maxBufferSize),
        maxColorAttachmentBytesPerSample: Math.min(64, limits.maxColorAttachmentBytesPerSample),
        maxSampledTexturesPerShaderStage: Math.min(24, limits.maxSampledTexturesPerShaderStage),
        maxSamplersPerShaderStage: Math.min(24, limits.maxSamplersPerShaderStage),
      },
    });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.onDeviceLost = () => {
      if (!signal.aborted) lost();
    };
    try {
      await renderer.init();
      const [weave, scans] = await Promise.all([
        options?.topology
          ? Promise.resolve(Weave.fromTopology(options.topology, renderer))
          : paced(Weave.create(engine.model, renderer), signal),
        loadScans(signal),
      ]);
      return new Studio(canvas, renderer, engine, weave, scans, options?.cache);
    } catch (error) {
      void renderer.dispose();
      throw error;
    }
  }

  private furnish(): void {
    const { scene } = this;
    scene.environment = skyTexture();
    scene.environmentIntensity = 1;
    // The floor is the backdrop itself, darkened where light is blocked.
    const wall = backdrop(this.centre, this.edge);
    const material = new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 1 });
    const set = material as unknown as Record<string, N>;
    set.specularIntensityNode = float(0);
    set.receivedShadowPositionNode = positionWorld.sub(vec3(0, 0.0036, 0));
    const lit = output.rgb.mul(Math.PI).div(this.floorLight);
    const grey = vec3(lit.dot(vec3(1 / 3)));
    const shaded = mix(lit, grey, 0.7).clamp(0, 1.15).pow(vec3(0.85));
    const far = smoothstep(0.9, 3.2, positionWorld.xz.length());
    set.outputNode = vec4(wall.mul(mix(shaded, vec3(1), far)), 1);
    material.setupLightingModel = () => new StudioLighting(null, false) as never;
    const ground = new THREE.Mesh(new THREE.CircleGeometry(7, 64).rotateX(-Math.PI / 2), material);
    ground.receiveShadow = true;
    scene.add(ground);
    (scene as unknown as Record<string, N>).backgroundNode = wall;
  }

  /** Builds someone, once; reuses tab-cached CPU builds across studio reopens. */
  async invite(id: string, spec: FigureSpec, signal: AbortSignal): Promise<Shape> {
    const known = this.figures.get(id);
    const words = JSON.stringify(spec);
    if (known !== undefined && this.built.get(id) === words) return known.shape;
    let build = this.cache?.get(words);
    if (build === undefined) {
      build = await paced(
        buildFigure(this.engine, spec),
        AbortSignal.any([signal, this.life.signal]),
      );
      this.cache?.set(words, build);
    }
    known?.dispose(this.weave);
    const figure = new Figure(build, {
      renderer: this.renderer,
      model: this.engine.model,
      weave: this.weave,
      scans: this.scans,
      lashes: this.lashes,
      pixel: this.pixel,
      clothed: this.clothed,
      state: this.state,
    });
    figure.group.visible = false;
    this.scene.add(figure.group);
    this.figures.set(id, figure);
    this.built.set(id, words);
    return figure.shape;
  }

  /**
   * Who stands in the studio, from left to right; everyone else leaves at once.
   * `anew` frames them; someone who joins the others leaves a view alone that
   * the owner has taken into their own hands.
   */
  show(ids: readonly string[], anew: boolean): void {
    // Whom the camera is closest to now, and where they stand.
    const [watched] = this.shown
      .map((id) => this.figures.get(id)!)
      .toSorted((a, b) => this.offCentre(a) - this.offCentre(b));
    const stood = watched?.group.position.x ?? 0;
    this.shown = ids.filter((id) => this.figures.has(id));
    const row = this.shown.map((id) => this.figures.get(id)!);
    const halves = row.map((figure) => figure.half);
    let x = -halves.reduce((sum, half) => sum + 2 * half, ROOM * (row.length - 1)) / 2;
    for (const [id, figure] of this.figures) figure.group.visible = this.shown.includes(id);
    row.forEach((figure, i) => {
      figure.sync(this.renderer, this.clothed, this.state);
      figure.group.position.x = x + halves[i]!;
      figure.group.updateMatrixWorld(true);
      x += 2 * halves[i]! + ROOM;
    });
    const reach = Math.max(1.25, this.half + 0.35);
    for (const light of [...this.boxes.map((box) => box.light), ...this.skies]) {
      const { camera } = light.shadow;
      camera.left = camera.bottom = -reach;
      camera.right = camera.top = reach;
      camera.updateProjectionMatrix();
    }
    this.orbit.reach = Math.max(0.4, this.half);
    this.stale = true;
    if (anew || this.orbit.framed) this.look(this.pose, false);
    else {
      this.orbit.follow((watched?.group.position.x ?? 0) - stood);
      this.orbit.clampDistance();
      this.wake();
    }
  }

  /** Safe distance along `view`'s ray that places the near plane outside every blocking figure. */
  private viewClearance(view: View, direction: "out" | "in" = "out", floor = 0): number {
    const cosRise = Math.cos(view.rise);
    const dx = cosRise * Math.sin(view.turn);
    const dy = Math.sin(view.rise);
    const dz = cosRise * Math.cos(view.turn);
    // Near plane (0.05 m) + worst-case near-frustum corner radius (~0.025 m) + surface embossing margin (0.015 m).
    const margin = this.camera.near + 0.04;
    const intervals: (readonly [number, number])[] = [];
    for (const id of this.shown) {
      this.figures
        .get(id)
        ?.clearanceIntervals(view.x, view.y, view.z, dx, dy, dz, margin, intervals);
    }
    return clearRayIntervals(view.distance, intervals, direction, floor);
  }

  private offCentre(figure: Figure): number {
    return Math.abs(figure.group.position.x - this.orbit.goal.x);
  }

  /** Half the width of everyone shown. */
  private get half(): number {
    return this.shown.reduce((most, id) => {
      const figure = this.figures.get(id)!;
      return Math.max(most, Math.abs(figure.group.position.x) + figure.half);
    }, 0);
  }

  /** Takes a fixed view, framed to the canvas. */
  look(pose: Pose, glide: boolean): void {
    this.pose = pose;
    this.posed(pose);
    const heights = this.shown.map((id) => this.figures.get(id)!.shape.height / 100);
    const tallest = Math.max(1, ...heights);
    const shortest = Math.min(tallest, ...heights);
    const h = Math.max(1, this.canvas.clientHeight);
    const aspect = Math.max(0.2, this.canvas.clientWidth / h);
    const tangent = Math.tan((this.camera.fov * Math.PI) / 360);
    const reserved = Math.min(this.bar, Math.max(0, h - 96));
    const free = Math.max(0.25, 1 - reserved / h);
    // Several people face the camera: turned, the nearer one would look the larger.
    const alone = this.shown.length < 2;
    const turns = { front: 0, turned: 0.42, side: Math.PI / 2, back: Math.PI, face: 0.3 };
    const turn = alone || pose === "side" || pose === "back" ? turns[pose] : 0;
    const view: View = { turn, rise: 0.035, distance: 0, x: 0, y: tallest * 0.485, z: 0 };
    if (pose === "face") {
      // From the shortest one's chin to the tallest one's crown.
      const span = ((tallest - shortest) * 0.925) / 2;
      view.y = shortest * 0.925 + span;
      view.distance = Math.max(
        (0.19 + span) / (tangent * free),
        (alone ? 0.15 : this.half) / (tangent * aspect),
      );
    } else {
      const wide = !alone ? this.half * Math.abs(Math.cos(turn)) + 0.2 : 0.42;
      view.distance =
        Math.max((tallest * 0.545) / (tangent * free), wide / (tangent * aspect)) + 0.2;
    }
    this.orbit.go(view, glide);
  }

  /** Switches currently shown figures between bare anatomy and plain training clothes; hidden ones sync on rejoin. */
  setClothed(clothed: boolean): void {
    if (this.clothed === clothed) return;
    this.clothed = clothed;
    for (const id of this.shown) this.figures.get(id)?.setClothed(this.renderer, clothed);
    this.orbit.clampDistance();
    this.stale = true;
    this.wake();
  }

  /** Switches currently shown figures between physiological states; hidden ones sync on rejoin. */
  setState(state: FigureState): void {
    if (this.state === state) return;
    this.state = state;
    for (const id of this.shown) this.figures.get(id)?.setState(this.renderer, state);
    this.orbit.clampDistance();
    this.stale = true;
    this.wake();
  }

  /** Reserves the measured height of bottom controls in CSS pixels so feet stay above wrapped bars. */
  inset(px: number): void {
    const next = Math.max(BAR, Math.ceil(px));
    if (next === this.bar) return;
    this.bar = next;
    if (this.orbit.framed) this.look(this.pose, false);
    this.wake();
  }

  /** Paints the backdrop in the colours an element of the page stands in. */
  paper(element: Element): void {
    const { centre, edge } = backdropAt(element);
    this.centre.value.set(...centre);
    this.edge.value.set(...edge);
    this.wake();
  }

  /** Whether someone stands ready as these words describe them. */
  knows(id: string, spec: FigureSpec): boolean {
    return this.built.get(id) === JSON.stringify(spec);
  }

  /** Whether the still view has gathered all its light. */
  get finished(): boolean {
    return this.samples >= SAMPLES;
  }

  private aim(light: THREE.DirectionalLight, direction: THREE.Vector3, colour: Rgb): void {
    light.target.position.set(0, 0.88, 0);
    light.position.copy(direction).normalize().multiplyScalar(4.5).add(light.target.position);
    light.color.setRGB(...colour);
    light.target.updateMatrixWorld();
  }

  /** Large softboxes: each still frame is lit from one point on each, and from two of the sky. */
  private light(i: number): void {
    const still = i > 0;
    let floor = 0;
    for (const { light, at, wide, tall, colour, bases } of this.boxes) {
      const d = new THREE.Vector3(...at);
      floor += (colour[1] * d.y) / d.length();
      if (still) {
        const x = new THREE.Vector3(0, 1, 0).cross(d).normalize();
        const y = d.clone().cross(x).normalize();
        d.addScaledVector(x, (halton(i, bases[0]) - 0.5) * wide);
        d.addScaledVector(y, (halton(i, bases[1]) - 0.5) * tall);
      }
      this.aim(light, d, colour);
    }
    if (still) {
      skyShare.value = 0;
      this.skies.forEach((light, k) => {
        const s = this.sampler.sample((halton(i, 2) * 0.5 + 0.5 * k + 0.13) % 1, [
          halton(i, 3),
          halton(i, 5),
        ]);
        this.aim(light, s.direction, [s.colour[0] / 2, s.colour[1] / 2, s.colour[2] / 2]);
      });
      floor += this.sampler.floor;
    } else {
      skyShare.value = 0.42;
      const above = new THREE.Vector3(-0.35, 1, 0.45);
      const beside = new THREE.Vector3(0.55, 0.6, 0.3);
      this.aim(this.skies[0], above, [0.95, 0.95, 0.96]);
      this.aim(this.skies[1], beside, [0.55, 0.56, 0.6]);
      floor +=
        this.sampler.floor * 0.42 +
        (0.95 * above.y) / above.length() +
        (0.56 * beside.y) / beside.length();
    }
    this.skies.forEach((light, k) => {
      skyFull[k as 0 | 1].value = light.color.g;
    });
    this.floorLight.value = floor;
  }

  /** Starts the picture over; it draws itself until it is finished. */
  private wake(): void {
    this.samples = 0;
    if (this.frame === 0 && !this.life.signal.aborted) {
      this.last = performance.now();
      this.frame = requestAnimationFrame((time) => this.tick(time));
    }
  }

  private tick(time: number): void {
    this.frame = 0;
    if (this.life.signal.aborted || document.hidden || this.canvas.clientWidth === 0) return;
    const seconds = Math.min(0.1, Math.max(0, time - this.last) / 1000);
    this.last = time;
    const moving = this.orbit.update(seconds);
    // Full sharpness at rest; in motion, pixels make way for smoothness if the machine needs it.
    this.slow = moving ? this.slow * 0.9 + seconds * 0.1 : 0;
    this.pace = moving ? (this.slow > 0.024 ? 0.6 : this.pace) : 1;
    const ratio = Math.min(2, devicePixelRatio) * this.pace;
    const { clientWidth, clientHeight } = this.canvas;
    const resized = this.darkroom.resize(clientWidth * ratio, clientHeight * ratio);
    const fresh = resized || this.stale;
    this.stale = false;
    if (fresh) this.samples = 0;
    const { width, height } = this.darkroom;
    const i = moving ? 0 : this.samples;
    this.light(i);
    const { camera } = this;
    camera.aspect = width / height;
    const needFar = Math.max(45, Math.max(this.orbit.goal.distance, camera.position.length()) + 15);
    if (camera.far !== needFar) camera.far = needFar;
    // In motion each frame leans on the one before it, which calms the edges of fine hair.
    const step = moving ? this.turned++ % 8 : i;
    const jitter = (base: number) => halton(step, base) - 0.5;
    // Everything sits above the measured bottom controls, even when touch bars wrap on narrow phones.
    const reserved = Math.min(this.bar, Math.max(0, clientHeight - 96));
    const lift = (reserved * ratio) / 2;
    camera.setViewOffset(width, height, jitter(2), lift + jitter(3), width, height);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.pixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
    this.darkroom.expose(this.scene, camera, moving && !fresh ? 0.55 : 1 / (i + 1));
    this.samples = moving ? 0 : i + 1;
    if (moving || !this.finished) this.frame = requestAnimationFrame((next) => this.tick(next));
  }

  dispose(): void {
    this.life.abort();
    cancelAnimationFrame(this.frame);
    for (const figure of this.figures.values()) figure.dispose(this.weave);
    this.figures.clear();
    releaseHairBufferPool(this.renderer);
    this.weave.dispose();
    this.darkroom.dispose();
    for (const scan of Object.values(this.scans) as THREE.Texture[]) scan.dispose();
    this.scene.environment?.dispose();
    void this.renderer.dispose();
  }
}
