import {
  canShowFigure,
  DEFAULT_SETTINGS,
  DRESSING_LIMITS,
  type FigureGesture,
  type FigureMotion,
  type FigureSpec,
  type FigureState,
  faceValues,
  type HairStroke,
  type Rgb,
} from "@ephemera/core";
import { hashKey } from "@tanstack/react-query";
import * as THREE from "three/webgpu";
import { lashes } from "../body/brows.ts";
import { type HeadBasis, type PortraitCoefficients, synthesizeHead } from "../body/dense.ts";
import type { EyeExpression, EyeSide } from "../body/eyes.ts";
import { coilReach, prepareHair } from "../body/groom.ts";
import type { PlaybackMotion } from "../body/motion.ts";
import { paced } from "../body/work.ts";
import { MOTION_HZ } from "../sim/dynamic.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { backdrop, Darkroom } from "./darkroom.ts";
import { skyTexture } from "./daylight.ts";
import { DynamicTopology } from "./dynamics.ts";
import { type Build, buildFigure, Figure } from "./figure.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { clearRayIntervals, NEAR, Orbit, type Pose, type View, viewSpan } from "./orbit.ts";
import { Room } from "./room.ts";
import { spread } from "./samples.ts";
import { LARGEST, type Sieve } from "./sieve.ts";
import { FaceAtlas, loadScans, type Scans, uploadScans, wanted } from "./skin.ts";
import { releaseHairBufferPool } from "./strands.ts";
import { stageOf } from "./sunlight.ts";
import { Weave, type WeaveTopology } from "./surface.ts";
import { backdropAt } from "./tone.ts";
import { canCount } from "./visible.ts";

const { uniform } = tsl;

/** What the studio asks of a graphics device beyond the basics, where there is any. */
const FEATURES = [
  "core-features-and-limits",
  "float32-filterable",
  "primitive-index",
  "indirect-first-instance",
  "subgroups",
] as const;
/** CSS pixels at the foot of the canvas that the page's own bar covers. */
const BAR = 56;
/** Metres hair may stand off a body. */
const LOOSE = 0.35;
/** Metres between two people who stand beside each other. */
const ROOM = 0.1;
/** Approximate standing eye line as a fraction of height. */
const EYE_LINE = 0.925;

/** Keep cast order. Alternate the depth of the footprints, bringing the
 * shorter line forward. A pair needs less overlap than a longer group.
 * The discs swept in a turn meet on the diagonal, never across an arm. */
function floorMarks(row: readonly Figure[], standing: boolean) {
  if (row.length < 2) return row.map(() => ({ x: 0, z: 0 }));
  const radius = row.map((figure) => (standing ? figure.standingHalf : figure.rowHalf));
  const depth = standing ? (row.length === 2 ? 0.56 : 0.74) : 0;
  const across = Math.sqrt(1 - depth * depth);
  const mean = (parity: number) => {
    const line = row.filter((_, i) => i % 2 === parity);
    return line.reduce((sum, figure) => sum + figure.shape.height, 0) / line.length;
  };
  const front = standing && mean(1) < mean(0) ? 1 : 0;
  const places = radius.map((r, i) => ({
    x: 0,
    z: (depth === 0 || i % 2 === front ? depth : -depth) * r,
  }));
  for (let i = 1; i < row.length; i++) {
    const gap = across * (radius[i - 1]! + radius[i]!) + (standing ? 0 : ROOM);
    const next = places[i]!;
    next.x = places[i - 1]!.x + gap;
    // Two broad neighbours can flank a much narrower person.
    if (standing && i > 1)
      next.x = Math.max(next.x, places[i - 2]!.x + radius[i - 2]! + radius[i]!);
  }
  const centre = (places.at(-1)!.x + radius.at(-1)! - radius[0]!) / 2;
  for (const place of places) place.x -= centre;
  return places;
}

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

