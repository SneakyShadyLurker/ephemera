import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { Lashes } from "../body/brows.ts";
import { random } from "../body/face.ts";
import {
  type GroomedHair,
  growBeard,
  growPubic,
  isLooseHairPlan,
  prepareHair,
  type SkinSurfaceData,
  type Strands,
  skinSurfaceData,
} from "../body/groom.ts";
import type { BodyModel } from "../body/model.ts";
import type { Work } from "../body/work.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { createFemalePelvis, createMalePelvis, type PelvisRig } from "./anatomy.ts";
import { browMesh, eyeMesh, type Feature } from "./face.ts";
import { bareFeetMeshes } from "./feet.ts";
import {
  anchorOnSurfaceWork,
  createNipples,
  type NippleRig,
  nippleStateMetrics,
  type SurfaceAnchor,
} from "./nipples.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { type BoundsBox, rayBoxInterval } from "./orbit.ts";
import type { Sieve } from "./sieve.ts";
import { attachedSkinMaterial, type Look, type Scans, skinMaterial } from "./skin.ts";
import {
  CASTING,
  type Counting,
  type Dye,
  type HairMeshes,
  hairMeshes,
  hairMeshesFromPlan,
} from "./strands.ts";
import { personal, Surface, type Weave } from "./surface.ts";
import {
  type AttachedKind,
  type AttachedSeen,
  attachedMeshes,
  marks,
  type Seen,
  skinMeshes,
} from "./visible.ts";

const { storage, uniform, vertexIndex } = tsl;

/** What casts shadows stands on a layer of its own. */
export const CASTERS = 1;

const vector = (rgb: readonly [number, number, number]) => new THREE.Vector3(...rgb);

/** A person as calculated, before anything reaches the graphics chip. */
export interface Build {
  spec: FigureSpec;
  shape: Shape;
  nippleAnchors: readonly [SurfaceAnchor, SurfaceAnchor];
  hair: GroomedHair | null;
  beard: Strands | null;
  pubic: Strands | null;
}

/** Computes tight local-space bounding boxes across horizontal height slabs of a posed body skin. */
export function bodyBoundsBoxes(skin: Float32Array): BoundsBox[] {
  const bands: readonly (readonly [number, number])[] = [
    [-0.1, 0.3],
    [0.3, 0.65],
    [0.65, 1.0],
    [1.0, 1.35],
    [1.35, 1.55],
    [1.55, 2.5],
  ];
  const boxes = bands.map(() => ({
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  }));
  for (let i = 0; i < skin.length; i += 4) {
    const x = skin[i]!;
    const y = skin[i + 1]!;
    const z = skin[i + 2]!;
    for (let b = 0; b < bands.length; b++) {
      const [lo, hi] = bands[b]!;
      if (y >= lo && y < hi) {
        const box = boxes[b]!;
        if (x < box.minX) box.minX = x;
        if (x > box.maxX) box.maxX = x;
        if (y < box.minY) box.minY = y;
        if (y > box.maxY) box.maxY = y;
        if (z < box.minZ) box.minZ = z;
        if (z > box.maxZ) box.maxZ = z;
        break;
      }
    }
  }
  return boxes.filter((box) => Number.isFinite(box.minX));
}

/** Computes a tight local-space AABB from a geometry's position buffer. */
export function geometryBounds(geometry: THREE.BufferGeometry): BoundsBox {
  const arr = geometry.getAttribute("position").array;
  const box: BoundsBox = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i]!;
    const y = arr[i + 1]!;
    const z = arr[i + 2]!;
    if (x < box.minX) box.minX = x;
    if (x > box.maxX) box.maxX = x;
    if (y < box.minY) box.minY = y;
    if (y > box.maxY) box.maxY = y;
    if (z < box.minZ) box.minZ = z;
    if (z > box.maxZ) box.maxZ = z;
  }
  return box;
}

