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
  type Strands,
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
import { Surface, type Weave } from "./surface.ts";
import { marks, type Seen, skinMeshes } from "./visible.ts";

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
  return {
    spec,
    shape,
    nippleAnchors,
    hair: yield* prepareHair(model, shape.skin, spec.hair, spec.seed),
    beard: yield* growBeard(model, shape.skin, spec.beard, spec.seed),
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
  /** Null until the body is calculated (`embody`). */
  private body: Shape | null = null;
  readonly spec: FigureSpec;
  private readonly look: Look;
  private readonly surface: Surface;
  private nipples!: NippleRig;
  private pelvis!: PelvisRig;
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
  /** What the parts finer than the body's own mesh are covered in. */
  private readonly hides: Readonly<Record<"nipple" | "foot" | "pelvis", THREE.Material>>;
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
    this.hides = {
      nipple: attachedSkinMaterial(look, scans, "nipple"),
      foot: attachedSkinMaterial(look, scans, "foot"),
      pelvis: attachedSkinMaterial(look, scans, "pelvis"),
    };
    if (counting === null) return;
    for (const { mesh } of this.features) marks(mesh.material as THREE.Material);
    for (const hide of Object.values(this.hides)) marks(hide);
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
    const speck = new THREE.BufferGeometry();
    for (const [name, size] of Object.entries(ATTACHED)) {
      speck.setAttribute(name, new THREE.BufferAttribute(new Float32Array(3 * size), size));
    }
    for (const hide of Object.values(this.hides)) {
      const mesh = new THREE.Mesh(speck, hide);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.understudies.push(mesh);
      this.group.add(mesh);
    }
    const caster = new THREE.Mesh(speck, new THREE.MeshBasicNodeMaterial());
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
    this.strands.push(hair);
    this.group.add(hair.shown);
    for (const one of hair.counted) this.counted.add(one);
    for (const one of [caster, hair.caster]) this.cast(one);
    this.understudies.push(caster, hair.caster, hair.shown, ...hair.counted);
    return [
      ...this.surface.passes(this.clothed),
      ...(hair.sieve === null ? [] : [hair.sieve.pass]),
    ];
  }

  /** Gives the figure its calculated body, with all that grows on it. */
  embody({ shape, nippleAnchors, hair, beard, pubic }: Build): void {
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
    for (const { wear } of this.features) wear(shape.skin);

    const addBare = (meshes: { shown: THREE.Mesh; caster: THREE.Mesh }) => {
      this.group.add(meshes.shown);
      casters.push(meshes.caster);
      this.bareOnly.push(meshes.shown, meshes.caster);
    };
    const addHair = (strands: HairMeshes) => {
      this.add(strands);
      casters.push(strands.caster);
      this.strands.push(strands);
    };

    // Bilateral high-poly 3D sculpted nipples (hidden in Clothed mode only when wearing a sports top).
    this.nipples = createNipples(nippleAnchors, shape, spec, state, this.hides.nipple);
    const hideNipples = clothed && this.isTopped;
    this.nipples.shown.visible = !hideNipples;
    this.nipples.caster.visible = !hideNipples;
    this.group.add(this.nipples.shown);
    casters.push(this.nipples.caster);
    this.toppedHide.push(this.nipples.shown, this.nipples.caster);

    // High-poly bare 5-toe feet (swaps cleanly to ribbed socks in Clothed mode).
    addBare(bareFeetMeshes(model, shape.skin, this.hides.foot));

    // High-poly variable male or female external pelvic anatomy (visible in Bare mode).
    const pelvisMat = this.hides.pelvis;
    this.pelvis = isMalePelvis
      ? createMalePelvis(model, shape.skin, spec, state, pelvisMat)
      : createFemalePelvis(model, shape.skin, spec, state, pelvisMat);
    addBare(this.pelvis);
    this.nippleBox = geometryBounds(this.nipples.shown.geometry);
    this.pelvisBox = geometryBounds(this.pelvis.shown.geometry);

    // Marschner strand-based pubic hair (visible in Bare mode).
    if (pubic !== null) {
      const strands = hairMeshes(pubic, plain(pubicTint), pixel, counting);
      addHair(strands);
      this.bareOnly.push(strands.shown, strands.caster, ...strands.counted);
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

  /** What sifts the strands that are to be seen now. */
  get sieves(): Sieve[] {
    return this.strands.flatMap(({ shown, sieve }) =>
      sieve !== null && shown.visible ? [sieve] : [],
    );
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
      const hideNipples = clothed && this.isTopped;
      for (const mesh of this.toppedHide) mesh.visible = !hideNipples;
    }
    if (stateChanged) {
      this.state = state;
      this.feel(state);
      this.nipples.update(state);
      this.pelvis.update(state);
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
    for (const strands of this.strands.splice(0)) strands.dispose();
  }
}