interface BuildCache {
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

/** What a figure is built from, as text: the key of its finished build. */
const wordsOf = (spec: FigureSpec, portrait?: PortraitCoefficients) =>
  hashKey([spec, portrait?.coefficients]);

// A painted guide changes neither its shape nor its attachment.
function unpainted({ dressing }: FigureSpec["hair"]) {
  if (!dressing) return;
  const { strokes, ...base } = dressing;
  const styling = strokes?.filter((s) => s.tool !== "dye");
  return styling?.length
    ? { ...base, strokes: styling }
    : Object.keys(base).length
      ? base
      : undefined;
}

// Ignore only the colour controls and their labels. Natural hair also
// colours other meshes, so changes to that pigment still require a refit.
const withoutDye = (spec: FigureSpec) =>
  hashKey([
    {
      ...spec,
      naturalHair: spec.naturalHair ?? spec.hair.root,
      hair: {
        ...spec.hair,
        root: undefined,
        tip: undefined,
        dye: undefined,
        dressing: unpainted(spec.hair),
      },
      eyes: undefined,
      bearing: undefined,
      makeup: undefined,
      accessories: undefined,
      facts: undefined,
    },
  ]);

const cutOf = ({ hair }: FigureSpec) =>
  hashKey([{ ...hair, condition: undefined, dressing: undefined }]);

interface StyleTarget {
  id: string;
  stroke: (root: HairStroke["root"], pull: HairStroke["pull"]) => void;
}

/** A daylight studio where each person turns in place. */
export class Studio {
  readonly orbit: Orbit;
  private styling: StyleTarget | null = null;
  private slow = false;
  private reduced = false;
  private readonly device: GPUDevice;
  private readonly subgroupMinSize: number;
  private readonly renderer: THREE.WebGPURenderer;
  private readonly canvas: HTMLCanvasElement;
  /** What every figure is made from; null until the body model is there. */
  private stock: Stock | null = null;
  private readonly scans: Promise<Scans>;
  private atlas?: FaceAtlas;
  private readonly cache: BuildCache;
  private readonly loadHead: (signal: AbortSignal) => Promise<HeadBasis>;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, NEAR, 45);
  private readonly frustum = new THREE.Frustum();
  private readonly viewProj = new THREE.Matrix4();
  private readonly computeBatch: THREE.ComputeNode[] = [];
  private readonly activeFigures: Figure[] = [];
  private readonly activeSieves: (readonly [Sieve, THREE.Matrix4])[] = [];
  private readonly darkroom: Darkroom;
  private readonly room: Room;
  private readonly lightSample = uniform(new THREE.Vector2());
  private readonly pixel: Uniform<number> = uniform(0.001);
  private readonly centre = uniform(new THREE.Vector3(0.27, 0.27, 0.275));
  private readonly edge = uniform(new THREE.Vector3(0.075, 0.077, 0.084));
  private readonly figures = new Map<string, Figure>();
  /** Shader variants already prepared on this device, including replaced figures. */
  private readonly rehearsed = new Set<string>();
  /** Everyone who holds anything on the graphics chip, those still being calculated included. */
  private readonly guests = new Set<Figure>();
  /** What the driver is compiling; no frame is drawn before it is done. */
  private readonly compiling = new Set<Promise<void>>();
  /** True when a scheduled frame was skipped while `compiling` was non-empty. */
  private blocked = false;
  /** What each figure was built from, as text: the same words need no second body. */
  private readonly built = new Map<string, string>();
  private shown: readonly string[] = [];
  private heldView: { id: string; x: number; z: number } | undefined;
  private presented: (() => void) | undefined;
  private clothed = false;
  private state: FigureState = "relaxed";
  private motion: PlaybackMotion = DEFAULT_SETTINGS.figureMotion;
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
    subgroupMinSize: number,
    counting: boolean,
    renderer: THREE.WebGPURenderer,
    scans: Promise<Scans>,
    cache: BuildCache,
    loadHead: (signal: AbortSignal) => Promise<HeadBasis>,
  ) {
    this.canvas = canvas;
    this.device = device;
    this.subgroupMinSize = subgroupMinSize;
    this.renderer = renderer;
    this.scans = scans.then((maps) => {
      if (!this.life.signal.aborted) uploadScans(renderer, maps);
      return maps;
    });
    this.scans.catch(() => undefined);
    this.cache = cache;
    this.loadHead = loadHead;
    const { map, floor } = skyTexture();
    this.darkroom = new Darkroom(renderer, counting, floor, subgroupMinSize);
    this.scene.environment = map;
    (this.scene as unknown as Record<string, N>).backgroundNode = backdrop(this.centre, this.edge);
    this.room = new Room(this.scene, this.lightSample, this.darkroom.transport.scene);
    this.orbit = new Orbit(this.camera, canvas, () => this.wake(false), this.life.signal);
    this.orbit.fingertip.focus = () => {
      const watched = this.watched();
      if (!watched) return undefined;
      const figure = this.figures.get(watched.id)!;
      return this.pose === "face" ? figure.liveHeadPoint().clone() : figure.liveTrunkPoint();
    };
    this.orbit.fingertip.pick = async (ray) => {
      const styling = this.styling;
      const candidates = this.shown.map((id) => this.figures.get(id)!);
      const hits = await Promise.all(
        candidates.map((figure, i) => figure.hit(ray, styling?.id === this.shown[i])),
      );
      let nearest = Infinity,
        index = -1;
      hits.forEach((hit, i) => {
        if (hit && hit.distance < nearest) {
          nearest = hit.distance;
          index = i;
        }
      });
      const hit = hits[index],
        figure = candidates[index];
      if (!hit || !figure || this.styling !== styling) return null;
      if (styling) {
        if (!hit.section || this.figures.get(styling.id) !== figure) return null;
        const { root, inverse } = hit.section;
        return {
          distance: nearest,
          take: (hand) => figure.touch(hit, hand, this.reduced),
          finish: (hand) => {
            if (this.styling !== styling || this.figures.get(styling.id) !== figure) return;
            const pull = hand.travel
              .clone()
              .applyMatrix3(inverse)
              .multiplyScalar(1000)
              .clampLength(0, DRESSING_LIMITS.pull)
              .round();
            styling.stroke(root, [pull.x, pull.y, pull.z]);
          },
        };
      }
      return { distance: nearest, take: (hand) => figure.touch(hit, hand, this.reduced) };
    };
    this.orbit.clearance = (view, direction, floor) => this.viewClearance(view, direction, floor);
    const size = new ResizeObserver(() => this.wake(false));
    size.observe(canvas);
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) this.orbit.cancelGesture();
        this.wake();
      },
      { signal: this.life.signal },
    );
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
    cache: BuildCache,
    loadHead: (signal: AbortSignal) => Promise<HeadBasis>,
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
    const wgslFeatures = navigator.gpu?.wgslLanguageFeatures;
    const hasSubgroupExtensions =
      wgslFeatures?.has("subgroup_id") === true &&
      wgslFeatures?.has("subgroup_uniformity") === true;
    const subgroupMinSize =
      device.features.has("subgroups") && hasSubgroupExtensions
        ? ((adapter.info as { subgroupMinSize?: number } | undefined)?.subgroupMinSize ?? 0)
        : 0;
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
      // Build and compile the room while the model is still on its way.
      studio = new Studio(
        canvas,
        device,
        subgroupMinSize,
        counting,
        renderer,
        scans,
        cache,
        loadHead,
      );
      await paced(studio.room.furnish(studio.centre), until);
      // This warm-up is optional. The first figure compiles the room
      // again and reports any failure to the preview.
      void studio.prepare([]).catch(() => undefined);
      const { engine, topology } = await wanted(loading, signal);
      studio.stock = {
        engine,
        weave: Weave.fromTopology(topology, renderer),
        dynamics: new DynamicTopology(engine.model, subgroupMinSize),
      };
      return studio;
    } catch (error) {
      if (studio === null) close(renderer, device);
      else studio.dispose();
      throw error;
    }
  }

  /** Builds or reuses one person. */
  async invite(
    id: string,
    spec: FigureSpec,
    signal: AbortSignal,
    portrait?: PortraitCoefficients,
    clay = false,
  ): Promise<Shape> {
    if (!canShowFigure(spec))
      throw new Error("The studio requires an explicit adult age on the current cast entry");
    const { stock } = this;
    if (stock === null) throw new Error("The studio has no body model yet");
    const known = this.figures.get(id);
    if (known !== undefined && this.knows(id, spec, portrait, clay)) return known.shape;
    const words = wordsOf(spec, portrait);
    // Current-chat builds can be reused on this stage only. The tab's
    // cache can outlive a cleared chat or a discarded reply.
    const cache = spec.liveCast ? undefined : this.cache;
    const cached = cache?.get(words);
    // If the calculation fails before the scans arrive, cancel the other branch too.
    const pending = new AbortController();
    const alive = AbortSignal.any([signal, this.life.signal, pending.signal]);
    // A brush stroke, shifted part or rinse changes only the scalp. Match
    // the whole fitted body and portrait before sharing any cached data.
    const priorKey = this.built.get(id);
    const prior = priorKey ? cache?.get(priorKey) : undefined;
    const stylingOnly =
      known?.clay === clay &&
      prior &&
      wordsOf(prior.spec, portrait) === priorKey &&
      withoutDye(spec) === withoutDye(prior.spec);
    const band = spec.accessories?.Headband,
      before = prior?.spec.accessories?.Headband;
    const compress = band?.size !== before?.size || band?.offset !== before?.offset;
    if (stylingOnly && (!compress || !prior.hair)) {
      alive.throwIfAborted();
      known.recolour(spec);
      this.built.set(id, words);
      if (!cached) cache?.set(words, { ...prior, spec });
      return known.shape;
    }
    if (
      known?.clay === clay &&
      prior?.hair &&
      // The first user change also updates the text in the facts panel.
      (stylingOnly ||
        (wordsOf({ ...spec, hair: prior.spec.hair, facts: prior.spec.facts }, portrait) ===
          priorKey &&
          cutOf(spec) === cutOf(prior.spec)))
    ) {
      const hair =
        cached?.hair ??
        (stylingOnly
          ? prior.hair
          : await paced(
              prepareHair(
                stock.engine.model,
                prior.shape.skin,
                spec.hair,
                spec.seed,
                undefined,
                faceValues(spec).hairline,
                prior.hair.skull,
              ),
              alive,
            ));
      if (hair) {
        const fitted = known.fitScalp(spec, hair);
        try {
          await this.trackCompile(
            this.darkroom.prepare(this.scene, this.camera, fitted.passes, fitted.meshes),
          );
          alive.throwIfAborted();
        } catch (error) {
          known.releaseScalp(fitted.meshes);
          throw error;
        }
        known.wearScalp(fitted);
        this.built.set(id, words);
        if (!cached) cache?.set(words, { ...prior, spec, hair });
        return known.shape;
      }
    }
    // The fitted bed adds a storage binding for both finishes.
    const variant = `${clay ? "clay" : "skin"}:${spec.intimate.anatomy}`;
    const first = !this.rehearsed.has(variant);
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
        lashes: lashes(stock.engine.model, spec),
        pixel: this.pixel,
        counting: this.darkroom.counting,
        clay,
        clothed: this.clothed,
        state: this.state,
      });
      this.guests.add(figure);
      if (!first) {
        // Compute pipelines are cached per ComputeNode instance; prepare both surface tiers async before display.
        await wanted(
          this.trackCompile(this.renderer.compileComputeAsync(figure.surfacePasses())),
          alive,
        );
        return figure;
      }
      this.admit(figure);
      await this.prepare(figure.rehearse());
      return figure;
    };
    try {
      const described = describe();
      described.catch(() => undefined);
      const build = cached ?? (await this.calculate(stock.engine, spec, portrait, alive));
      if (build !== cached) cache?.set(words, build);
      figure = await wanted(described, alive);
      const { passes, scalp } = figure.embody(build, !!portrait);
      const live = scalp
        ? this.darkroom.prepare(this.scene, this.camera, passes, scalp)
        : this.renderer.compileComputeAsync(passes);
      await wanted(this.trackCompile(live), alive);
      figure.syncAttached(this.renderer);
      this.rehearsed.add(variant);
    } catch (error) {
      pending.abort();
      if (figure !== null) this.dismiss(figure);
      throw error;
    }
    if (known !== undefined) this.dismiss(known);
    figure.visible = false;
    if (!first) this.admit(figure);
    this.figures.set(id, figure);
    this.built.set(id, words);
    return figure.shape;
  }

  /** The body of a card figure or of a matched portrait, whose surface a scan leaves in the tab. */
  private async calculate(
    engine: Engine,
    spec: FigureSpec,
    portrait: PortraitCoefficients | undefined,
    alive: AbortSignal,
  ): Promise<Build> {
    let head = portrait?.portrait;
    if (portrait && !head)
      head = synthesizeHead(await wanted(this.loadHead(alive), alive), portrait.coefficients);
    return paced(buildFigure(engine, spec, head), alive);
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
    const compiled = work.finally(() => {
      this.compiling.delete(settled);
      if (this.compiling.size === 0 && this.blocked) {
        this.blocked = false;
        this.wake();
      }
    });
    // Disposal only waits for completion. The caller needs the actual
    // result so a failed replacement never displaces a working figure.
    const settled = compiled.catch(() => undefined);
    this.compiling.add(settled);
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
    this.orbit.cancelGesture();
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
    this.orbit.cancelGesture();
    this.presented = presented;
    const watched = this.heldView ?? this.watched();
    this.heldView = undefined;
    this.samples = 0;
    this.shown = ids.filter((id) => this.figures.has(id));
    const row = this.shown.map((id) => this.figures.get(id)!);
    this.orbit.clay = row.length > 0 && row.every((figure) => figure.clay);
    for (const [id, figure] of this.figures) figure.visible = this.shown.includes(id);
    for (const figure of row) figure.sync(this.renderer, this.clothed, this.state);
    this.arrange(row);
    if (anew) this.look(this.pose, false);
    else if (this.orbit.framed) this.frameView(false);
    else {
      this.follow(watched);
      this.wake();
    }
  }

  private arrange(row: readonly Figure[]): void {
    const standing = this.motion === "standing" && row.length > 1;
    const spots = floorMarks(row, standing);
    let mark = 1;
    let dancer = 0;
    row.forEach((figure, i) => {
      const { x, z } = spots[i]!;
      // Aim across the actual gap between standing eye heights. Assign
      // turns among dancers, even when a quiet companion stands between.
      const pitchTo = (j: number) =>
        row[j] &&
        Math.atan2(
          (EYE_LINE * (figure.shape.height - row[j].shape.height)) / 100,
          Math.hypot(x - spots[j]!.x, z - spots[j]!.z),
        );
      const part =
        row.length > 1 && !(standing && this.reduced)
          ? {
              index: i,
              dancer,
              previous: pitchTo(i - 1),
              next: pitchTo(i + 1),
              // Adjacent discs share a diagonal, even at different sizes.
              depthAngle: standing ? Math.asin(z / figure.standingHalf) : 0,
            }
          : undefined;
      mark = figure.stand(x, z, mark, part);
      if (figure.dancesInIdle) dancer++;
    });
    this.orbit.reach = Math.max(0.4, this.half);
    this.orbit.subjectDepth = standing ? () => this.watched()?.z : undefined;
    this.room.arrange(
      this.orbit.reach,
      row.map(({ group, rowHalf, standingHalf, shape }) =>
        stageOf(
          group.position.x,
          standing ? standingHalf + Math.abs(group.position.z) : rowHalf,
          shape.height / 100,
        ),
      ),
    );
  }

  /** Safe distance along `view`'s ray that places the near plane outside every blocking figure. */
  private viewClearance(view: View, direction: "out" | "in" = "out", floor = 0): number {
    const dy = Math.sin(view.rise);
    const dz = Math.cos(view.rise);
    // Near plane (0.05 m) + worst-case near-frustum corner radius (~0.025 m) + surface embossing margin (0.015 m).
    const margin = NEAR + 0.04;
    const intervals: (readonly [number, number])[] = [];
    for (const id of this.shown) {
      this.figures
        .get(id)
        ?.clearanceIntervals(view.x, view.y, view.z, 0, dy, dz, margin, intervals);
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

  private watched() {
    const centre = this.orbit.goal.x;
    let nearest: typeof this.heldView;
    for (const id of this.shown) {
      const { x, z } = this.figures.get(id)!.group.position;
      if (!nearest || Math.abs(x - centre) < Math.abs(nearest.x - centre)) nearest = { id, x, z };
    }
    return nearest;
  }

  private follow(watched: typeof this.heldView): void {
    if (watched && this.shown.includes(watched.id)) {
      const { x, z } = this.figures.get(watched.id)!.group.position;
      this.orbit.follow(x - watched.x, z === watched.z ? this.orbit.goal.z : z);
    } else {
      this.orbit.follow(0, this.watched()?.z ?? 0);
    }
    this.orbit.clampDistance();
  }

  /** Half the width of everyone shown. */
  private get half(): number {
    return this.shown.reduce((most, id) => {
      const figure = this.figures.get(id)!;
      const half = this.motion === "bend" ? figure.rowHalf : figure.half;
      return Math.max(most, Math.abs(figure.group.position.x) + half);
    }, 0);
  }

  /** Takes a fixed view, framed to the canvas. */
  look(pose: Pose, glide: boolean): void {
    this.orbit.cancelGesture();
    this.pose = pose;
    this.posed(pose);
    const alone = this.shown.length < 2;
    const turns = {
      front: 0,
      turned: alone ? -0.42 : 0,
      side: -Math.PI / 2,
      back: Math.PI,
      face: alone ? -0.3 : 0,
    };
    const before = this.orbit.yaw;
    this.orbit.turnTo(turns[pose], glide);
    // A cut (including reduced-motion presets) must never look like an impact.
    if (this.orbit.yaw !== before) this.motionPrimed = false;
    this.frameView(glide);
  }

  /** Resizing or replacing a rig can refit the camera without interrupting a turn. */
  private frameView(glide: boolean): void {
    if (!glide) this.samples = 0;
    const { pose } = this;
    const row = this.shown.map((id) => this.figures.get(id)!);
    const heights = row.map((figure) => figure.shape.height / 100);
    const tallest = Math.max(1, ...heights);
    const shortest = Math.min(tallest, ...heights);
    const h = Math.max(1, this.canvas.clientHeight);
    const alone = row.length < 2;
    const standing = this.motion === "standing" && !alone;
    const aspect = Math.max(standing ? 1 / h : 0.2, this.canvas.clientWidth / h);
    const tangent = viewSpan(this.camera, 1) / 2;
    const reserved = Math.min(this.bar, Math.max(0, h - 96));
    const free = Math.max(0.25, 1 - reserved / h);
    const dancing = this.motion === "idle" && row.some((figure) => figure.dancesInIdle);
    const view: View = { rise: 0.035, distance: 0, x: 0, y: tallest * 0.485, z: 0 };
    if (pose === "face") {
      // From the shortest one's chin to the tallest one's crown, using the exact same `free` inset
      // as `Studio.tick`'s `setViewOffset` so wrapped touch controls never clip the crown.
      const span = ((tallest - shortest) * EYE_LINE) / 2;
      // Standing can move each head about 4% of body height either way.
      // Frame around the same mean as live tracking. One sitter can shift
      // against all the others, moving their head farther from that mean.
      const centres = row.map((figure) => figure.group.position.x);
      if (standing) {
        view.x = centres.reduce((sum, x) => sum + x, 0) / row.length;
        view.z = row.reduce((sum, figure) => sum + figure.group.position.z, 0) / row.length;
      }
      const nearest = standing ? Math.max(...row.map(({ group }) => group.position.z - view.z)) : 0;
      const sway = standing ? 2 * 0.04 * tallest * (1 - 1 / row.length) : 0;
      const outer = Math.max(0, ...centres.map((x) => Math.abs(x - view.x))) + sway;
      const frame = alone ? row[0]?.faceFrame : undefined;
      // When one person dips, tracking the row leaves half that travel
      // on either side of the centre. Reserve it once, including depth,
      // so the lens needn't pump on every weight change.
      const travel = dancing && !alone ? 0.1 * tallest : 0;
      view.y = shortest * EYE_LINE + span;
      view.distance =
        Math.max(
          ((frame?.halfHeight ?? 0.18) + span + travel) / (tangent * free),
          (outer + (frame?.halfWidth ?? 0.15) + travel) / (tangent * aspect),
        ) +
        travel +
        nearest;
    } else {
      // The upright crown can reach the top on a short, wide canvas.
      // Add room for tall hair above it without lowering the feet into the bar.
      let headroom = this.motion === "standing" ? 0.025 * tallest : 0;
      for (const { spec, shape } of row) {
        if (spec.hair.style !== "Afro" || spec.hair.tie !== "loose") continue;
        // The usual frame includes a short Afro. Raising the target and
        // increasing the half-height each provide half the extra room.
        const crown = shape.height / 100 + coilReach(spec.hair.length);
        headroom = Math.max(headroom, (crown - tallest * 1.045) / 2);
      }
      view.y += headroom;
      const slope = tangent * aspect;
      const vertical = (tallest * 0.545 + headroom) / (tangent * free) + 0.2;
      if (standing) {
        // Fit a tangent to each planted footprint at its own depth. Leave
        // a slim border for hair and the chat's fade, fixed through turns.
        const edge = slope * 0.91;
        view.distance = Math.max(
          ...row.map(({ group, standingHalf }) => {
            const { x, z } = group.position;
            const horizontal = (Math.abs(x) + standingHalf * Math.hypot(1, edge)) / edge;
            return z + Math.max(horizontal + 0.04, vertical);
          }),
        );
      } else {
        // The outside hand sweeps a circle as the player turns the row.
        // Fit its tangent to the edge of the frustum, including the depth
        // of the reach, so a rear three-quarter turn keeps the fingertips.
        const ensemble = dancing && !alone;
        const reach = ensemble
          ? 0.48 * Math.hypot(1, slope)
          : this.motion === "bend"
            ? 0.44
            : this.motion === "walk" || this.motion === "turn" || dancing
              ? 0.36
              : 0.29;
        const wide = Math.max(
          this.half + (alone ? (dancing ? 0.05 : 0) : 0.2),
          ...row.map((figure, i) => Math.abs(figure.group.position.x) + heights[i]! * reach),
        );
        view.distance = Math.max(vertical, wide / slope + (ensemble ? 0 : 0.2));
      }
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

  styleHair(target: StyleTarget) {
    this.styling = target;
    return () => {
      if (this.styling !== target) return;
      this.orbit.cancelGesture();
      this.styling = null;
    };
  }

  styleSection(near: HairStroke["root"]) {
    if (!this.styling) return;
    const root = this.figures.get(this.styling.id)?.hairRoot(near);
    if (root) this.styling.stroke(root, [0, 0, 0]);
  }

  gesture(id: string, cue: FigureGesture) {
    if (
      this.reduced ||
      !this.shown.includes(id) ||
      (this.motion !== "idle" && this.motion !== "standing")
    )
      return;
    this.figures.get(id)?.gesture(cue);
    this.wake();
  }

  express(id: string, expression: EyeExpression, wink?: EyeSide) {
    const eyes = this.figures.get(id)?.eyes;
    if (!eyes) return;
    eyes.expression = expression;
    if (wink) eyes.wink(wink);
  }

  /** Rebase only when the clip changes. Speed changes keep the current pose and momentum. */
  setMotion(clip: FigureMotion, reducedMotion = false, slow = false): void {
    this.slow = slow;
    const preferenceChanged = this.reduced !== reducedMotion;
    this.reduced = reducedMotion;
    const motion = clip === "idle" && reducedMotion ? "relaxedIdle" : clip;
    const regroup = this.shown.length > 1 && (this.motion === "standing" || motion === "standing");
    if (this.motion === motion) {
      if (regroup && preferenceChanged) {
        this.arrange(this.shown.map((id) => this.figures.get(id)!));
        this.wake();
      }
      return;
    }
    this.orbit.cancelGesture();
    const refitFaces =
      this.shown.length > 1 &&
      (this.motion === "idle" || motion === "idle" || this.motion === "standing");
    const watched =
      regroup && motion !== "standing" && !this.orbit.framed ? this.watched() : undefined;
    this.motion = motion;
    if (regroup) this.arrange(this.shown.map((id) => this.figures.get(id)!));
    this.motionTime = 0;
    this.motionAccum = 0;
    this.motionPrimed = false;
    // Standing starts head-on, then leaves the view in the player's hands.
    if (motion === "standing") this.look("front", !reducedMotion);
    else if (watched) this.follow(watched);
    // Cut out to the wider row with the clip. Gliding out would crop
    // the outer people for the first few frames of a stride.
    else if (this.shown.length && this.orbit.framed && (this.pose !== "face" || refitFaces))
      this.frameView(!reducedMotion && !regroup);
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
  knows(id: string, spec: FigureSpec, portrait?: PortraitCoefficients, clay = false): boolean {
    const figure = this.figures.get(id);
    if (!!figure?.clay !== clay) return false;
    return this.built.get(id) === wordsOf(spec, portrait);
  }

  /** The lab replaces only the display clock. All solver and drawing passes stay the same. */
  private manual = false;
  readonly lab = import.meta.env.DEV
    ? {
        start: () => {
          this.manual = true;
          cancelAnimationFrame(this.frame);
          this.frame = this.last = 0;
        },
        ready: async () => {
          await this.compiled();
          if (this.atlas?.select(this.pose === "face"))
            await this.atlas.load(this.renderer, this.life.signal);
        },
        step: (dt: number) => {
          if (document.hidden || this.life.signal.aborted || this.compiling.size)
            throw new Error("Keep the lab visible until capture finishes.");
          this.tick(this.last + dt * 1000);
          return {
            done: this.device.queue.onSubmittedWorkDone(),
            memory: this.renderer.info.memory.total,
            camera: this.camera,
            figure: this.activeFigures[0]!,
            read: (buffer: THREE.StorageBufferAttribute) =>
              this.renderer.getArrayBufferAsync(buffer),
          };
        },
      }
    : undefined;

  /** Camera movement reprojects history. Structural changes start a fresh sequence. */
  private wake(reset = true): void {
    if (reset) this.samples = 0;
    if (this.manual) return;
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
      if (this.shown.length && this.orbit.framed) this.frameView(false);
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
    this.motionAccum += Math.min(1 / 15, seconds) * (this.slow ? 0.25 : 1);
    const due = Math.floor(this.motionAccum * MOTION_HZ + 1e-7);
    let advanced = due > 0;
    for (const id of this.shown) {
      const figure = this.figures.get(id)!;
      figure.reducedMotion = this.reduced;
      if (this.motionPrimed && !figure.needsMotionSync(this.motion)) continue;
      // Rebasing transfers the standing preload but runs no dynamic solve.
      // Keep that surface private. Even on a zero-time first frame, solve
      // contact and pressure at the current pose before publishing the skin.
      figure.stepMotion(
        this.renderer,
        this.motion,
        this.motionTime,
        1 / MOTION_HZ,
        this.orbit.yaw,
        "rebase",
      );
      if (due === 0)
        figure.stepMotion(
          this.renderer,
          this.motion,
          this.motionTime,
          1 / MOTION_HZ,
          this.orbit.yaw,
        );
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
        const ticks = end - done;
        const stepDt = ticks / MOTION_HZ;
        done = end;
        this.motionTime += stepDt;
        this.orbit.stepTurn(ticks);
        // Submit each figure's dynamics in its own compute pass so independent figures overlap on GPU.
        for (const id of this.shown) {
          this.figures
            .get(id)
            ?.stepMotion(
              this.renderer,
              this.motion,
              this.motionTime,
              stepDt,
              this.orbit.yaw,
              s === steps - 1 ? "display" : "solve",
            );
        }
      }
    }
    // Keep Face framed on live heads without overriding a manual turn or pan.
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
    this.room.frame(this.camera);
    this.darkroom.focus.value = this.orbit.distance;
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
    this.pixel.value = viewSpan(camera) / height;
    if (this.atlas?.select(close && !this.orbit.clay)) {
      void this.atlas.load(this.renderer, this.life.signal).then((loaded) => {
        if (loaded && !this.life.signal.aborted) this.wake();
      });
    }
    this.renderer.updateFrame();
    // A short, repeatable coverage cycle. Illumination samples continue independently.
    const [u, v] = spread(this.samples % 16, 0);
    this.lightSample.value.set(...spread(this.samples, 1));
    camera.setViewOffset(width, height, u - 0.5, lift + v - 0.5, width, height);
    this.orbit.fingertip.track();
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj, camera.coordinateSystem);
    const figures = this.activeFigures;
    figures.length = 0;
    for (const id of this.shown) figures.push(this.figures.get(id)!);
    // Batch each figure's Surface + Hair together (cutting submits in half) while keeping
    // separate figures in distinct passes so multi-person compute overlaps on the GPU.
    for (const figure of figures) {
      this.computeBatch.length = 0;
      if (
        figure.publishDisplay(
          this.renderer,
          camera,
          this.frustum,
          this.pixel.value,
          this.samples === 0,
          this.computeBatch,
        )
      ) {
        this.samples = 0;
      }
      if (this.computeBatch.length > 0) void this.renderer.compute(this.computeBatch);
    }
    if (advanced || this.samples === 0) this.room.light.shadow.needsUpdate = true;
    const sieves = this.activeSieves;
    sieves.length = 0;
    for (const fig of figures) {
      const list = fig.sievesFor(this.frustum);
      for (let i = 0; i < list.length; i++) sieves.push(list[i]!);
    }
    this.darkroom.expose(this.scene, camera, this.samples++, advanced, figures, sieves);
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
    if (!this.manual) this.frame = requestAnimationFrame((next) => this.tick(next));
  }

  dispose(): void {
    this.orbit.cancelGesture();
    this.life.abort();
    cancelAnimationFrame(this.frame);
    this.shown = [];
    this.figures.clear();
    void this.compiled().then(() => {
      const { stock, renderer } = this;
      for (const guest of this.guests) if (stock !== null) guest.dispose(stock.weave);
      this.guests.clear();
      releaseHairBufferPool(renderer);
      stock?.dynamics.dispose();
      stock?.weave.dispose();
      this.darkroom.dispose();
      this.room.dispose();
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