export function* buildFigure(engine: Engine, spec: FigureSpec): Work<Build> {
  const shape = yield* engine.build(spec);
  const { model } = engine;
  const [lx, ly] = shape.nippleLeft;
  const [rx, ry] = shape.nippleRight;
  const nippleAnchors: readonly [SurfaceAnchor, SurfaceAnchor] = [
    yield* anchorOnSurfaceWork(model, shape.skin, lx, ly, 0.08, shape.traits),
    yield* anchorOnSurfaceWork(model, shape.skin, rx, ry, 0.08, shape.traits),
  ];
  const { vulva } = spec.intimate;
  let surface: SkinSurfaceData | undefined;
  const getSurface = () => (surface ??= skinSurfaceData(model, shape.skin));
  return {
    spec,
    shape,
    nippleAnchors,
    hair: yield* prepareHair(model, shape.skin, spec.hair, spec.seed, getSurface),
    beard: yield* growBeard(model, shape.skin, spec.beard, spec.seed, getSurface),
    pubic: yield* growPubic(
      model,
      shape.skin,
      spec.pubic,
      spec.intimate.anatomy,
      {
        majoraFullness: vulva.majoraFullness,
        majoraSpread: vulva.majoraSpread,
        monsFullness: vulva.monsFullness,
        cleftLength: vulva.cleftLength,
      },
      spec.seed,
      getSurface,
    ),
  };
}

/** What every figure in a studio is made with. */
export interface Shared {
  renderer: THREE.WebGPURenderer;
  model: BodyModel;
  weave: Weave;
  scans: Scans;
  lashes: Lashes;
  pixel: Uniform<number>;
  /** The picture of numbers skin and hair are shaded from; null to shade them as they are drawn. */
  counting: Counting | null;
  clothed: boolean;
  state: FigureState;
}

/** What each corner of the parts with a finer mesh than the body's carries, and how many numbers. */
const ATTACHED = { position: 3, normal: 3, uv: 2, rest: 4, anat: 4, anat2: 4, tangent: 4 };
const ATTACHED_KINDS: readonly AttachedKind[] = ["nipple", "foot", "pelvis"];
/** Unrendered placeholder material passed into geometry-owning anatomy builders; `attachedMeshes` wraps their geometry. */
const PLACEHOLDER_MATERIAL = new THREE.MeshBasicMaterial();

/** One colour all along, but as two values: with one for both, three would write another shader. */
const plain = (colour: THREE.Vector3): Dye => ({ root: uniform(colour), tip: uniform(colour) });

/** Someone standing in the studio. */
export class Figure {
  readonly group = new THREE.Group();
  /** Skin and hair drawn for their numbers, in a scene of their own; empty when they are shaded as drawn. */
  readonly counted = new THREE.Group();
  /** What is shaded by its number, and what gives it that. */
  private readonly pairs: Seen[] = [];
  private readonly strands: HairMeshes[] = [];
  private readonly bareHair: HairMeshes[] = [];
  private readonly attached: AttachedSeen[] = [];
  private readonly liveAttached: AttachedSeen[] = [];
  private readonly understudyStrands: HairMeshes[] = [];
  private readonly scratchBox = new THREE.Box3();
  /** Null until the body is calculated (`embody`). */
  private body: Shape | null = null;
  readonly spec: FigureSpec;
  private readonly look: Look;
  private readonly surface: Surface;
  private nipples!: NippleRig;
  private pelvis!: PelvisRig;
  private nippleSeen!: AttachedSeen;
  private pelvisSeen!: AttachedSeen;
  private readonly bareOnly: THREE.Mesh[] = [];
  private readonly toppedHide: THREE.Mesh[] = [];
  private bodyBoxes: readonly BoundsBox[] = [];
  private pelvisBox!: BoundsBox;
  private nippleBox!: BoundsBox;
  private readonly isTopped: boolean;
  private clothed: boolean;
  private state: FigureState;

  private readonly shared: Shared;
  private readonly features: readonly Feature[];
  /** One of everything that is to grow on the body, too small to see (`rehearse`). */
  private readonly understudies: THREE.Object3D[] = [];

