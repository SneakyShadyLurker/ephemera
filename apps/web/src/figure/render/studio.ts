import { canShowFigure, type FigureSpec, type FigureState, type Rgb } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { type Lashes, lashes } from "../body/brows.ts";
import {
  type HeadBasis,
  isPortraitCoefficients,
  type PortraitCoefficients,
  synthesizeHead,
} from "../body/dense.ts";
import { FIGURE_MOTIONS, type FigureMotion, type PlaybackMotion } from "../body/motion.ts";
import { isDensePortrait, type PortraitLandmarks } from "../body/portrait.ts";
import { paced } from "../body/work.ts";
import { MOTION_HZ } from "../sim/dynamic.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { backdrop, Darkroom } from "./darkroom.ts";
import { DynamicTopology } from "./dynamics.ts";
import { type Build, buildFigure, CASTERS, Figure } from "./figure.ts";
import { SKY_SHARE, StudioLighting, skyTexture } from "./light.ts";
import { motionOutput, type N, tsl, type Uniform } from "./nodes.ts";
import { clearRayIntervals, NEAR, Orbit, type Pose, type View } from "./orbit.ts";
import { spread } from "./samples.ts";
import { LARGEST } from "./sieve.ts";
import { FaceAtlas, loadScans, type Scans, uploadScans, wanted } from "./skin.ts";
import { AIM, castPanel, DISTANCE, PANELS } from "./softbox.ts";
import { releaseHairBufferPool } from "./strands.ts";
import { Weave, type WeaveTopology } from "./surface.ts";
import { backdropAt } from "./tone.ts";
import { canCount, marks } from "./visible.ts";

const { float, mix, output, positionWorld, smoothstep, uniform, vec3, vec4 } = tsl;

/** What the studio asks of a graphics device beyond the basics, where there is any. */
const FEATURES = ["core-features-and-limits", "float32-filterable", "primitive-index"] as const;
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

