import type { FigureSpec, FigureState, Rgb } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { type Lashes, lashes } from "../body/brows.ts";
import type { FigureMotion } from "../body/motion.ts";
import { isDensePortrait, type PortraitLandmarks } from "../body/portrait.ts";
import { paced } from "../body/work.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { backdrop, Darkroom } from "./darkroom.ts";
import { DynamicTopology } from "./dynamics.ts";
import { type Build, buildFigure, CASTERS, Figure } from "./figure.ts";
import { SkySampler, StudioLighting, skyFull, skyShare, skyTexture } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { clearRayIntervals, NEAR, Orbit, type Pose, type View } from "./orbit.ts";
import { spread } from "./samples.ts";
import { LARGEST } from "./sieve.ts";
import { FaceAtlas, loadScans, type Scans, uploadScans, wanted } from "./skin.ts";
import { releaseHairBufferPool } from "./strands.ts";
import { Weave, type WeaveTopology } from "./surface.ts";
import { backdropAt } from "./tone.ts";
import { canCount, marks } from "./visible.ts";

const { float, mix, output, positionWorld, smoothstep, uniform, vec3, vec4 } = tsl;

/** What the studio asks of a graphics device beyond the basics, where there is any. */
const FEATURES = [
  "core-features-and-limits",
  "float32-filterable",
  "float32-blendable",
  "primitive-index",
] as const;
/** Differently lit frames a still view gathers: a power of two, which `spread` covers evenly. */
const SAMPLES = 64;
/** Lit frames it takes before their mean is shown: fewer would still show each lamp's own hard shadow. */
const ENOUGH = 8;
/** What each pair of a frame's `spread` numbers moves: the picture under its pixels, the sky's lights, each softbox's. */
const PIXEL = 0;
const SKY = 1;
const KEYS = 2;
/** CSS pixels at the foot of the canvas that the page's own bar covers. */
const BAR = 56;
/** Metres hair may stand off a body. */
const LOOSE = 0.35;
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

interface Softbox {
  light: THREE.DirectionalLight;
  at: readonly [number, number, number];
  wide: number;
  tall: number;
  colour: Rgb;
}

export interface BuildCache {
  get(key: string): Build | undefined;
  set(key: string, build: Build): void;
}

/** What every figure is built from. */
export interface Sitting {
  engine: Engine;
  topology: WeaveTopology;
}

interface Stock {
  engine: Engine;
  weave: Weave;
  dynamics: DynamicTopology;
  lashes: Lashes;
}

/** A device with what the studio needs; asked for here, since three leaves some of it out. */
function deviceOf(adapter: GPUAdapter): Promise<GPUDevice> {
  const { features, limits } = adapter;
  const most = 512 * 1024 * 1024;
  return adapter.requestDevice({
    requiredFeatures: FEATURES.filter((name) => features.has(name)),
    requiredLimits: {
      maxStorageBufferBindingSize: Math.min(most, limits.maxStorageBufferBindingSize),
      maxBufferSize: Math.min(most, limits.maxBufferSize),
      maxColorAttachmentBytesPerSample: Math.min(64, limits.maxColorAttachmentBytesPerSample),
      maxSampledTexturesPerShaderStage: Math.min(24, limits.maxSampledTexturesPerShaderStage),
      maxSamplersPerShaderStage: Math.min(24, limits.maxSamplersPerShaderStage),
    },
  });
}

/** Ends the animation loop three starts for itself, and again with every frame drawn: it has no public switch. */
function stopLoop(renderer: THREE.WebGPURenderer): void {
  const { _animation: loop } = renderer as unknown as {
    _animation: { start(): void; stop(): void };
  };
  loop.stop();
  loop.start = () => undefined;
}

/** Gives back a renderer and its device, which is the studio's own to close. */
function close(renderer: THREE.WebGPURenderer, device: GPUDevice): void {
  void Promise.resolve(renderer.dispose()).finally(() => device.destroy());
}