  /** Someone as described: skin that can be drawn for practice, and no body in it yet. */
  constructor(spec: FigureSpec, shared: Shared) {
    const { renderer, model, weave, scans, lashes, counting, clothed, state } = shared;
    this.shared = shared;
    this.spec = spec;
    this.clothed = clothed;
    this.state = state;
    this.isTopped = spec.male <= 0.75;
    const isMalePelvis = spec.intimate.anatomy === "male";
    const root = uniform(vector(spec.hair.root));
    const next = random(spec.seed);
    const seed = uniform(new THREE.Vector3(next() * 23, next() * 23, next() * 23));
    const nippleAngle = next() * Math.PI * 2;
    const {
      breasts: breastSpec,
      nipples: nipSpec,
      penis: penSpec,
      vulva: vulvSpec,
    } = spec.intimate;
    const breastFold = Math.min(
      1.6,
      Math.max(0.6, 0.72 + 0.58 * breastSpec.ptosis + 0.32 * (breastSpec.lowerFullness - 0.8)),
    );
    const look: Look = {
      female: uniform(1 - spec.male),
      femalePelvis: uniform(isMalePelvis ? 0 : 1),
      age: uniform(Math.min(1, Math.max(0, (spec.age - 20) / 60))),
      topped: uniform(this.isTopped ? 1 : 0),
      clothed: uniform(clothed ? 1 : 0),
      // Those that depend on the body are set by `embody`.
      nipples: uniform(new THREE.Vector4()),
      areolaRadius: uniform(0),
      bust: uniform(0),
      breastFold: uniform(breastFold),
      areolaDome: uniform(0),
      nippleInvert: uniform(0),
      areolaContract: uniform(0),
      cold: uniform(0),
      arousal: uniform(0),
      vulvaOuter: uniform(
        new THREE.Vector4(
          vulvSpec.majoraFullness,
          vulvSpec.majoraSpread,
          vulvSpec.monsFullness,
          vulvSpec.cleftLength,
        ),
      ),
      tone: uniform(spec.skin.tone),
      undertone: uniform(spec.skin.undertone),
      freckles: uniform(spec.skin.freckles),
      tint: uniform(vector(spec.skin.tint ?? [1, 1, 1])),
      tinted: uniform(spec.skin.tint === null ? 0 : 1),
      hair: root,
      scalp: uniform(0),
      stubble: uniform(spec.beard === "stubble" ? 1 : spec.beard === "none" ? 0.05 : 0.45),
      pubicDensity: uniform(spec.pubic === "none" ? 0 : spec.pubic === "trimmed" ? 0.55 : 1),
      nipplePigment: uniform(nipSpec.pigmentShift),
      nippleRose: uniform(nipSpec.roseShift),
      montgomery: uniform(nipSpec.montgomery),
      pelvisPigment: uniform(isMalePelvis ? penSpec.pigmentShift : vulvSpec.pigmentShift),
      nippleAngle: uniform(nippleAngle),
      seed,
    };
    this.look = look;
    const surface = new Surface(renderer, weave, model, look);
    this.surface = surface;
    this.add(
      skinMeshes(weave, surface, counting?.numbers ?? null, (site) =>
        skinMaterial(look, scans, site),
      ),
    );
    const dark = new THREE.MeshBasicNodeMaterial();
    (dark as unknown as Record<string, N>).positionNode = storage(surface.coarse, "vec4")
      .toReadOnly()
      .element(vertexIndex).xyz;
    this.cast(new THREE.Mesh(weave.caster, dark));
    this.features = [
      eyeMesh(
        model,
        { inner: uniform(vector(spec.eyes.inner)), outer: uniform(vector(spec.eyes.outer)) },
        scans.iris,
      ),
      browMesh(lashes, root),
    ];
    this.group.add(...this.features.map(({ mesh }) => mesh));
    if (counting === null) return;
    for (const { mesh } of this.features) marks(mesh.material as THREE.Material);
  }

  private wrapAttached(geometry: THREE.BufferGeometry, kind: AttachedKind): AttachedSeen {
    const { scans, counting } = this.shared;
    const seen = attachedMeshes(
      geometry,
      kind,
      (r) => personal(r, this.look),
      counting?.numbers ?? null,
      (site) => attachedSkinMaterial(this.look, scans, kind, site),
    );
    this.attached.push(seen);
    return seen;
  }