/** Any face geometry accepted by `Studio.invite`: sparse landmarks, precomputed head surface, or persisted coefficients. */
export type PortraitInput = PortraitLandmarks | PortraitCoefficients;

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
  private readonly loadHead: ((signal: AbortSignal) => Promise<HeadBasis>) | undefined;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, NEAR, 45);
  private readonly frustum = new THREE.Frustum();
  private readonly viewProj = new THREE.Matrix4();
  private readonly darkroom: Darkroom;
  private readonly lamps: readonly THREE.DirectionalLight[];
  private readonly lightSample = uniform(new THREE.Vector2());
  private readonly shadowSpan = uniform(2.5);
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
  /** Direct non-cached dense fits (without persisted coefficients) tracked by figure instance. */
  private readonly fitted = new WeakMap<Figure, { portrait: PortraitLandmarks; words: string }>();
  private shown: readonly string[] = [];
  private heldView: { id: string; x: number } | undefined;
  private presented: (() => void) | undefined;
  private clothed = false;
  private state: FigureState = "relaxed";
  private motion: PlaybackMotion = FIGURE_MOTIONS[0];
  private motionTime = 0;
  private motionAccum = 0;
  private motionPrimed = false;
  controls: HTMLElement | null = null;
  private bar = BAR;
  private pose: Pose = "turned";
  /** Told of every fixed view taken. */
  posed: (pose: Pose) => void = () => undefined;
  /** Index zero invalidates temporal history after a cut or a change of subject. */
  private samples = 0;
  private pending = 0;
  private frame = 0;
  private last = 0;
  private readonly life = new AbortController();

  private constructor(
    canvas: HTMLCanvasElement,
    device: GPUDevice,
    counting: boolean,
    renderer: THREE.WebGPURenderer,
    scans: Promise<Scans>,
    cache?: BuildCache,
    loadHead?: (signal: AbortSignal) => Promise<HeadBasis>,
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
    this.loadHead = loadHead;
    this.darkroom = new Darkroom(renderer, counting, this.centre);
    let floor = 0;
    const lamp = (size: number, direction: THREE.Vector3, colour: Rgb) => {
      const light = new THREE.DirectionalLight(0xffffff, 1);
      floor += colour[1] * direction.y;
      light.target.position.copy(AIM);
      light.position.copy(AIM).addScaledVector(direction, DISTANCE);
      light.color.setRGB(...colour);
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
    const sky = (at: [number, number, number], colour: Rgb) => {
      const light = lamp(1024, new THREE.Vector3(...at).normalize(), colour);
      light.userData.skyStrength = colour[1];
      return light;
    };
    this.lamps = [
      ...PANELS.map((box, i) => {
        const light = lamp(i < 2 ? 2048 : 1024, box.direction, box.colour);
        castPanel(light, box, this.lightSample, this.shadowSpan);
        return light;
      }),
      sky([-0.35, 1, 0.45], [0.95, 0.95, 0.96]),
      sky([0.55, 0.6, 0.3], [0.55, 0.56, 0.6]),
    ];
    this.furnish(floor);
    this.orbit = new Orbit(this.camera, canvas, () => this.wake(false), this.life.signal);
    this.orbit.clearance = (view, direction, floor) => this.viewClearance(view, direction, floor);
    const size = new ResizeObserver(() => this.wake(false));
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
    loadHead?: (signal: AbortSignal) => Promise<HeadBasis>,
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
    // The studio owns the frame clock, including visibility and GPU backpressure.
    renderer.frameAutoUpdate = false;
    let studio: Studio | null = null;
    try {
      const [counting] = await Promise.all([canCount(device), renderer.init()]);
      stopLoop(renderer);
      signal.throwIfAborted();
      // The empty room readies its lights, floor and toning while the model is still on its way.
      studio = new Studio(canvas, device, counting, renderer, scans, cache, loadHead);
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

  private furnish(direct: number): void {
    const { scene } = this;
    const { map, floor } = skyTexture();
    scene.environment = map;
    scene.environmentIntensity = 1;
    // The floor is the backdrop itself, darkened where light is blocked.
    const wall = backdrop(this.centre, this.edge);
    const material = new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 1 });
    const set = material as unknown as Record<string, N>;
    set.specularIntensityNode = float(0);
    material.mrtNode = motionOutput(vec3(0), "floor");
    set.receivedShadowPositionNode = positionWorld.sub(vec3(0, 0.0036, 0));
    const lit = output.rgb.mul(Math.PI).div(direct + floor * SKY_SHARE);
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

  /** Deterministic build-cache key for card figures and persisted coefficient fits; undefined for raw landmarks. */
  private cacheWords(spec: FigureSpec, portrait?: PortraitInput): string | undefined {
    if (portrait === undefined) return JSON.stringify(spec);
    if (isPortraitCoefficients(portrait)) return JSON.stringify([spec, portrait.coefficients]);
    return undefined;
  }

  /** Builds or reuses one person. Persisted coefficient fits share the tab build cache; raw sparse landmarks stay uncached. */
  async invite(
    id: string,
    spec: FigureSpec,
    signal: AbortSignal,
    portrait?: PortraitInput,
  ): Promise<Shape> {
    if (!canShowFigure(spec))
      throw new Error("The studio requires an explicit adult age on the current cast entry");
    const { stock } = this;
    if (stock === null) throw new Error("The studio has no body model yet");
    const known = this.figures.get(id);
    if (known !== undefined && this.knows(id, spec, portrait)) return known.shape;
    const words = this.cacheWords(spec, portrait);
    const cached = words === undefined ? undefined : this.cache?.get(words);
    // Validate direct landmarks before starting parallel work on the materials.
    const directPlan =
      cached !== undefined
        ? cached
        : isPortraitCoefficients(portrait)
          ? portrait.portrait !== undefined
            ? buildFigure(stock.engine, spec, portrait.portrait)
            : undefined
          : buildFigure(stock.engine, spec, portrait);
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
        clothed: this.clothed,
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
      if (directPlan !== undefined) {
        if ("shape" in directPlan) build = directPlan;
        else {
          build = await paced(directPlan, alive);
          if (words !== undefined) this.cache?.set(words, build);
        }
      } else {
        if (!isPortraitCoefficients(portrait) || this.loadHead === undefined)
          throw new Error("The studio has no head basis loader");
        const basis = await wanted(this.loadHead(alive), alive);
        const dense = synthesizeHead(basis, portrait.coefficients);
        build = await paced(buildFigure(stock.engine, spec, dense), alive);
        if (words !== undefined) this.cache?.set(words, build);
      }
      figure = await wanted(described, alive);
      const { passes, scalp } = figure.embody(build);
      const live = scalp
        ? this.darkroom.prepare(this.scene, this.camera, passes, scalp)
        : this.renderer.compileComputeAsync(passes);
      await wanted(this.trackCompile(live), alive);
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
   * in parallel with the body calculation. Only a finished row is drawn.
   */
  private async prepare(passes: readonly THREE.ComputeNode[]): Promise<void> {
    this.measure();
    const { width, height } = this.darkroom;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const compiled = this.trackCompile(this.darkroom.prepare(this.scene, this.camera, passes));
    await compiled;
    this.wake();
  }

  /** Keep the last complete frame while building replacements. Leave the
   * rigs alone so unchanged group members keep their motion history. */
  hold(): void {
    // invite() can replace even the watched rig. Remember its old position
    // by identity across successive edits until the new row is complete.
    this.heldView ??= this.watched();
    this.shown = [];
    this.presented = undefined;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Arrange the finished row and report when its first frame reaches the GPU. */
  show(ids: readonly string[], anew: boolean, presented?: () => void): void {
    this.presented = presented;
    const watched = this.heldView ?? this.watched();
    this.heldView = undefined;
    this.samples = 0;
    this.shown = ids.filter((id) => this.figures.has(id));
    const row = this.shown.map((id) => this.figures.get(id)!);
    const halves = row.map((figure) => figure.half);
    let x = -halves.reduce((sum, half) => sum + 2 * half, ROOM * (row.length - 1)) / 2;
    for (const [id, figure] of this.figures) figure.visible = this.shown.includes(id);
    let mark = 1;
    row.forEach((figure, i) => {
      figure.sync(this.renderer, this.clothed, this.state);
      mark = figure.stand(x + halves[i]!, mark);
      x += 2 * halves[i]! + ROOM;
    });
    const reach = Math.max(1.25, this.half + 0.35);
    this.shadowSpan.value = reach * 2;
    for (const light of this.lamps) {
      const { camera } = light.shadow;
      camera.left = camera.bottom = -reach;
      camera.right = camera.top = reach;
      camera.updateProjectionMatrix();
    }
    this.orbit.reach = Math.max(0.4, this.half);
    if (anew || this.orbit.framed) this.look(this.pose, false);
    else {
      if (watched && this.shown.includes(watched.id)) {
        this.orbit.follow(this.figures.get(watched.id)!.group.position.x - watched.x);
      }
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

  private watched(): { id: string; x: number } | undefined {
    const centre = this.orbit.goal.x;
    let nearest: { id: string; x: number } | undefined;
    for (const id of this.shown) {
      const x = this.figures.get(id)!.group.position.x;
      if (!nearest || Math.abs(x - centre) < Math.abs(nearest.x - centre)) nearest = { id, x };
    }
    return nearest;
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
    if (!glide) this.samples = 0;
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
    for (const id of this.shown) {
      const figure = this.figures.get(id)!;
      figure.setClothed(this.renderer, clothed);
    }
    this.orbit.clampDistance();
    this.wake();
  }

  /** Switches currently shown figures between physiological states; hidden ones sync on rejoin. */
  setState(state: FigureState): void {
    if (this.state === state) return;
    this.state = state;
    for (const id of this.shown) this.figures.get(id)?.setState(this.renderer, state);
    this.orbit.clampDistance();
    this.wake();
  }

  /** Select a new clip and rebase its first pose. */
  setMotion(clip: FigureMotion, reducedMotion = false): void {
    const motion = clip === "idle" && reducedMotion ? "relaxedIdle" : clip;
    if (this.motion === motion) return;
    this.motion = motion;
    this.motionTime = 0;
    this.motionAccum = 0;
    this.motionPrimed = false;
    this.wake();
  }

  setTracing(tracing: boolean): void {
    if (this.darkroom.tracing.value === Number(tracing)) return;
    this.darkroom.tracing.value = Number(tracing);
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
  knows(id: string, spec: FigureSpec, portrait?: PortraitInput): boolean {
    const words = this.cacheWords(spec, portrait);
    if (words !== undefined) return this.built.get(id) === words;
    // Supplied sparse coordinates may change between calls. Always validate
    // and build those anew. Only a selected worker crop has a stable identity.
    if (!isDensePortrait(portrait)) return false;
    const figure = this.figures.get(id);
    const match = figure && this.fitted.get(figure);
    return match?.portrait === portrait && match.words === JSON.stringify(spec);
  }

  /** Camera movement reprojects history. Structural changes start a fresh sequence. */
  private wake(reset = true): void {
    if (reset) this.samples = 0;
    if (this.frame === 0 && !this.life.signal.aborted) {
      this.last = performance.now();
      this.frame = requestAnimationFrame((time) => this.tick(time));
    }
  }

  /** Keep full resolution through turns and animation, within the render target budget. */
  private measure(): number {
    const { clientWidth, clientHeight } = this.canvas;
    const ratio = Math.min(
      2,
      devicePixelRatio,
      Math.sqrt(LARGEST / Math.max(1, clientWidth * clientHeight)),
    );
    // ResizeObserver runs *after* animation callbacks. Frame the very first
    // picture at the new size with the current (possibly wrapped) controls.
    const bar = Math.max(BAR, (this.controls?.offsetHeight ?? 0) + 16);
    if (this.darkroom.resize(clientWidth * ratio, clientHeight * ratio) || this.bar !== bar) {
      this.bar = bar;
      this.samples = 0;
      if (this.shown.length && this.orbit.framed) this.look(this.pose, false);
    }
    return ratio;
  }

  private tick(time: number): void {
    // `trackCompile` asks for a frame again once all pending compilations settle.
    if (this.compiling.size > 0) {
      this.frame = 0;
      this.blocked = true;
      return;
    }
    this.blocked = false;
    if (
      this.life.signal.aborted ||
      document.hidden ||
      this.canvas.clientWidth === 0 ||
      this.shown.length === 0
    ) {
      this.frame = 0;
      return;
    }
    if (this.pending >= 2) {
      this.frame = requestAnimationFrame((next) => this.tick(next));
      return;
    }
    const ratio = this.measure();
    this.frame = 0;
    const seconds = Math.min(0.1, Math.max(0, time - this.last) / 1000);
    this.last = time;
    // Keep pressure, damping and recoil independent of display refresh. Bank
    // fractional ticks so the skeleton and tissue advance by the same time.
    this.motionAccum += Math.min(1 / 15, seconds);
    const due = Math.floor(this.motionAccum * MOTION_HZ + 1e-7);
    let advanced = due > 0;
    for (const id of this.shown) {
      const figure = this.figures.get(id)!;
      if (this.motionPrimed && !figure.needsMotionSync(this.motion)) continue;
      // Rebasing transfers the standing preload but runs no dynamic solve.
      // Keep that surface private. Even on a zero-time first frame, solve
      // contact and pressure at the current pose before publishing the skin.
      figure.stepMotion(this.renderer, this.motion, this.motionTime, 1 / MOTION_HZ, false);
      if (due === 0) figure.stepMotion(this.renderer, this.motion, this.motionTime, 1 / MOTION_HZ);
      advanced = true;
    }
    this.motionPrimed = true;
    if (due > 0) {
      this.motionAccum = Math.max(0, this.motionAccum - due / MOTION_HZ);
      // Space pose samples evenly, at most 1/45 s apart. Submit the skin
      // for drawing only on the last batch of a long display frame.
      const steps = Math.ceil(due / Math.floor(MOTION_HZ / 45));
      let done = 0;
      for (let s = 0; s < steps; s++) {
        const end = Math.round(((s + 1) * due) / steps);
        const stepDt = (end - done) / MOTION_HZ;
        done = end;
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
    this.orbit.update(seconds);
    const close = this.orbit.goal.distance < 1.65 || (this.pose === "face" && this.orbit.framed);
    const { clientHeight } = this.canvas;
    if (advanced || this.samples === 0) {
      for (const light of this.lamps) light.shadow.needsUpdate = true;
    }
    const { width, height } = this.darkroom;
    const { camera } = this;
    camera.aspect = width / height;
    const needFar = Math.max(45, Math.max(this.orbit.goal.distance, camera.position.length()) + 15);
    if (camera.far !== needFar) camera.far = needFar;
    camera.near = this.nearest();
    // Everything sits above the measured bottom controls, even when touch bars wrap on narrow phones.
    const reserved = Math.min(this.bar, Math.max(0, clientHeight - 96));
    const lift = (reserved * ratio) / 2;
    camera.updateMatrixWorld();
    this.pixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
    if (this.atlas?.select(close)) {
      void this.atlas.load(this.renderer, this.life.signal).then((loaded) => {
        if (loaded && !this.life.signal.aborted) this.wake();
      });
    }
    this.renderer.updateFrame();
    // A short, repeatable coverage cycle. Illumination samples continue independently.
    const [u, v] = spread(this.samples % 16, 0);
    this.lightSample.value.set(...spread(this.samples, 1));
    camera.setViewOffset(width, height, u - 0.5, lift + v - 0.5, width, height);
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj, camera.coordinateSystem);
    const figures = this.shown.map((id) => this.figures.get(id)!);
    this.darkroom.expose(
      this.scene,
      camera,
      this.samples++,
      advanced,
      figures,
      figures.flatMap((fig) => fig.sievesFor(this.frustum)),
    );
    // Reveal the canvas only after the GPU finishes this occupied frame.
    // Later rows have their own callback even when one frame is still queued.
    const presented = this.presented;
    this.presented = undefined;
    this.pending++;
    void this.device.queue.onSubmittedWorkDone().then(
      () => {
        this.pending--;
        if (!this.life.signal.aborted) presented?.();
      },
      () => this.pending--,
    );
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