/** A daylight studio with a camera that walks around whoever stands in it. */
export class Studio {
  readonly orbit: Orbit;
  private readonly device: GPUDevice;
  private readonly renderer: THREE.WebGPURenderer;
  private readonly canvas: HTMLCanvasElement;
  /** What every figure is made from; null until the body model is there. */
  private stock: Stock | null = null;
  private readonly scans: Promise<Scans>;
  private atlas?: FaceAtlas;
  private readonly cache: BuildCache | undefined;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, NEAR, 45);
  private readonly frustum = new THREE.Frustum();
  private readonly viewProj = new THREE.Matrix4();
  private readonly darkroom: Darkroom;
  private readonly sampler = new SkySampler();
  private readonly boxes: readonly Softbox[];
  private readonly skies: readonly [THREE.DirectionalLight, THREE.DirectionalLight];
  private readonly floorLight = uniform(1);
  private readonly pixel: Uniform<number> = uniform(0.001);
  private readonly centre = uniform(new THREE.Vector3(0.27, 0.27, 0.275));
  private readonly edge = uniform(new THREE.Vector3(0.075, 0.077, 0.084));
  private readonly figures = new Map<string, Figure>();
  /** Everyone who holds anything on the graphics chip, those still being calculated included. */
  private readonly guests = new Set<Figure>();
  /** What the driver is compiling; no frame is drawn before it is done. */
  private readonly compiling = new Set<Promise<void>>();
  /** True when a scheduled frame was skipped while `compiling` was non-empty. */
  private blocked = false;
  /** What each figure was built from, as text: the same words need no second body. */
  private readonly built = new Map<string, string>();
  /** Only the live figure may reuse a dense fit, never the tab's build cache.
   * Bind the clothing restriction to the figure, including during transitions. */
  private readonly fitted = new WeakMap<Figure, { portrait: PortraitLandmarks; words: string }>();
  private shown: readonly string[] = [];
  private clothed = false;
  private state: FigureState = "relaxed";
  private motion: FigureMotion = "still";
  private motionTime = 0;
  private motionAccum = 0;
  private motionPrimed = false;
  private bar = BAR;
  /** True after a discrete scene/clothing change so the next moving frame drops stale history. */
  private stale = false;
  private pose: Pose = "turned";
  /** Told of every fixed view taken. */
  posed: (pose: Pose) => void = () => undefined;
  /** The frame the lights stand as in, and the shadows were drawn for; -1 once a figure changed. */
  private lit = -1;
  /** Frames this still view has: a first one lit as in motion, then the lit ones that replace it. */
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
    device: GPUDevice,
    counting: boolean,
    renderer: THREE.WebGPURenderer,
    scans: Promise<Scans>,
    cache?: BuildCache,
  ) {
    this.canvas = canvas;
    this.device = device;
    this.renderer = renderer;
    this.scans = scans.then((maps) => {
      if (!this.life.signal.aborted) uploadScans(renderer, maps);
      return maps;
    });
    this.scans.catch(() => undefined);
    this.cache = cache;
    this.darkroom = new Darkroom(renderer, device, counting);
    const lamp = (size: number) => {
      const light = new THREE.DirectionalLight(0xffffff, 1);
      light.castShadow = true;
      light.shadow.autoUpdate = false;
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
      },
      {
        light: lamp(2048),
        at: [3.1, 2.6, -1.8],
        wide: 0.9,
        tall: 2,
        colour: [1.85, 1.97, 2.14],
      },
      {
        light: lamp(1024),
        at: [3, 0.9, 2.2],
        wide: 2.4,
        tall: 2.2,
        colour: [0.36, 0.38, 0.41],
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

  /**
   * Sets the studio up on a canvas; rejects where the browser gives no graphics
   * device, and drops what is on its way. `load` gets the body model, and says
   * when that has arrived.
   */
  static async open(
    canvas: HTMLCanvasElement,
    load: (signal: AbortSignal, arrived: () => void) => Promise<Sitting>,
    lost: () => void,
    signal: AbortSignal,
    cache?: BuildCache,
  ): Promise<Studio> {
    if (!("gpu" in navigator)) throw new NoGraphics();
    // The page can work on the model while the rest is on its way, so that comes first and has the
    // line to itself; the scans may take until the first body is calculated (`invite`).
    const given = new AbortController();
    const until = AbortSignal.any([signal, given.signal]);
    const arrived = Promise.withResolvers<void>();
    const loading = load(until, arrived.resolve);
    loading.catch(arrived.reject);
    const scans = arrived.promise.then(() => {
      until.throwIfAborted();
      return loadScans(until);
    });
    scans.catch(() => undefined);
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    signal.throwIfAborted();
    if (!adapter) {
      given.abort();
      throw new NoGraphics();
    }
    const device = await deviceOf(adapter);
    // Whatever needs a depth is drawn to a target of its own; the canvas gets the toned picture.
    const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, depth: false, device });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.onDeviceLost = () => {
      if (!signal.aborted) lost();
    };
    // Frames are counted by `tick`: three's own loop would run on beside a finished picture.
    renderer.frameAutoUpdate = false;
    let studio: Studio | null = null;
    try {
      const [counting] = await Promise.all([canCount(device), renderer.init()]);
      stopLoop(renderer);
      signal.throwIfAborted();
      // The empty room readies its lights, floor and toning while the model is still on its way.
      studio = new Studio(canvas, device, counting, renderer, scans, cache);
      void studio.prepare([]);
      const { engine, topology } = await wanted(loading, signal);
      studio.stock = {
        engine,
        weave: Weave.fromTopology(topology, renderer),
        dynamics: new DynamicTopology(engine.model),
        lashes: lashes(engine.model),
      };
      return studio;
    } catch (error) {
      if (studio === null) close(renderer, device);
      else studio.dispose();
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
    marks(material);
    scene.add(ground);
    (scene as unknown as Record<string, N>).backgroundNode = wall;
  }

  /** Supplied coordinates and the resulting fitted build stay out of the tab cache. */
  async invite(
    id: string,
    spec: FigureSpec,
    signal: AbortSignal,
    portrait?: PortraitLandmarks,
  ): Promise<Shape> {
    const { stock } = this;
    if (stock === null) throw new Error("The studio has no body model yet");
    const known = this.figures.get(id);
    if (known !== undefined && this.knows(id, spec, portrait)) return known.shape;
    const words = portrait === undefined ? JSON.stringify(spec) : undefined;
    // Validate any portrait before starting parallel work on the materials.
    const cached = words === undefined ? undefined : this.cache?.get(words);
    const plan = cached ?? buildFigure(stock.engine, spec, portrait);
    // If the calculation fails before the scans arrive, cancel the other branch too.
    const pending = new AbortController();
    const alive = AbortSignal.any([signal, this.life.signal, pending.signal]);
    // Whoever comes later finds the shaders of the first.
    const first = cached === undefined && this.figures.size === 0;
    let figure = null as Figure | null;
    const describe = async () => {
      const scans = await wanted(this.scans, alive);
      alive.throwIfAborted();
      this.atlas ??= new FaceAtlas(scans.pores);
      figure = new Figure(spec, {
        renderer: this.renderer,
        model: stock.engine.model,
        weave: stock.weave,
        dynamics: stock.dynamics,
        scans,
        atlas: this.atlas,
        lashes: stock.lashes,
        pixel: this.pixel,
        counting: this.darkroom.counting,
        clothed: this.clothed || isDensePortrait(portrait),
        state: this.state,
      });
      this.guests.add(figure);
      if (isDensePortrait(portrait))
        this.fitted.set(figure, { portrait, words: JSON.stringify(spec) });
      if (!first) return figure;
      this.admit(figure);
      await this.prepare(figure.rehearse());
      return figure;
    };
    let build: Build;
    try {
      const described = describe();
      described.catch(() => undefined);
      if ("shape" in plan) build = plan;
      else {
        build = await paced(plan, alive);
        if (words !== undefined) this.cache?.set(words, build);
      }
      figure = await wanted(described, alive);
      const livePasses = figure.embody(build);
      if (livePasses.length > 0) {
        const compiled = this.trackCompile(this.renderer.compileComputeAsync(livePasses));
        await wanted(compiled, alive);
      }
      figure.syncAttached(this.renderer);
    } catch (error) {
      pending.abort();
      if (figure !== null) this.dismiss(figure);
      throw error;
    }
    if (known !== undefined) this.dismiss(known);
    figure.visible = false;
    if (!first) this.admit(figure);
    this.figures.set(id, figure);
    if (words === undefined) this.built.delete(id);
    else this.built.set(id, words);
    return figure.shape;
  }

  private admit(figure: Figure): void {
    this.scene.add(figure.group);
    this.darkroom.counted?.add(figure.counted);
  }

  /** Sees somebody out for good. While three compiles it still needs all there is; `dispose` then does this. */
  private dismiss(figure: Figure): void {
    figure.visible = false;
    void this.compiled().then(() => {
      if (this.guests.delete(figure) && this.stock !== null) figure.dispose(this.stock.weave);
    });
  }

  private compiled(): Promise<unknown> {
    return Promise.all(this.compiling);
  }

  /** Registers an async GPU compilation and re-wakes rendering if a frame was deferred by it. */
  private trackCompile(work: Promise<void>): Promise<void> {
    const compiled = work
      .catch(() => undefined)
      .finally(() => {
        this.compiling.delete(compiled);
        if (this.compiling.size === 0 && this.blocked) {
          this.blocked = false;
          this.wake();
        }
      });
    this.compiling.add(compiled);
    return compiled;
  }

  /**
   * Compiles all that stands in the room, and the `passes` it is computed by,
   * then draws it once. Beside the calculation of a body this costs no time.
   */
  private async prepare(passes: readonly THREE.ComputeNode[]): Promise<void> {
    this.measure(1);
    const { width, height } = this.darkroom;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const compiled = this.trackCompile(this.darkroom.prepare(this.scene, this.camera, passes));
    await compiled;
    this.stale = true;
    this.wake();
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
    for (const [id, figure] of this.figures) figure.visible = this.shown.includes(id);
    let mark = 1;
    row.forEach((figure, i) => {
      const dressed = this.clothed || this.fitted.has(figure);
      figure.sync(this.renderer, dressed, this.state);
      if (this.motion === "still" || dressed) figure.resetMotion(this.renderer);
      mark = figure.stand(x + halves[i]!, mark);
      x += 2 * halves[i]! + ROOM;
    });
    const reach = Math.max(1.25, this.half + 0.35);
    for (const light of this.lamps) {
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
    const margin = NEAR + 0.04;
    const intervals: (readonly [number, number])[] = [];
    for (const id of this.shown) {
      this.figures
        .get(id)
        ?.clearanceIntervals(view.x, view.y, view.z, dx, dy, dz, margin, intervals);
    }
    return clearRayIntervals(view.distance, intervals, direction, floor);
  }

  /**
   * Where drawing may begin: well before anyone's hair, and before any floor in
   * the view, whose nearest point is no nearer than the eye is high. Depths are
   * told apart the finer the further out this lies, by which close strands
   * keep one order from frame to frame.
   */
  private nearest(): number {
    const { position } = this.camera;
    const away = this.shown.map((id) => this.figures.get(id)!.away(position) - LOOSE);
    return Math.max(NEAR, Math.min(0.5 * Math.min(8, ...away), 0.9 * position.y));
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
      // From the shortest one's chin to the tallest one's crown, using the exact same `free` inset
      // as `Studio.tick`'s `setViewOffset` so wrapped touch controls never clip the crown.
      const span = ((tallest - shortest) * 0.925) / 2;
      view.y = shortest * 0.925 + span;
      view.distance = Math.max(
        (0.18 + span) / (tangent * free),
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
    this.motionAccum = 0;
    this.motionPrimed = false;
    for (const id of this.shown) {
      const figure = this.figures.get(id)!;
      figure.setClothed(this.renderer, clothed || this.fitted.has(figure));
    }
    if (clothed && this.motion !== "still" && this.pose === "face" && this.orbit.framed) {
      this.look("face", false);
    } else {
      this.orbit.clampDistance();
    }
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

  /** Switches live bare-body motion & physics simulation (`still`, `idle`, `turn`, `walk`, `bend`). */
  setMotion(motion: FigureMotion): void {
    if (this.motion === motion) return;
    this.motion = motion;
    this.motionTime = 0;
    this.motionAccum = 0;
    this.motionPrimed = false;
    if (motion === "still") {
      for (const figure of this.figures.values()) figure.resetMotion(this.renderer);
      if (this.pose === "face" && this.orbit.framed) this.look("face", true);
    }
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
  knows(id: string, spec: FigureSpec, portrait?: PortraitLandmarks): boolean {
    if (portrait === undefined) return this.built.get(id) === JSON.stringify(spec);
    // Supplied sparse coordinates may change between calls. Always validate
    // and build those anew. Only a selected worker crop has a stable identity.
    if (!isDensePortrait(portrait)) return false;
    const figure = this.figures.get(id);
    const match = figure && this.fitted.get(figure);
    return match?.portrait === portrait && match.words === JSON.stringify(spec);
  }

  /** Whether the still view has gathered all its light. */
  get finished(): boolean {
    return this.samples > SAMPLES;
  }

  private get lamps(): THREE.DirectionalLight[] {
    return [...this.boxes.map((box) => box.light), ...this.skies];
  }

  private aim(light: THREE.DirectionalLight, direction: THREE.Vector3, colour: Rgb): void {
    light.target.position.set(0, 0.88, 0);
    light.position.copy(direction).normalize().multiplyScalar(4.5).add(light.target.position);
    light.color.setRGB(...colour);
    light.target.updateMatrixWorld();
  }

  /**
   * Large softboxes: each still frame is lit from one point on each, and from two of the sky.
   * Lights that stay where they were keep the shadows they cast.
   */
  private light(i: number): void {
    if (i === this.lit) return;
    this.lit = i;
    for (const light of this.lamps) light.shadow.needsUpdate = true;
    const still = i > 0;
    let floor = 0;
    for (const [k, { light, at, wide, tall, colour }] of this.boxes.entries()) {
      const d = new THREE.Vector3(...at);
      floor += (colour[1] * d.y) / d.length();
      if (still) {
        const x = new THREE.Vector3(0, 1, 0).cross(d).normalize();
        const y = d.clone().cross(x).normalize();
        const [u, v] = spread(i - 1, KEYS + k);
        d.addScaledVector(x, (u - 0.5) * wide);
        d.addScaledVector(y, (v - 0.5) * tall);
      }
      this.aim(light, d, colour);
    }
    if (still) {
      skyShare.value = 0;
      this.skies.forEach((light, k) => {
        // Both of a frame's sky lights come from one sequence, twice as long.
        const s = this.sampler.sample(spread(2 * (i - 1) + k, SKY));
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

  /** Fits the pictures to the canvas; `pace` is the share of the screen's pixels each way that are drawn. */
  private measure(pace: number): { ratio: number; resized: boolean } {
    const { clientWidth, clientHeight } = this.canvas;
    const ratio = Math.min(
      Math.min(2, devicePixelRatio) * pace,
      Math.sqrt(LARGEST / Math.max(1, clientWidth * clientHeight)),
    );
    return { ratio, resized: this.darkroom.resize(clientWidth * ratio, clientHeight * ratio) };
  }

  private tick(time: number): void {
    this.frame = 0;
    // `trackCompile` asks for a frame again once all pending compilations settle.
    if (this.compiling.size > 0) {
      this.blocked = true;
      return;
    }
    this.blocked = false;
    if (this.life.signal.aborted || document.hidden || this.canvas.clientWidth === 0) return;
    const seconds = Math.min(0.1, Math.max(0, time - this.last) / 1000);
    this.last = time;
    const animating = this.motion !== "still" && !this.clothed && this.shown.length > 0;
    if (animating) {
      // Unified bounded accumulator clock: pose and physics advance by the exact same `stepDt ∈ [1/240, 1/45]`
      // across all refresh rates (15..360+ Hz), priming frame 0 once and skipping zero-elapsed integration.
      const MIN_STEP = 1 / 240;
      const MAX_STEP = 1 / 45;
      this.motionAccum = Math.min(1 / 15, this.motionAccum + Math.max(0, seconds));
      if (!this.motionPrimed) {
        this.motionPrimed = true;
        for (const id of this.shown) {
          this.figures
            .get(id)
            ?.stepMotion(
              this.renderer,
              this.motion,
              this.motionTime,
              1 / 60,
              this.motionAccum < MIN_STEP,
            );
        }
      } else if (this.motionAccum < MIN_STEP) {
        // Rebase newly visible/rejoining figures at the current `motionTime` before tracking or drawing,
        // without stepping continuously visible figures off the accumulator.
        for (const id of this.shown) {
          const fig = this.figures.get(id);
          if (fig?.needsMotionSync(this.motion)) {
            fig.stepMotion(this.renderer, this.motion, this.motionTime, 1 / 60);
          }
        }
      }
      if (this.motionAccum >= MIN_STEP) {
        const span = this.motionAccum;
        this.motionAccum = 0;
        const steps = Math.max(1, Math.ceil(span / MAX_STEP));
        const stepDt = span / steps;
        for (let s = 0; s < steps; s++) {
          this.motionTime += stepDt;
          for (const id of this.shown) {
            this.figures
              .get(id)
              ?.stepMotion(this.renderer, this.motion, this.motionTime, stepDt, s === steps - 1);
          }
        }
      }
      // Keep the Face preset framed on live heads during Bend/Walk without overriding manual user orbit/pan.
      if (this.pose === "face" && this.orbit.framed) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let n = 0;
        for (const id of this.shown) {
          const fig = this.figures.get(id);
          if (fig === undefined) continue;
          const p = fig.liveHeadPoint();
          sx += p.x;
          sy += p.y;
          sz += p.z;
          n++;
        }
        if (n > 0) this.orbit.trackTarget(sx / n, sy / n, sz / n);
      }
      this.stale = true;
    }
    const orbiting = this.orbit.update(seconds);
    const moving = orbiting || animating;
    const close =
      this.shown.length > 0 &&
      (this.orbit.goal.distance < 1.65 || (this.pose === "face" && this.orbit.framed));
    // Full sharpness at rest; in motion, pixels make way for smoothness if the machine needs it.
    this.slow = moving ? this.slow * 0.9 + seconds * 0.1 : 0;
    // At portrait distances a jump straight to 60% loses the lash and hair
    // edges. Keep an intermediate step, with separate down/up thresholds.
    if (!moving) this.pace = 1;
    else if (!close) {
      if (this.slow > 0.024) this.pace = 0.6;
    } else if (this.slow > 0.044) this.pace = 0.6;
    else if ((this.pace === 1 && this.slow > 0.024) || (this.pace === 0.6 && this.slow < 0.029))
      this.pace = 0.85;
    const { clientHeight } = this.canvas;
    const { ratio, resized } = this.measure(this.pace);
    const fresh = resized || this.stale;
    if (this.stale) this.lit = -1;
    this.stale = false;
    if (fresh) this.samples = 0;
    this.renderer.updateFrame();
    const { width, height } = this.darkroom;
    const i = moving ? 0 : this.samples;
    this.light(i);
    const { camera } = this;
    camera.aspect = width / height;
    const needFar = Math.max(45, Math.max(this.orbit.goal.distance, camera.position.length()) + 15);
    if (camera.far !== needFar) camera.far = needFar;
    camera.near = this.nearest();
    // In motion each frame leans on the one before it (when only camera orbits), or draws crisp when body animates.
    const [u, v] = spread(moving ? this.turned++ % 8 : Math.max(0, i - 1), PIXEL);
    // Everything sits above the measured bottom controls, even when touch bars wrap on narrow phones.
    const reserved = Math.min(this.bar, Math.max(0, clientHeight - 96));
    const lift = (reserved * ratio) / 2;
    camera.setViewOffset(width, height, u - 0.5, lift + v - 0.5, width, height);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.pixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
    if (this.atlas?.select(close)) {
      void this.atlas.load(this.renderer, this.life.signal).then((loaded) => {
        if (loaded && !this.life.signal.aborted) {
          this.stale = true;
          this.wake();
        }
      });
    }
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj, camera.coordinateSystem);
    this.darkroom.expose(
      this.scene,
      camera,
      animating ? 1 : moving && !fresh ? 0.55 : 1 / Math.max(1, i),
      i === 0 || i >= ENOUGH,
      this.shown.flatMap((id) => this.figures.get(id)!.sievesFor(this.frustum)),
    );
    this.samples = i + 1;
    // An empty room is drawn once, to have it ready; nobody looks at it.
    if (moving || !(this.finished || this.shown.length === 0))
      this.frame = requestAnimationFrame((next) => this.tick(next));
  }

  dispose(): void {
    this.life.abort();
    cancelAnimationFrame(this.frame);
    this.figures.clear();
    void this.compiled().then(() => {
      const { stock, renderer } = this;
      for (const guest of this.guests) if (stock !== null) guest.dispose(stock.weave);
      this.guests.clear();
      releaseHairBufferPool(renderer);
      stock?.dynamics.dispose();
      stock?.weave.dispose();
      this.darkroom.dispose();
      this.atlas?.dispose();
      void this.scans.then(
        (maps) => {
          for (const scan of Object.values(maps) as THREE.Texture[]) scan.dispose();
        },
        () => undefined,
      );
      this.scene.environment?.dispose();
      close(renderer, this.device);
    });
  }
}