  private add(seen: Seen): void {
    this.group.add(seen.shown);
    if (seen.counted.length === 0) return;
    this.pairs.push(seen);
    this.counted.add(...seen.counted);
  }

  private cast(caster: THREE.Mesh): void {
    caster.castShadow = true;
    caster.frustumCulled = false;
    caster.layers.set(CASTERS);
    this.group.add(caster);
  }

  /** What was calculated of the body; asking before that is a mistake. */
  get shape(): Shape {
    if (this.body === null) throw new Error("This figure has no body yet");
    return this.body;
  }

  /**
   * Puts up an understudy for everything that grows on the body once there is
   * one, so that all its shaders can be compiled before. Returns what is
   * computed for the figure; `embody` sends the understudies off.
   */
  rehearse(): THREE.ComputeNode[] {
    const { pixel, counting } = this.shared;
    const makeSpeck = () => {
      const speck = new THREE.BufferGeometry();
      for (const [name, size] of Object.entries(ATTACHED)) {
        speck.setAttribute(name, new THREE.BufferAttribute(new Float32Array(3 * size), size));
      }
      speck.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1));
      return speck;
    };
    for (const kind of ATTACHED_KINDS) {
      const seen = this.wrapAttached(makeSpeck(), kind);
      this.group.add(seen.shown);
      for (const one of seen.counted) this.counted.add(one);
      this.understudies.push(seen.shown, ...seen.counted);
    }
    const caster = new THREE.Mesh(makeSpeck(), new THREE.MeshBasicNodeMaterial());
    const hair = hairMeshes(
      {
        count: CASTING,
        points: 2,
        at: new Float32Array(8 * CASTING),
        own: new Float32Array(4 * CASTING),
      },
      plain(this.look.hair.value),
      pixel,
      counting,
    );
    this.understudyStrands.push(hair);
    this.group.add(hair.shown);
    for (const one of hair.counted) this.counted.add(one);
    for (const one of [caster, hair.caster]) this.cast(one);
    this.understudies.push(caster, hair.caster, hair.shown, ...hair.counted);
    return [
      ...this.surface.passes(this.clothed),
      ...(hair.sieve === null ? [] : [hair.sieve.pass]),
    ];
  }

  /**
   * Gives the figure its calculated body, with all that grows on it.
   * Returns live attachment compute passes to precompile asynchronously before `syncAttached`.
   */
  embody({ shape, nippleAnchors, hair, beard, pubic }: Build): THREE.ComputeNode[] {
    const { spec, look, clothed, state } = this;
    const { renderer, model, pixel, counting } = this.shared;
    const isMalePelvis = spec.intimate.anatomy === "male";
    const root = look.hair;
    // Body/pubic hair is naturally darker and greys much later than scalp hair.
    const pubicTint = vector(spec.hair.root).multiplyScalar(0.52).clampScalar(0.004, 0.14);
    for (const one of this.understudies) one.visible = false;
    this.body = shape;
    this.bodyBoxes = bodyBoundsBoxes(shape.skin);
    const [left, right] = [shape.nippleLeft, shape.nippleRight];
    look.nipples.value.set(left[0], left[1], -right[0], right[1]);
    look.areolaRadius.value = shape.areolaRadius * spec.intimate.nipples.areolaScale;
    look.bust.value = shape.bust;
    look.scalp.value = hair === null ? 0 : 1;
    this.feel(state);
    this.surface.wear(renderer, shape);
    this.surface.update(renderer, clothed);
    const casters: THREE.Mesh[] = [];
    const livePasses: THREE.ComputeNode[] = [];
    for (const { wear } of this.features) wear(shape.skin);

    const addAttached = (
      geometry: THREE.BufferGeometry,
      caster: THREE.Mesh,
      kind: AttachedKind,
      groupList: THREE.Mesh[],
    ): AttachedSeen => {
      const seen = this.wrapAttached(geometry, kind);
      seen.pack();
      this.liveAttached.push(seen);
      if (seen.pass !== null) livePasses.push(seen.pass);
      this.add(seen);
      casters.push(caster);
      groupList.push(seen.shown, ...seen.counted, caster);
      return seen;
    };
    const addHair = (strands: HairMeshes) => {
      this.add(strands);
      casters.push(strands.caster);
      this.strands.push(strands);
    };

    // Bilateral high-poly 3D sculpted nipples (hidden in Clothed mode only when wearing a sports top).
    this.nipples = createNipples(nippleAnchors, shape, spec, state, PLACEHOLDER_MATERIAL);
    this.nippleSeen = addAttached(
      this.nipples.shown.geometry,
      this.nipples.caster,
      "nipple",
      this.toppedHide,
    );
    const hideNipples = clothed && this.isTopped;
    for (const mesh of this.toppedHide) mesh.visible = !hideNipples;

    // High-poly bare 5-toe feet (swaps cleanly to ribbed socks in Clothed mode).
    const feet = bareFeetMeshes(model, shape.skin, PLACEHOLDER_MATERIAL);
    addAttached(feet.shown.geometry, feet.caster, "foot", this.bareOnly);

    // High-poly variable male or female external pelvic anatomy (visible in Bare mode).
    this.pelvis = isMalePelvis
      ? createMalePelvis(model, shape.skin, spec, state, PLACEHOLDER_MATERIAL)
      : createFemalePelvis(model, shape.skin, spec, state, PLACEHOLDER_MATERIAL);
    this.pelvisSeen = addAttached(
      this.pelvis.shown.geometry,
      this.pelvis.caster,
      "pelvis",
      this.bareOnly,
    );
    this.nippleBox = geometryBounds(this.nipples.shown.geometry);
    this.pelvisBox = geometryBounds(this.pelvis.shown.geometry);

    // Marschner strand-based pubic hair (visible in Bare mode).
    if (pubic !== null) {
      const strands = hairMeshes(pubic, plain(pubicTint), pixel, counting);
      addHair(strands);
      this.bareHair.push(strands);
      strands.setEnabled(!clothed);
    }
    for (const mesh of this.bareOnly) mesh.visible = !clothed;

    const dye: Dye = { root, tip: uniform(vector(spec.hair.tip)) };
    if (hair !== null) {
      if (isLooseHairPlan(hair)) {
        addHair(hairMeshesFromPlan(renderer, hair, dye, pixel, counting));
      } else addHair(hairMeshes(hair, dye, pixel, counting));
    }
    if (beard !== null) addHair(hairMeshes(beard, plain(root.value), pixel, counting));
    for (const caster of casters) this.cast(caster);
    return livePasses;
  }

  /** Dispatches initial GPU mottle compute passes for live attached anatomy after async compilation. */
  syncAttached(renderer: THREE.WebGPURenderer): void {
    for (const seen of this.liveAttached) seen.dispatch(renderer);
  }

  /** Puts the figure in the row; its skin and hairs mark their pixels with numbers from `mark` on, and the next free one is returned. */
  stand(x: number, mark: number): number {
    for (const group of [this.group, this.counted]) {
      group.position.x = x;
      group.updateMatrixWorld(true);
    }
    this.pairs.forEach(({ shown, counted }, i) => {
      for (const mesh of [shown, ...counted]) {
        (mesh.material as THREE.Material).stencilRef = mark + i;
      }
    });
    return mark + this.pairs.length;
  }

  /** What sifts the strands that fall inside `frustum` right now, skipping off-screen hair volumes. */
  sievesFor(frustum: THREE.Frustum): Sieve[] {
    const ox = this.group.position.x;
    const out: Sieve[] = [];
    for (let i = 0; i < this.strands.length; i++) {
      const hair = this.strands[i]!;
      if (!hair.enabled) continue;
      if (hair.bounds.isEmpty()) {
        hair.setCulled(false);
        if (hair.sieve !== null) out.push(hair.sieve);
        continue;
      }
      const box = this.scratchBox;
      box.min.set(hair.bounds.min.x + ox, hair.bounds.min.y, hair.bounds.min.z);
      box.max.set(hair.bounds.max.x + ox, hair.bounds.max.y, hair.bounds.max.z);
      const visible = frustum.intersectsBox(box);
      hair.setCulled(!visible);
      if (visible && hair.sieve !== null) out.push(hair.sieve);
    }
    return out;
  }

  set visible(visible: boolean) {
    this.group.visible = visible;
    this.counted.visible = visible;
  }

  /** Switches immediately between bare anatomy and plain training clothes. */
  setClothed(renderer: THREE.WebGPURenderer, clothed: boolean): void {
    this.sync(renderer, clothed, this.state);
  }

  /** Updates physiological state (relaxed, cold, semi, aroused) across nipples, pelvis and skin. */
  setState(renderer: THREE.WebGPURenderer, state: FigureState): void {
    this.sync(renderer, this.clothed, state);
  }

  /** Synchronizes clothing and physiological state in a single GPU surface update when either changed. */
  sync(renderer: THREE.WebGPURenderer, clothed: boolean, state: FigureState): void {
    const clothedChanged = this.clothed !== clothed;
    const stateChanged = this.state !== state;
    if (!clothedChanged && !stateChanged) return;
    if (clothedChanged) {
      this.clothed = clothed;
      this.look.clothed.value = clothed ? 1 : 0;
      for (const mesh of this.bareOnly) mesh.visible = !clothed;
      for (const hair of this.bareHair) hair.setEnabled(!clothed);
      const hideNipples = clothed && this.isTopped;
      for (const mesh of this.toppedHide) mesh.visible = !hideNipples;
    }
    if (stateChanged) {
      this.state = state;
      this.feel(state);
      this.nipples.update(state);
      this.pelvis.update(state);
      this.nippleSeen.sync(renderer);
      this.pelvisSeen.sync(renderer);
      this.nippleBox = geometryBounds(this.nipples.shown.geometry);
      this.pelvisBox = geometryBounds(this.pelvis.shown.geometry);
    }
    this.surface.update(renderer, this.clothed);
  }

  /** Sets what the skin shows of a physiological state. */
  private feel(state: FigureState): void {
    const metrics = nippleStateMetrics(this.spec, this.shape.bust, state);
    this.look.areolaDome.value = metrics.areolaDomeLift;
    this.look.nippleInvert.value = metrics.invertDip;
    this.look.areolaContract.value = metrics.areolaContract;
    this.look.cold.value = metrics.cold;
    this.look.arousal.value = metrics.arousal;
  }

  /** Appends all ray intervals `[tMin, tMax]` along `(ox,oy,oz)+t*(dx,dy,dz)` intersecting this figure expanded by `margin`. */
  clearanceIntervals(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    margin: number,
    out: (readonly [number, number])[],
  ): void {
    const lx = ox - this.group.position.x;
    const push = (box: BoundsBox) => {
      const iv = rayBoxInterval(lx, oy, oz, dx, dy, dz, box, margin);
      if (iv !== null) out.push(iv);
    };
    for (const box of this.bodyBoxes) push(box);
    if (!this.clothed) push(this.pelvisBox);
    if (!(this.clothed && this.isTopped)) push(this.nippleBox);
  }

  /** Metres from a place in the studio to the figure's body; hair may hang a little nearer. */
  away({ x, y, z }: THREE.Vector3): number {
    const beyond = (v: number, low: number, high: number) => Math.max(low - v, 0, v - high);
    const own = x - this.group.position.x;
    return Math.min(
      ...this.bodyBoxes.map((box) =>
        Math.hypot(
          beyond(own, box.minX, box.maxX),
          beyond(y, box.minY, box.maxY),
          beyond(z, box.minZ, box.maxZ),
        ),
      ),
    );
  }

  /** Half the room the figure takes from side to side, in metres. */
  get half(): number {
    let most = 0;
    for (let i = 0; i < this.shape.skin.length; i += 4)
      most = Math.max(most, Math.abs(this.shape.skin[i]!));
    return most;
  }

  dispose(shared: Weave): void {
    for (const group of [this.group, this.counted]) {
      group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        if (object.geometry !== shared.fine && object.geometry !== shared.caster)
          object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      });
      group.removeFromParent();
    }
    this.surface.dispose();
    for (const one of this.attached.splice(0)) one.dispose();
    this.liveAttached.length = 0;
    for (const strands of this.strands.splice(0)) strands.dispose();
    for (const strands of this.understudyStrands.splice(0)) strands.dispose();
  }
}
