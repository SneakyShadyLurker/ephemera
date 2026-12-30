import { type FigureSpec, type FigureState, faceValues } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { growBeard } from "../body/beard.ts";
import { fitBlink, type Lashes } from "../body/brows.ts";
import { Collider, type Grid } from "../body/collider.ts";
import type { EnsemblePart } from "../body/ensemble.ts";
import { random } from "../body/face.ts";
import { type GroomedHair, prepareHair } from "../body/groom.ts";
import { type BodyModel, clamp, FACIAL_STRIDE, inRegion } from "../body/model.ts";
import {
  BEND_SECONDS,
  faceAt,
  forwardLoad,
  type IdleStyle,
  idleStyle,
  type PlaybackMotion,
  sampleMotion,
  windAt,
} from "../body/motion.ts";
import { type SkinSurfaceData, type Strands, skinSurfaceData } from "../body/plant.ts";
import type { PortraitLandmarks } from "../body/portrait.ts";
import { type EvaluatedPose, Poser } from "../body/pose.ts";
import { growPubic } from "../body/pubic.ts";
import { foldLevel } from "../body/sections.ts";
import type { Work } from "../body/work.ts";
import { invertRigidMat4 } from "../sim/dynamic.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { nipplePhysicsParams } from "../sim/nipple.ts";
import { createFemalePelvis, createMalePelvis, type PelvisRig } from "./anatomy.ts";
import { CLAY, clayMaterial, finishClay } from "./clay.ts";

import { earSite, facePaint } from "./complexion.ts";

import { type DynamicTopology, GpuDynamics, identityNippleXform } from "./dynamics.ts";
import { browMesh, eyeMesh, type Feature, mouthMesh, tearMesh, trackFeature } from "./face.ts";
import { bareFootMesh } from "./feet.ts";
import type { HairDynamics } from "./hair.ts";
import {
  anchorOnSurfaceWork,
  areolaMetric,
  chestMuscleOffset,
  createNipples,
  type NippleRig,
  nippleStateMetrics,
  type SurfaceAnchor,
} from "./nipples.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { type BoundsBox, rayBoxInterval } from "./orbit.ts";
import type { RayScene } from "./rays.ts";
import type { Sieve } from "./sieve.ts";
import { attachedSkinMaterial, type Look, type Scans, skinMaterial } from "./skin.ts";
import {
  CASTING,
  type Counting,
  type Dye,
  type HairMeshes,
  hairMeshes,
  scalpMeshes,
} from "./strands.ts";
import { CASTERS } from "./sunlight.ts";
import { bandOfRest, personal, SKIN_BAND_COUNT, Surface, type Weave } from "./surface.ts";
import {
  type AttachedKind,
  type AttachedLiveTransform,
  type AttachedSeen,
  attachedMeshes,
  insideOpening,
  marks,
  type Seen,
  type SkinSeen,
  skinMeshes,
} from "./visible.ts";
import { createClayVulva, vulvaBed } from "./vulva.ts";

const { storage, uniform, vertexIndex } = tsl;

const vector = (rgb: readonly [number, number, number]) => new THREE.Vector3(...rgb);

/** Paired scene & visibility-buffer transform group driven in lockstep by a skeletal joint delta. */
interface RigMount {
  readonly shown: THREE.Group;
  readonly counted: THREE.Group;
}

function createMount(rootShown: THREE.Group, rootCounted: THREE.Group): RigMount {
  const shown = new THREE.Group();
  const counted = new THREE.Group();
  shown.matrixAutoUpdate = false;
  counted.matrixAutoUpdate = false;
  rootShown.add(shown);
  rootCounted.add(counted);
  return { shown, counted };
}

function setMountMatrix(mount: RigMount, mat: THREE.Matrix4): void {
  mount.shown.matrix.copy(mat);
  mount.counted.matrix.copy(mat);
  mount.shown.matrixWorldNeedsUpdate = true;
  mount.counted.matrixWorldNeedsUpdate = true;
}

/** A person as calculated, before anything reaches the graphics chip. */
export interface Build {
  spec: FigureSpec;
  shape: Shape;
  nippleAnchors: readonly [SurfaceAnchor, SurfaceAnchor];
  hair: GroomedHair | null;
  beard: Strands | null;
  /** The skin hair was fitted to, where there is any on the head. */
  skull: Grid | undefined;
  pubic: Strands | null;
}

/** Computes tight local-space bounding boxes across horizontal height slabs of a posed body skin. */
export function bodyBoundsBoxes(skin: Float32Array): BoundsBox[] {
  const bands: readonly (readonly [number, number])[] = [
    [-Infinity, 0.3],
    [0.3, 0.65],
    [0.65, 1.0],
    [1.0, 1.35],
    [1.35, 1.55],
    [1.55, Infinity],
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

export function buildFigure(
  engine: Engine,
  spec: FigureSpec,
  portrait?: PortraitLandmarks,
): Work<Build> {
  return groomFigure(engine.model, spec, engine.build(spec, portrait));
}

function* groomFigure(model: BodyModel, spec: FigureSpec, body: Work<Shape>): Work<Build> {
  const shape = yield* body;
  const [lx, ly] = shape.nippleLeft;
  const [rx, ry] = shape.nippleRight;
  const nippleAnchors: readonly [SurfaceAnchor, SurfaceAnchor] = [
    yield* anchorOnSurfaceWork(model, shape.skin, lx, ly, 0.08, shape.traits),
    yield* anchorOnSurfaceWork(model, shape.skin, rx, ry, 0.08, shape.traits),
  ];
  const { vulva } = spec.intimate;
  let surface: SkinSurfaceData | undefined;
  const getSurface = () => (surface ??= skinSurfaceData(model, shape.skin));
  const hair = yield* prepareHair(
    model,
    shape.skin,
    spec.hair,
    spec.seed,
    getSurface,
    faceValues(spec).hairline,
  );
  const beard = yield* growBeard(model, shape.skin, spec.beard, spec.seed, getSurface);
  return {
    spec,
    shape,
    nippleAnchors,
    hair,
    beard,
    skull:
      hair?.skull ??
      (beard ? yield* Collider.create(model, shape.skin, shape.height * 0.0082) : undefined),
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
  dynamics: DynamicTopology;
  scans: Scans;
  atlas: Look["atlas"];
  lashes: Lashes;
  pixel: Uniform<number>;
  /** The picture of numbers skin and hair are shaded from; null to shade them as they are drawn. */
  counting: Counting | null;
  clay: boolean;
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

/** Damped 3D harmonic oscillator for pendulous pelvic inertia. */
export interface Spring3 {
  p: THREE.Vector3;
  v: THREE.Vector3;
  prevAnchor: THREE.Vector3;
  prevVel: THREE.Vector3;
  primed: boolean;
}
export const createSpring = (): Spring3 => ({
  p: new THREE.Vector3(),
  v: new THREE.Vector3(),
  prevAnchor: new THREE.Vector3(),
  prevVel: new THREE.Vector3(),
  primed: false,
});

/** Steps a damped 3D spring driven by anchor acceleration without mutating `anchor` (alias-safe). */
export function stepSpring3(
  spring: Spring3,
  anchor: THREE.Vector3,
  dt: number,
  omega: number,
  zeta: number,
  gain: number,
  maxDisp: number,
): THREE.Vector3 {
  const ax = anchor.x;
  const ay = anchor.y;
  const az = anchor.z;
  if (!spring.primed || dt <= 1e-5) {
    spring.prevAnchor.set(ax, ay, az);
    spring.prevVel.set(0, 0, 0);
    spring.p.set(0, 0, 0);
    spring.v.set(0, 0, 0);
    spring.primed = true;
    return spring.p;
  }
  const vx = (ax - spring.prevAnchor.x) / dt;
  const vy = (ay - spring.prevAnchor.y) / dt;
  const vz = (az - spring.prevAnchor.z) / dt;
  let accX = (vx - spring.prevVel.x) / dt;
  let accY = (vy - spring.prevVel.y) / dt;
  let accZ = (vz - spring.prevVel.z) / dt;
  // Clamp acceleration spikes across pose switches.
  const accLen = Math.hypot(accX, accY, accZ);
  if (accLen > 22) {
    const sc = 22 / accLen;
    accX *= sc;
    accY *= sc;
    accZ *= sc;
  }
  spring.prevAnchor.set(ax, ay, az);
  spring.prevVel.set(vx, vy, vz);

  // Semi-implicit Euler harmonic oscillator: a_p = -gain * acc - omega^2 * p - 2*zeta*omega * v
  const k = omega * omega;
  const c = 2 * zeta * omega;
  const damp = Math.exp(-c * dt);
  spring.v.x = (spring.v.x + (-gain * accX - k * spring.p.x) * dt) * damp;
  spring.v.y = (spring.v.y + (-gain * accY - k * spring.p.y) * dt) * damp;
  spring.v.z = (spring.v.z + (-gain * accZ - k * spring.p.z) * dt) * damp;
  spring.p.x += spring.v.x * dt;
  spring.p.y += spring.v.y * dt;
  spring.p.z += spring.v.z * dt;
  const len = spring.p.length();
  if (len > maxDisp) {
    spring.p.multiplyScalar(maxDisp / len);
    spring.v.multiplyScalar(0.5);
  }
  return spring.p;
}

const HEAD_TARGET_RISE = 0.045;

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
  private readonly scratchMatA = new THREE.Matrix4();
  private readonly scratchMatB = new THREE.Matrix4();
  private readonly scratchMatC = new THREE.Matrix4();
  private readonly scratchMatHips = new THREE.Matrix4();
  private readonly scratchVecA = new THREE.Vector3();
  private readonly scratchVecC = new THREE.Vector3();
  /** Null until the body is calculated (`embody`). */
  private body: Shape | null = null;
  private reach = 0;
  private armReach = 0;
  readonly faceFrame = { halfHeight: 0.18, halfWidth: 0.15 };
  private readonly chest = new THREE.Box3();
  private load?: ReturnType<typeof forwardLoad>;
  readonly spec: FigureSpec;
  readonly clay: boolean;
  private readonly look: Look;
  private readonly surface: Surface;
  private readonly drive = {
    expression: uniform(new THREE.Vector3()),
    accents: uniform(new THREE.Vector4()),
    sides: uniform(new THREE.Vector2()),
  };
  private readonly irisScale = uniform(new THREE.Vector2(1, 1));
  private readonly pupil: number;
  private readonly skinSeen: SkinSeen;
  private bandJointBoxes: readonly (readonly {
    readonly joint: number;
    readonly box: THREE.Box3;
  }[])[] = [];
  private bandDeltaMats: THREE.Matrix4[] = [];
  private bandDeltaReady: Uint8Array = new Uint8Array(0);
  private readonly scratchBandBox = new THREE.Box3();
  private lastPose: EvaluatedPose | null = null;
  private pendingDisplay: {
    pose: EvaluatedPose;
    clampedDt: number;
    discontinuous: boolean;
    motion: Exclude<PlaybackMotion, "relaxedIdle">;
    time: number;
  } | null = null;
  private usingMedium = false;
  private lastSurfBandMask = 0;
  private lastSurfMedium = false;
  private readonly blinkUniform: Uniform<number> = uniform(0.13);
  private hairDynamics: HairDynamics | null = null;
  private readonly leftToeDelta: Uniform<THREE.Matrix4> = uniform(new THREE.Matrix4());
  private readonly rightToeDelta: Uniform<THREE.Matrix4> = uniform(new THREE.Matrix4());
  private readonly leftToePivotZ: Uniform<number> = uniform(0.088);
  private readonly rightToePivotZ: Uniform<number> = uniform(0.088);
  private readonly leftNippleOffset: Uniform<number> = uniform(0);
  private readonly rightNippleOffset: Uniform<number> = uniform(8);
  private readonly nippleXformStub = identityNippleXform();
  private readonly headMount: RigMount;
  private readonly leftEyeMount: RigMount;
  private readonly rightEyeMount: RigMount;
  private readonly leftEyeToHead = uniform(new THREE.Matrix4());
  private readonly rightEyeToHead = uniform(new THREE.Matrix4());
  private readonly hipsMount: RigMount;
  private readonly pelvisMount: RigMount;
  private readonly leftFootMount: RigMount;
  private readonly rightFootMount: RigMount;

  private leftNipple!: NippleRig;
  private rightNipple!: NippleRig;
  private pelvis!: PelvisRig;
  private leftNippleSeen!: AttachedSeen;
  private rightNippleSeen!: AttachedSeen;
  private pelvisSeen!: AttachedSeen;
  private readonly bareOnly: THREE.Mesh[] = [];
  private readonly toppedHide: THREE.Mesh[] = [];
  private bodyBoxes: readonly BoundsBox[] = [];
  private liveBoxes: readonly BoundsBox[] = [];
  private pelvisBox!: BoundsBox;
  private livePelvisBox!: BoundsBox;
  private nippleBox!: BoundsBox;
  private liveNippleBox!: BoundsBox;
  private readonly isTopped: boolean;
  private clothed: boolean;
  private state: FigureState;

  // Live motion & GPU soft-tissue state
  private readonly poser: Poser;
  private gpuDynamics: GpuDynamics | null = null;
  private readonly standMats = new Map<number, THREE.Matrix4>();
  private readonly standInvMats = new Map<number, THREE.Matrix4>();
  private readonly seedPhase: number;
  private idle: IdleStyle = "relaxed";
  private part: EnsemblePart | undefined;
  private readonly jointIdx: Readonly<Record<string, number>>;
  private readonly pelvisSpring = createSpring();
  private pelvisPivot = new THREE.Vector3(0, 0.8, 0.08);
  /** The pose already evaluated for skinning, for indirect rays outside the camera. */
  private liveJoints?: Float32Array;
  private liveHead = new THREE.Vector3(0, 1.6, 0);
  private activeMotion?: PlaybackMotion;
  private get motionActive(): boolean {
    return this.activeMotion !== undefined;
  }
  private lastMotionTime = -1;

  private readonly shared: Shared;
  private readonly features: readonly Feature[];
  /** One of everything that is to grow on the body, too small to see (`rehearse`). */
  private readonly understudies: THREE.Object3D[] = [];

  /** Someone as described: skin that can be drawn for practice, and no body in it yet. */
  constructor(spec: FigureSpec, shared: Shared) {
    const { renderer, model, weave, scans, lashes, counting, clothed, state } = shared;
    this.shared = shared;
    this.spec = spec;
    this.clay = shared.clay;
    const traits = faceValues(spec);
    this.pupil = clamp(1 + 0.14 * traits.pupil - 0.0025 * (spec.age - 32), 0.58, 1.56);
    this.irisScale.value.set(clamp(1 + 0.047 * traits.irisSize, 0.86, 1.14), this.pupil);
    this.clothed = clothed;
    this.state = state;
    this.isTopped = spec.male <= 0.75;
    this.poser = new Poser(model);
    const isMalePelvis = spec.intimate.anatomy === "male";
    const root = uniform(vector(this.clay ? CLAY : spec.hair.root));
    const next = random(spec.seed);
    // Draw the motion phase after the skin seed to preserve existing appearances.
    const seed = uniform(new THREE.Vector3(next() * 23, next() * 23, next() * 23));
    const nippleAngle = next() * Math.PI * 2;
    this.seedPhase = next() * Math.PI * 2;
    const j = (name: string) => model.jointNames.indexOf(name);
    this.jointIdx = {
      hips: j("hips"),
      spine3: j("spine_3"),
      head: j("head"),
      leftLeg: j("left_leg"),
      rightLeg: j("right_leg"),
      leftEye: j("left_eye"),
      rightEye: j("right_eye"),
      leftFoot: j("left_foot"),
      rightFoot: j("right_foot"),
      leftToe: j("left_toe_base"),
      rightToe: j("right_toe_base"),
    };

    // Skeletal rig mounts for zero-rebuild dynamic posing of eyes, brows, hair, feet, and pelvis.
    // Bilateral nipples ride directly on the GPU-simulated XPBD breast skin via `gpuDynamics.nippleXform`.
    this.headMount = createMount(this.group, this.counted);
    this.leftEyeMount = createMount(this.group, this.counted);
    this.rightEyeMount = createMount(this.group, this.counted);
    this.hipsMount = createMount(this.group, this.counted);
    this.pelvisMount = createMount(this.group, this.counted);
    this.leftFootMount = createMount(this.group, this.counted);
    this.rightFootMount = createMount(this.group, this.counted);
    const {
      breasts: breastSpec,
      butt: buttSpec,
      nipples: nipSpec,
      penis: penSpec,
      vulva: vulvSpec,
    } = spec.intimate;
    const augmented = breastSpec.shape === "augmented";
    const breastFold = Math.min(
      1.65,
      Math.max(
        0.6,
        0.72 +
          0.58 * breastSpec.ptosis +
          0.32 * (breastSpec.lowerFullness - 0.8) +
          (augmented ? 0.22 : 0),
      ),
    );
    const earMark = earSite(spec.faceMark, traits.beautyMark);
    const earScar = earSite(spec.faceScar, traits.scar);
    const look: Look = {
      atlas: shared.atlas,
      expression: this.drive.expression,
      finish: uniform(
        new THREE.Vector4(traits.skinGrain, traits.sheen, traits.lines, traits.lipColour),
      ),
      lipContrast: uniform(traits.lipContrast),
      facePaint: facePaint(spec, traits),
      earMark: earMark && uniform(earMark),
      earScar: earScar && uniform(earScar),
      browArch: uniform(new THREE.Vector4(...lashes.arch)),
      browFullness: uniform(new THREE.Vector3(...lashes.fullness)),
      female: uniform(1 - spec.male),
      femalePelvis: uniform(isMalePelvis ? 0 : 1),
      ...(this.clay && !isMalePelvis ? { vulvaBed: vulvaBed(this.pelvisMount.shown.matrix) } : {}),
      age: uniform(Math.min(1, Math.max(0, (spec.age - 20) / 60))),
      topped: uniform(this.isTopped ? 1 : 0),
      clothed: uniform(clothed ? 1 : 0),
      // Those that depend on the body are set by `embody`.
      muscle: uniform(0),
      nipples: uniform(new THREE.Vector4()),
      areolaLeft: uniform(new THREE.Vector4(1, 0, 0, 1)),
      areolaRight: uniform(new THREE.Vector4(1, 0, 0, 1)),
      areolaRadius: uniform(0),
      bust: uniform(0),
      breastFold: uniform(breastFold),
      breastSculpt: uniform(
        new THREE.Vector4(
          breastSpec.spacing,
          augmented ? 1 : breastSpec.firmness,
          augmented ? 1 : 0,
          breastSpec.ptosis,
        ),
      ),
      buttA: uniform(
        new THREE.Vector4(
          buttSpec.upperFullness,
          buttSpec.lowerFullness,
          buttSpec.projection,
          buttSpec.cleftDepth,
        ),
      ),
      buttB: uniform(
        new THREE.Vector4(
          buttSpec.width,
          buttSpec.hipDip,
          foldLevel(buttSpec, spec.male),
          buttSpec.dimples,
        ),
      ),
      areolaDome: uniform(0),
      nippleInvert: uniform(0),
      areolaContract: uniform(0),
      cold: uniform(0),
      arousal: uniform(0),
      pelvicWarp: uniform(new THREE.Matrix4()),
      openingProjection: uniform(new THREE.Matrix4()),
      openingAxis: uniform(new THREE.Vector3()),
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
      faceFreckles: uniform(spec.faceFreckles ?? spec.skin.freckles),
      tint: uniform(vector(spec.skin.tint ?? [1, 1, 1])),
      tinted: uniform(spec.skin.tint === null ? 0 : 1),
      hair: root,
      scalp: uniform(0),
      hairline: uniform(new THREE.Vector4()),
      stubble: uniform(spec.beard === "stubble" ? 1 : spec.beard === "none" ? 0.05 : 0.45),
      pubicDensity: uniform(spec.pubic === "none" ? 0 : spec.pubic === "trimmed" ? 0.55 : 1),
      nipplePigment: uniform(nipSpec.pigmentShift),
      nippleRose: uniform(nipSpec.roseShift),
      montgomery: uniform(nipSpec.montgomery),
      nippleProps: uniform(
        new THREE.Vector4(
          nipSpec.borderSoftness,
          nipSpec.texture,
          nipSpec.puffiness,
          nipSpec.firmness,
        ),
      ),
      pelvisPigment: uniform(isMalePelvis ? penSpec.pigmentShift : vulvSpec.pigmentShift),
      nippleAngle: uniform(nippleAngle),
      seed,
    };
    this.look = look;
    const surface = new Surface(renderer, weave, model, look, this.clay);
    this.surface = surface;
    const opening = isMalePelvis
      ? undefined
      : {
          projection: look.openingProjection,
          clothed: look.clothed,
          templateHalfWidth: look.vulvaBed?.chart.z ?? 0.022,
        };
    const skin = skinMeshes(
      weave,
      surface,
      counting?.numbers ?? null,
      this.clay ? clayMaterial : (site) => skinMaterial(look, scans, site),
      opening,
    );
    this.skinSeen = skin;
    this.add(skin);
    const dark = new THREE.MeshBasicNodeMaterial();
    const caster = dark as unknown as Record<string, N>;
    caster.positionNode = storage(surface.position, "vec4")
      .toReadOnly()
      .element(vertexIndex.add(surface.currOffset)).xyz;
    if (opening) {
      // Subdivision retains the original vertex IDs at the start of each level.
      const tx = tsl.varying(
        storage(weave.rest, "vec4").toReadOnly().element(vertexIndex).x,
        "vOpeningX",
      );
      caster.maskNode = insideOpening(caster.positionNode, tx, opening).equal(false);
    }
    this.cast(new THREE.Mesh(weave.caster, dark));

    const iris = {
      inner: uniform(vector(spec.eyes.inner)),
      outer: uniform(vector(spec.eyes.outer)),
      seed,
      scale: this.irisScale,
    };
    const socket = {
      blink: this.blinkUniform,
      expression: look.expression,
      sides: this.drive.sides,
    };
    const leftEye = eyeMesh(model, iris, scans.iris, "left", lashes.lids[0]!, {
      ...socket,
      eyeToHead: this.leftEyeToHead,
    });
    const rightEye = eyeMesh(model, iris, scans.iris, "right", lashes.lids[1]!, {
      ...socket,
      eyeToHead: this.rightEyeToHead,
    });
    const brows = browMesh(
      lashes,
      spec.browColour ? uniform(vector(spec.browColour)) : root,
      shared.pixel,
      this.blinkUniform,
      model,
      look.expression,
      this.drive.sides,
    );
    const mouth = mouthMesh(model, look.expression, spec);
    const rims = tearMesh(
      model,
      lashes.lids,
      this.blinkUniform,
      look.expression,
      look.tone,
      this.drive.sides,
    );
    this.features = [leftEye, rightEye, brows, mouth, rims];
    this.leftEyeMount.shown.add(leftEye.mesh);
    this.rightEyeMount.shown.add(rightEye.mesh);
    this.headMount.shown.add(brows.mesh, mouth.mesh, rims.mesh);
    for (const { mesh } of this.features) {
      if (this.clay) finishClay(mesh.material as THREE.MeshPhysicalNodeMaterial);
      if (mesh === brows.mesh) continue; // Transparent fibres leave the skin's depth and motion intact.
      trackFeature(mesh, this.blinkUniform, look.expression, this.drive.sides);
      if (counting !== null) marks(mesh.material as THREE.Material);
    }
  }

  private wrapAttached(
    geometry: THREE.BufferGeometry,
    kind: AttachedKind,
    liveTransform?: AttachedLiveTransform,
  ): AttachedSeen {
    const { scans, counting } = this.shared;
    const seen = attachedMeshes(
      geometry,
      kind,
      (r) => personal(r, this.look),
      // Draw matte attachments directly. They need no packed texture attributes or mottle pass.
      this.clay ? null : (counting?.numbers ?? null),
      this.clay ? clayMaterial : (site) => attachedSkinMaterial(this.look, scans, kind, site),
      liveTransform,
    );
    if (this.clay && counting) marks(seen.shown.material as THREE.Material);
    this.attached.push(seen);
    return seen;
  }

  private add(seen: Seen, mount?: RigMount): void {
    (mount ? mount.shown : this.group).add(seen.shown);
    if (seen.counted.length === 0) return;
    this.pairs.push(seen);
    (mount ? mount.counted : this.counted).add(...seen.counted);
  }

  private cast(caster: THREE.Mesh, mount?: RigMount): void {
    // Transmission measures from the sunlit entry face to the shaded exit.
    // Back-face shadow depth would mistake the exit itself for a thin film.
    if (caster.material instanceof THREE.Material && caster.material.side === THREE.FrontSide)
      caster.material.shadowSide = THREE.FrontSide;
    caster.castShadow = true;
    caster.frustumCulled = false;
    caster.layers.set(CASTERS);
    (mount ? mount.shown : this.group).add(caster);
  }

  addTo(scene: RayScene): void {
    if (this.liveJoints)
      scene.add(
        this.shared.model.jointNames,
        this.liveJoints,
        this.shape.rig.radii,
        this.group.position.x,
        this.look,
        this.clay,
      );
  }

  /** Distinct surface compute passes owned by this figure (both fine and medium tiers). */
  surfacePasses(): THREE.ComputeNode[] {
    return this.surface.passes();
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
      const liveTransform: AttachedLiveTransform | undefined =
        kind === "nipple"
          ? { kind: "matrix", buf: this.nippleXformStub, offset: this.leftNippleOffset }
          : kind === "foot"
            ? { kind: "toe", mat: this.leftToeDelta, pivotZ: this.leftToePivotZ }
            : undefined;
      const seen = this.wrapAttached(makeSpeck(), kind, liveTransform);
      this.group.add(seen.shown);
      for (const one of seen.counted) this.counted.add(one);
      this.understudies.push(seen.shown, ...seen.counted);
      if (seen.casterPosNode !== null) {
        const dark = new THREE.MeshBasicNodeMaterial();
        (dark as unknown as Record<string, N>).positionNode = seen.casterPosNode;
        const underCaster = new THREE.Mesh(makeSpeck(), dark);
        this.cast(underCaster);
        this.understudies.push(underCaster);
      }
    }
    const caster = new THREE.Mesh(makeSpeck(), new THREE.MeshBasicNodeMaterial());
    this.cast(caster);
    this.understudies.push(caster);
    const passes = [...this.surface.passes()];
    // The next guest can have a beard even when the first one doesn't.
    for (const beard of [false, true]) {
      const sample: Strands = {
        count: CASTING,
        points: 2,
        at: new Float32Array(8 * CASTING),
        own: new Float32Array(4 * CASTING),
      };
      if (beard) sample.facialMotion = new Float32Array(FACIAL_STRIDE * CASTING);
      const hair = hairMeshes(
        this.shared.renderer,
        sample,
        plain(this.look.hair.value),
        pixel,
        counting,
        { drive: this.drive },
      );
      this.understudyStrands.push(hair);
      this.group.add(hair.shown);
      for (const one of hair.counted) this.counted.add(one);
      this.cast(hair.caster);
      this.understudies.push(hair.caster, hair.shown, ...hair.counted);
      if (hair.sieve) passes.push(...hair.sieve.passes);
      passes.push(...hair.shelter.passes);
    }
    return passes;
  }

  /** The fitted scalp's draw pipelines and live compute passes can now be compiled together. */
  embody({ shape, nippleAnchors, hair, beard, skull, pubic }: Build) {
    const { spec, look, clothed, state } = this;
    const { renderer, model, weave, dynamics, pixel, counting } = this.shared;
    const isMalePelvis = spec.intimate.anatomy === "male";
    const root = look.hair;
    // Natural body/pubic hair pigment matched to scalp melanin without crushing into flat pitch black.
    const pubicTint = vector(spec.hair.root).multiplyScalar(0.95).clampScalar(0.014, 0.3);
    for (const one of this.understudies) one.visible = false;
    this.body = shape;
    // Reserve a stride and the radius swept by the settled surface in a
    // turn. A projecting chest can travel farther than either shoulder.
    const { rig, skin, traits } = shape;
    let reach2 = (0.5 * rig.legLength) ** 2;
    this.chest.makeEmpty();
    for (let i = 0; i < skin.length; i += 4) {
      reach2 = Math.max(reach2, skin[i]! ** 2 + skin[i + 2]! ** 2);
      if (traits[i + 2]! > 0) this.chest.expandByPoint(this.scratchVecC.fromArray(skin, i));
    }
    this.reach = Math.sqrt(reach2);
    // Fit the solo close-up to this head once. A moving target may turn,
    // blink or smile without changing magnification. Leave space above
    // the crown for hair and beside the ears for oblique views.
    const chin = inRegion(model, "chin_region");
    const ears = inRegion(model, "ears");
    let top = -Infinity,
      bottom = Infinity,
      side = 0;
    for (const v of model.facial.vertices) {
      const y = skin[4 * v + 1]!;
      top = Math.max(top, y);
      if (chin(v)) bottom = Math.min(bottom, y);
      if (ears(v)) side = Math.max(side, Math.abs(skin[4 * v]!));
    }
    const target = rig.joints[3 * this.jointIdx.head! + 1]! + HEAD_TARGET_RISE;
    this.faceFrame.halfHeight = clamp(
      Math.max((top - bottom) * 0.75, top - target + 0.04),
      0.164,
      0.19,
    );
    this.faceFrame.halfWidth = clamp(side + 0.055, 0.14, 0.16);
    this.load = forwardLoad(model, rig, spec.weight);
    // Keep the row fixed across clips. At the bottom of the squat the
    // hands can reach well beyond the standing silhouette.
    const bend = sampleMotion("bend", BEND_SECONDS * 0.5, 0, rig.legLength, "relaxed", this.load);
    const { worldJoints } = this.poser.evaluate(
      rig.joints,
      rig.standingQuats,
      bend,
      rig.floorY,
      undefined,
      rig.ground,
    );
    this.armReach = this.reach;
    for (let i = 0; i < worldJoints.length; i += 3) {
      this.armReach = Math.max(this.armReach, Math.abs(worldJoints[i]!));
    }
    this.idle = idleStyle(spec, model, rig, this.load);
    this.bodyBoxes = bodyBoundsBoxes(shape.skin);
    this.liveBoxes = this.bodyBoxes;
    if (counting !== null && weave.canBandCull && weave.bands !== null) {
      const bandJointMaps = Array.from(
        { length: SKIN_BAND_COUNT },
        () => new Map<number, THREE.Box3>(),
      );
      const tpl = model.template;
      const fitted = shape.skin;
      const { boneIndex, boneWeight, skinQuads } = model;
      const addBandVert = (b: number, v: number) => {
        const v4 = 4 * v;
        this.scratchVecA.set(fitted[v4]!, fitted[v4 + 1]!, fitted[v4 + 2]!);
        const map = bandJointMaps[b]!;
        let weighted = false;
        for (let k = 0; k < 4; k++) {
          if (boneWeight[v4 + k]! <= 0) continue;
          weighted = true;
          const jIdx = boneIndex[v4 + k]!;
          let box = map.get(jIdx);
          if (box === undefined) {
            box = new THREE.Box3();
            map.set(jIdx, box);
          }
          box.expandByPoint(this.scratchVecA);
        }
        if (!weighted) {
          let box = map.get(0);
          if (box === undefined) {
            box = new THREE.Box3();
            map.set(0, box);
          }
          box.expandByPoint(this.scratchVecA);
        }
      };
      const vertBands = new Uint8Array(model.skinCount);
      for (let v = 0; v < model.skinCount; v++) {
        const v3 = 3 * v;
        const b = bandOfRest(tpl[v3]!, tpl[v3 + 1]!);
        vertBands[v] = b;
        addBandVert(b, v);
      }
      // Include all 4 corners of every L0 quad touching a band so seam-crossing L1..L6
      // triangles inherit a strictly conservative convex-hull bound over all influencing joints.
      for (let q = 0; q < skinQuads.length; q += 4) {
        const v0 = skinQuads[q]!,
          v1 = skinQuads[q + 1]!,
          v2 = skinQuads[q + 2]!,
          v3 = skinQuads[q + 3]!;
        const cx = 0.25 * (tpl[3 * v0]! + tpl[3 * v1]! + tpl[3 * v2]! + tpl[3 * v3]!);
        const cy =
          0.25 * (tpl[3 * v0 + 1]! + tpl[3 * v1 + 1]! + tpl[3 * v2 + 1]! + tpl[3 * v3 + 1]!);
        const touched =
          (1 << bandOfRest(cx, cy)) |
          (1 << vertBands[v0]!) |
          (1 << vertBands[v1]!) |
          (1 << vertBands[v2]!) |
          (1 << vertBands[v3]!);
        for (let m = touched; m !== 0; m &= m - 1) {
          const b = 31 - Math.clz32(m & -m);
          addBandVert(b, v0);
          addBandVert(b, v1);
          addBandVert(b, v2);
          addBandVert(b, v3);
        }
      }
      this.bandJointBoxes = bandJointMaps.map((map) =>
        Array.from(map, ([joint, box]) => ({ joint, box })),
      );
      this.bandDeltaMats = Array.from(
        { length: model.jointNames.length },
        () => new THREE.Matrix4(),
      );
      this.bandDeltaReady = new Uint8Array(model.jointNames.length);
    }
    this.skinSeen.setMesh(false, null);
    const [left, right] = [shape.nippleLeft, shape.nippleRight];
    look.nipples.value.set(left[0], left[1], -right[0], right[1]);
    look.areolaLeft.value.set(...areolaMetric(nippleAnchors[0], spec, 1));
    look.areolaRight.value.set(...areolaMetric(nippleAnchors[1], spec, -1));
    look.areolaRadius.value = shape.areolaRadius * spec.intimate.nipples.areolaScale;
    look.bust.value = shape.bust;
    look.muscle.value = shape.composition.muscle;
    look.scalp.value =
      hair === null ? 0 : spec.hair.style === "Fade" ? 0.065 : spec.hair.sides < 0.008 ? 0.32 : 1;
    this.feel(state);
    // High-poly variable male or female external pelvic anatomy bound to `hips` (+ pendulum inertia for male).
    this.pelvis = isMalePelvis
      ? createMalePelvis(model, shape.skin, spec, state, PLACEHOLDER_MATERIAL)
      : look.vulvaBed
        ? createClayVulva(model, shape.skin, spec, state, PLACEHOLDER_MATERIAL, look.vulvaBed)
        : createFemalePelvis(model, shape.skin, spec, state, PLACEHOLDER_MATERIAL);
    this.syncOpening();
    this.surface.wear(renderer, shape);
    const livePasses: THREE.ComputeNode[] = [];
    const closure = fitBlink(model, shape.skin, this.shared.lashes);
    for (const { wear } of this.features) wear(shape.skin, closure);

    // Precompute standing bone transforms, inverses, and real-time WebGPU XPBD soft-tissue dynamics engine.
    const standEval = this.poser.evaluate(
      shape.rig.joints,
      shape.rig.standingQuats,
      null,
      shape.rig.floorY,
      undefined,
      shape.rig.ground,
    );
    this.standMats.clear();
    this.standInvMats.clear();
    for (let idx = 0; idx < model.jointNames.length; idx++) {
      this.standMats.set(idx, new THREE.Matrix4().fromArray(standEval.boneMatrices, 16 * idx));
      const inv = invertRigidMat4(standEval.boneMatrices, idx);
      this.standInvMats.set(idx, new THREE.Matrix4().fromArray(inv));
    }
    const headIdx = this.jointIdx.head!;
    if (headIdx >= 0) {
      this.liveHead.set(
        standEval.worldJoints[3 * headIdx]!,
        standEval.worldJoints[3 * headIdx + 1]!,
        standEval.worldJoints[3 * headIdx + 2]!,
      );
    }
    const nippleMuscleLifts: readonly [number, number] = [
      chestMuscleOffset(nippleAnchors[0].tpl, 1 - spec.male, nippleAnchors[0].muscle),
      chestMuscleOffset(nippleAnchors[1].tpl, 1 - spec.male, nippleAnchors[1].muscle),
    ];
    this.gpuDynamics = new GpuDynamics(
      dynamics,
      shape.rig,
      this.poser,
      standEval,
      shape.skin,
      shape.clothedSkin,
      this.look.clothed,
      nippleAnchors,
      this.surface.skinControl,
      this.surface.strainControl,
      this.surface.strainDirControl,
      this.pelvis.tissue !== undefined,
      this.drive,
      closure,
      this.look.areolaDome.sub(this.look.nippleInvert),
      nippleMuscleLifts,
    );
    this.gpuDynamics.setNipplePhysics(
      nipplePhysicsParams(spec, shape.bust, state, 1, shape.areolaRadius),
      nipplePhysicsParams(spec, shape.bust, state, -1, shape.areolaRadius),
    );
    livePasses.push(...this.gpuDynamics.allPasses);

    const addAttached = (
      geometry: THREE.BufferGeometry,
      caster: THREE.Mesh,
      kind: AttachedKind,
      groupList: THREE.Mesh[],
      mount?: RigMount,
      liveTransform?: AttachedLiveTransform,
    ): AttachedSeen => {
      const seen = this.wrapAttached(geometry, kind, liveTransform);
      seen.pack();
      this.liveAttached.push(seen);
      if (seen.pass !== null) livePasses.push(seen.pass);
      this.add(seen, mount);
      if (seen.casterPosNode !== null) {
        const dark = new THREE.MeshBasicNodeMaterial();
        (dark as unknown as Record<string, N>).positionNode = seen.casterPosNode;
        (caster.material as THREE.Material).dispose();
        caster.material = dark;
      }
      this.cast(caster, mount);
      groupList.push(seen.shown, ...seen.counted, caster);
      return seen;
    };
    const addHair = (strands: HairMeshes, mount: RigMount) => {
      this.add(strands, mount);
      this.cast(strands.caster, mount);
      this.strands.push(strands);
      if (strands.sieve) {
        for (const pass of strands.sieve.passes) {
          if (!livePasses.includes(pass)) livePasses.push(pass);
        }
      }
      livePasses.push(...strands.shelter.passes);
    };

    // Independent left & right high-poly 3D nipples tracked directly on GPU XPBD breast skin triangles (zero drift).
    const atlasAngle = this.look.nippleAngle.value;
    this.leftNipple = createNipples(
      nippleAnchors,
      shape,
      spec,
      state,
      PLACEHOLDER_MATERIAL,
      1,
      atlasAngle,
    );
    this.rightNipple = createNipples(
      nippleAnchors,
      shape,
      spec,
      state,
      PLACEHOLDER_MATERIAL,
      -1,
      atlasAngle,
    );
    this.leftNippleSeen = addAttached(
      this.leftNipple.shown.geometry,
      this.leftNipple.caster,
      "nipple",
      this.toppedHide,
      undefined,
      { kind: "matrix", buf: this.gpuDynamics.nippleXform, offset: this.leftNippleOffset },
    );
    this.rightNippleSeen = addAttached(
      this.rightNipple.shown.geometry,
      this.rightNipple.caster,
      "nipple",
      this.toppedHide,
      undefined,
      { kind: "matrix", buf: this.gpuDynamics.nippleXform, offset: this.rightNippleOffset },
    );
    const hideNipples = clothed && this.isTopped;
    for (const mesh of this.toppedHide) mesh.visible = !hideNipples;

    // Independent left & right high-poly bare 5-toe feet bound to `left_foot`/`right_foot` with live `toe_base` articulation.
    const leftFoot = bareFootMesh(model, shape.skin, 1, PLACEHOLDER_MATERIAL);
    const rightFoot = bareFootMesh(model, shape.skin, -1, PLACEHOLDER_MATERIAL);
    const lToe = this.jointIdx.leftToe!;
    const rToe = this.jointIdx.rightToe!;
    if (lToe >= 0) this.leftToePivotZ.value = standEval.worldJoints[3 * lToe + 2]!;
    if (rToe >= 0) this.rightToePivotZ.value = standEval.worldJoints[3 * rToe + 2]!;
    addAttached(
      leftFoot.shown.geometry,
      leftFoot.caster,
      "foot",
      this.bareOnly,
      this.leftFootMount,
      { kind: "toe", mat: this.leftToeDelta, pivotZ: this.leftToePivotZ },
    );
    addAttached(
      rightFoot.shown.geometry,
      rightFoot.caster,
      "foot",
      this.bareOnly,
      this.rightFootMount,
      { kind: "toe", mat: this.rightToeDelta, pivotZ: this.rightToePivotZ },
    );

    this.pelvisSeen = addAttached(
      this.pelvis.shown.geometry,
      this.pelvis.caster,
      "pelvis",
      this.bareOnly,
      this.pelvisMount,
    );
    const lBox = geometryBounds(this.leftNipple.shown.geometry);
    const rBox = geometryBounds(this.rightNipple.shown.geometry);
    this.nippleBox = {
      minX: Math.min(lBox.minX, rBox.minX),
      maxX: Math.max(lBox.maxX, rBox.maxX),
      minY: Math.min(lBox.minY, rBox.minY),
      maxY: Math.max(lBox.maxY, rBox.maxY),
      minZ: Math.min(lBox.minZ, rBox.minZ),
      maxZ: Math.max(lBox.maxZ, rBox.maxZ),
    };
    this.liveNippleBox = this.nippleBox;
    this.pelvisBox = geometryBounds(this.pelvis.shown.geometry);
    this.livePelvisBox = this.pelvisBox;
    this.pelvisPivot.set(
      0.5 * (this.pelvisBox.minX + this.pelvisBox.maxX),
      this.pelvisBox.maxY - 0.012,
      0.5 * (this.pelvisBox.minZ + this.pelvisBox.maxZ),
    );

    // Marschner strand-based pubic hair bound to `hips`.
    if (pubic !== null && !this.clay) {
      const strands = hairMeshes(renderer, pubic, plain(pubicTint), pixel, counting);
      addHair(strands, this.hipsMount);
      this.bareHair.push(strands);
      strands.setEnabled(!clothed);
    }
    for (const mesh of this.bareOnly) mesh.visible = !clothed;

    let scalp: HairMeshes | undefined;
    if (hair !== null) {
      look.hairline.value.set(...hair.scalp);
      const dye: Dye = { root, tip: uniform(vector(this.clay ? CLAY : spec.hair.tip)) };
      const { meshes, dynamics } = scalpMeshes(
        renderer,
        hair,
        spec.hair,
        this.surface,
        dye,
        pixel,
        counting,
        this.clay,
      );
      scalp = meshes;
      this.hairDynamics = dynamics;
      livePasses.push(...dynamics.passes);
      if (meshes.sieve) livePasses.push(...meshes.sieve.passes);
      addHair(meshes, this.headMount);
    }
    if (beard !== null)
      addHair(
        hairMeshes(renderer, beard, plain(root.value), pixel, counting, {
          drive: this.drive,
          skull,
        }),
        this.headMount,
      );
    return { passes: livePasses, scalp };
  }

  /** Dispatches initial GPU mottle compute passes for live attached anatomy after async compilation. */
  syncAttached(renderer: THREE.WebGPURenderer): void {
    for (const seen of this.liveAttached) seen.dispatch(renderer);
    // The stand-ins have had their shaders compiled, and never need what they would calculate in.
    for (const { shelter } of this.understudyStrands) shelter.forget();
  }

  private syncOpening(): void {
    const { opening } = this.pelvis;
    if (!opening) return;
    const inverse = this.scratchMatC.copy(this.pelvisMount.shown.matrix).invert();
    const projection = this.look.openingProjection.value.multiplyMatrices(opening, inverse);
    this.look.openingAxis.value.setFromMatrixColumn(inverse.copy(projection).invert(), 1);
  }

  /** Computes `ΔM_joint = M_live * M_stand⁻¹` into `out`. */
  private deltaBone(pose: EvaluatedPose, joint: number, out: THREE.Matrix4): THREE.Matrix4 {
    const inv = this.standInvMats.get(joint);
    if (inv === undefined || joint < 0) return out.identity();
    this.scratchMatB.fromArray(pose.boneMatrices, 16 * joint);
    return out.multiplyMatrices(this.scratchMatB, inv);
  }

  /** Transforms an axis-aligned `BoundsBox` conservatively by affine matrix `mat`. */
  private transformBounds(box: BoundsBox | THREE.Box3, mat: THREE.Matrix4): BoundsBox {
    if (box instanceof THREE.Box3) this.scratchBox.copy(box);
    else {
      this.scratchBox.min.set(box.minX, box.minY, box.minZ);
      this.scratchBox.max.set(box.maxX, box.maxY, box.maxZ);
    }
    this.scratchBox.applyMatrix4(mat);
    return {
      minX: this.scratchBox.min.x,
      maxX: this.scratchBox.max.x,
      minY: this.scratchBox.min.y,
      maxY: this.scratchBox.max.y,
      minZ: this.scratchBox.min.z,
      maxZ: this.scratchBox.max.z,
    };
  }

  /** Computes conservative posed bounds from live joints so camera clearance & near-plane track reaching limbs. */
  private refreshLiveBounds(pose: EvaluatedPose): void {
    const wj = pose.worldJoints;
    const count = this.shared.model.jointNames.length;
    const bands: readonly (readonly [number, number])[] = [
      [-0.1, 0.35],
      [0.35, 0.72],
      [0.72, 1.08],
      [1.08, 1.45],
      [1.45, 2.5],
    ];
    const boxes = bands.map(() => ({
      minX: Infinity,
      maxX: -Infinity,
      minY: Infinity,
      maxY: -Infinity,
      minZ: Infinity,
      maxZ: -Infinity,
    }));
    for (let j = 0; j < count; j++) {
      const x = wj[3 * j]!;
      const y = wj[3 * j + 1]!;
      const z = wj[3 * j + 2]!;
      const name = this.shared.model.jointNames[j]!;
      const pad =
        name === "hips" || name.startsWith("spine_")
          ? 0.21
          : name === "head"
            ? 0.14
            : name.includes("leg") || name.includes("knee")
              ? 0.13
              : name.includes("foot") || name.includes("toe")
                ? 0.11
                : 0.09;
      for (let b = 0; b < bands.length; b++) {
        const [lo, hi] = bands[b]!;
        if (y + pad >= lo && y - pad <= hi) {
          const box = boxes[b]!;
          if (x - pad < box.minX) box.minX = x - pad;
          if (x + pad > box.maxX) box.maxX = x + pad;
          if (y - pad < box.minY) box.minY = y - pad;
          if (y + pad > box.maxY) box.maxY = y + pad;
          if (z - pad < box.minZ) box.minZ = z - pad;
          if (z + pad > box.maxZ) box.maxZ = z + pad;
        }
      }
    }
    this.livePelvisBox = this.transformBounds(this.pelvisBox, this.pelvisMount.shown.matrix);
    const dSpine3 = this.deltaBone(pose, this.jointIdx.spine3!, this.scratchMatA);
    // Joint padding alone misses the free surface when zooming or
    // placing the near plane. Follow the ribs without a GPU readback.
    if (!this.chest.isEmpty()) boxes.push(this.transformBounds(this.chest, dSpine3));
    this.liveBoxes = boxes.filter((b) => Number.isFinite(b.minX));
    this.liveNippleBox = this.transformBounds(this.nippleBox, dSpine3);
  }

  /** Live world-space face target (`x` includes figure X placement) for Face preset camera tracking during motion. */
  liveHeadPoint(): THREE.Vector3 {
    return this.scratchVecA.set(
      this.group.position.x + this.liveHead.x,
      this.liveHead.y,
      this.liveHead.z,
    );
  }

  /** Computes relative toe-base transform inside a foot mount's local space: `M_foot_stand * M_foot_live⁻¹ * M_toe_live * M_toe_stand⁻¹`. */
  private computeLocalToeDelta(
    pose: EvaluatedPose,
    footJoint: number,
    toeJoint: number,
    out: THREE.Matrix4,
  ): void {
    const footStand = this.standMats.get(footJoint);
    const toeStandInv = this.standInvMats.get(toeJoint);
    if (footStand === undefined || toeStandInv === undefined || footJoint < 0 || toeJoint < 0) {
      out.identity();
      return;
    }
    const footLiveInv = invertRigidMat4(pose.boneMatrices, footJoint);
    this.scratchMatA.fromArray(footLiveInv);
    this.scratchMatB.fromArray(pose.boneMatrices, 16 * toeJoint);
    this.scratchMatC.multiplyMatrices(footStand, this.scratchMatA);
    this.scratchMatA.multiplyMatrices(this.scratchMatB, toeStandInv);
    out.multiplyMatrices(this.scratchMatC, this.scratchMatA);
  }

  /**
   * Advances real-time GPU volumetric soft-tissue dynamics, skeletal articulation,
   * skin strain, eyelid blinking, eye micro-saccades, hair simulation, and attached anatomy.
   */
  stepMotion(
    renderer: THREE.WebGPURenderer,
    playback: PlaybackMotion,
    time: number,
    dt: number,
    heading: number,
    phase: "rebase" | "solve" | "display" = "display",
  ): void {
    const { body, gpuDynamics } = this;
    if (body === null || gpuDynamics === null) return;
    const display = phase === "display";
    const clampedDt = Math.min(1 / 30, Math.max(1 / 240, dt));
    const discontinuous =
      phase === "rebase" ||
      this.needsMotionSync(playback) ||
      time < this.lastMotionTime ||
      Math.abs(time - this.lastMotionTime - clampedDt) > 0.015;
    this.activeMotion = playback;
    this.lastMotionTime = time;

    const motion = playback === "relaxedIdle" ? "idle" : playback;
    const style = playback === "relaxedIdle" ? "relaxed" : this.idle;
    const frame = sampleMotion(
      motion,
      time,
      this.seedPhase,
      body.rig.legLength,
      style,
      this.load,
      playback === "idle" ? this.part : undefined,
      heading,
    );
    const action = faceAt(motion, time, this.seedPhase, frame, style);
    this.drive.expression.value.set(...action.expression);
    this.drive.accents.value.set(...action.accents);
    this.drive.sides.value.set(...action.sides);
    this.irisScale.value.y = this.pupil * action.pupil;
    const pose = this.poser.evaluate(
      body.rig.joints,
      body.rig.standingQuats,
      { ...frame, blink: action.blink, heading },
      body.rig.floorY,
      undefined,
      body.rig.ground,
    );

    // 1. Run GPU DQS + correctives + adaptive XPBD soft tissue + strain + GPU nipple frames (rebasing cleanly on discontinuities).
    if (discontinuous) {
      this.pelvisSpring.primed = false;
      this.pelvisSpring.p.set(0, 0, 0);
      this.pelvisSpring.v.set(0, 0, 0);
    }
    gpuDynamics.step(renderer, pose, clampedDt, discontinuous, display);
    const dHips = this.deltaBone(pose, this.jointIdx.hips!, this.scratchMatHips);
    const tissue = this.pelvis.tissue;
    if (tissue) {
      const left = this.deltaBone(pose, this.jointIdx.leftLeg!, this.scratchMatA);
      const right = this.deltaBone(pose, this.jointIdx.rightLeg!, this.scratchMatC);
      // Use the same fitted base that was submitted with the skin pass.
      const base = gpuDynamics.pelvicFrame!.delta;
      tissue.step(
        base,
        left,
        right,
        clampedDt,
        discontinuous,
        this.look.cold.value + this.look.arousal.value,
      );
      this.look.pelvicWarp.value.copy(tissue.world);
      setMountMatrix(this.pelvisMount, this.scratchMatA.multiplyMatrices(base, tissue.local));
      this.syncOpening();
    }
    // Dynamics consumes the control cage. Defer surface & hair display updates until the
    // camera frustum is finalized (`publishDisplay`) so tier/band culling has zero lag.
    this.lastPose = pose;
    if (display) {
      this.pendingDisplay = { pose, clampedDt, discontinuous, motion, time };
    } else {
      this.hairDynamics?.update(
        renderer,
        this.headMount.shown.matrix,
        this.deltaBone(pose, this.jointIdx.spine3!, this.scratchMatA),
        body.rig.joints[3 * this.jointIdx.head! + 1]! - body.rig.floorY,
        windAt(motion, time),
        clampedDt,
        discontinuous,
        false,
      );
    }

    // 2. Drive live eyelid blink on upper & lower lashes.
    this.blinkUniform.value = action.blink;

    // 3. Transform rigid skeletal mounts (`ΔM = M_live * M_stand⁻¹`) and distal bare toe articulation.
    const { head, leftEye, rightEye, leftFoot, rightFoot, leftToe, rightToe } = this.jointIdx;
    const dHead = this.deltaBone(pose, head!, this.scratchMatA);
    setMountMatrix(this.headMount, dHead);
    setMountMatrix(this.leftEyeMount, this.deltaBone(pose, leftEye!, this.scratchMatA));
    setMountMatrix(this.rightEyeMount, this.deltaBone(pose, rightEye!, this.scratchMatA));
    const headInverse = this.scratchMatC.copy(this.headMount.shown.matrix).invert();
    this.leftEyeToHead.value.multiplyMatrices(headInverse, this.leftEyeMount.shown.matrix);
    this.rightEyeToHead.value.multiplyMatrices(headInverse, this.rightEyeMount.shown.matrix);
    setMountMatrix(this.hipsMount, dHips);
    setMountMatrix(this.leftFootMount, this.deltaBone(pose, leftFoot!, this.scratchMatA));
    setMountMatrix(this.rightFootMount, this.deltaBone(pose, rightFoot!, this.scratchMatA));
    this.computeLocalToeDelta(pose, leftFoot!, leftToe!, this.leftToeDelta.value);
    this.computeLocalToeDelta(pose, rightFoot!, rightToe!, this.rightToeDelta.value);

    // Track live head center (slightly forward of head joint toward face) for Face preset camera tracking.
    if (head! >= 0) {
      this.liveHead.set(
        pose.worldJoints[3 * head!]!,
        pose.worldJoints[3 * head! + 1]! + HEAD_TARGET_RISE,
        pose.worldJoints[3 * head! + 2]!,
      );
    }

    // 4. Male pendulous pelvic secondary inertia (subtle authentic sway on relaxed/cold male anatomy).
    if (
      this.spec.intimate.anatomy === "male" &&
      (this.state === "relaxed" || this.state === "cold")
    ) {
      // The attachment travels around the turn axis. Integrate its inertia in
      // world space, then resolve the swing along the moving hip's local axes.
      const pivot = this.scratchVecC.copy(this.pelvisPivot).applyMatrix4(dHips);
      const sway = stepSpring3(this.pelvisSpring, pivot, clampedDt, 16, 0.34, 0.08, 0.018);
      const roll = clamp(
        sway.dot(this.scratchVecC.setFromMatrixColumn(dHips, 0)) * 11,
        -0.22,
        0.22,
      );
      const pitch = clamp(
        sway.dot(this.scratchVecC.setFromMatrixColumn(dHips, 2)) * -9,
        -0.18,
        0.18,
      );
      const pMat = this.scratchMatB
        .makeTranslation(this.pelvisPivot.x, this.pelvisPivot.y, this.pelvisPivot.z)
        .multiply(this.scratchMatC.makeRotationFromEuler(new THREE.Euler(pitch, 0, roll)))
        .multiply(
          this.scratchMatA.makeTranslation(
            -this.pelvisPivot.x,
            -this.pelvisPivot.y,
            -this.pelvisPivot.z,
          ),
        );
      this.scratchMatA.multiplyMatrices(dHips, pMat);
      setMountMatrix(this.pelvisMount, this.scratchMatA);
    } else if (!tissue) {
      setMountMatrix(this.pelvisMount, dHips);
    }

    if (display) this.liveJoints = pose.worldJoints;
    this.refreshLiveBounds(pose);
    this.group.updateMatrixWorld(true);
    this.counted.updateMatrixWorld(true);
  }

  /**
   * Selects the sub-pixel Nyquist mesh tier (L2 at full-body distance vs full L6 with
   * 15-band frustum culling on close-ups) and executes deferred `Surface` and `HairDynamics`
   * updates against the exact current-frame frustum. Returns true if TAA history must reset.
   */
  publishDisplay(
    renderer: THREE.WebGPURenderer,
    camera: THREE.PerspectiveCamera,
    frustum: THREE.Frustum,
    pixel: number,
    reset: boolean,
  ): boolean {
    const { body, lastPose } = this;
    if (body === null || lastPose === null) return false;
    const { weave, counting } = this.shared;
    const fx = this.group.position.x;
    const boxes = this.motionActive ? this.liveBoxes : this.bodyBoxes;
    let minDistSq = Infinity;
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    for (const box of boxes) {
      const dx = Math.max(box.minX + fx - cx, 0, cx - (box.maxX + fx));
      const dy = Math.max(box.minY - cy, 0, cy - box.maxY);
      const dz = Math.max(box.minZ - cz, 0, cz - box.maxZ);
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < minDistSq) minDistSq = d2;
    }
    const minDist = Number.isFinite(minDistSq) ? Math.sqrt(minDistSq) : 0;
    const mmPerPx = minDist * pixel;
    const canMedium = weave.medium !== null && counting !== null;
    // Hysteresis around 0.85 mm/px: full-body views (>= ~1.2 mm/px) use conforming L2 (~1.02M tris),
    // while any zoom-in or Face view uses full L6 (3.39M tris) with 15-band frustum culling.
    const nextMedium = canMedium && (this.usingMedium ? mmPerPx >= 0.00082 : mmPerPx >= 0.0009);
    const tierChanged = nextMedium !== this.usingMedium;
    this.usingMedium = nextMedium;

    let visReqMask = 0xffff;
    let surfBandMask = 0xffff;
    if (nextMedium) {
      this.skinSeen.setMesh(true, null);
    } else if (
      counting !== null &&
      weave.canBandCull &&
      weave.bands !== null &&
      this.bandJointBoxes.length === SKIN_BAND_COUNT
    ) {
      this.bandDeltaReady.fill(0);
      visReqMask = 0x8000;
      surfBandMask = 0x8000;
      const activeOffsets: number[] = [];
      for (let b = 0; b < SKIN_BAND_COUNT; b++) {
        const band = weave.bands[b]!;
        if (band.count === 0) continue;
        const entries = this.bandJointBoxes[b]!;
        if (entries.length === 0) continue;
        const union = this.scratchBandBox.makeEmpty();
        for (const { joint: jIdx, box } of entries) {
          const mat = this.bandDeltaMats[jIdx]!;
          if (this.bandDeltaReady[jIdx] === 0) {
            this.deltaBone(lastPose, jIdx, mat);
            this.bandDeltaReady[jIdx] = 1;
          }
          this.scratchBox.copy(box).applyMatrix4(mat);
          union.union(this.scratchBox);
        }
        union.min.x += fx;
        union.max.x += fx;
        // Conservative padding: rigid limbs/head need 3 cm (6 cm surf lookahead), soft chest/pelvis 6 cm (10 cm surf).
        const isSoftBand = b >= 2 && b <= 7;
        const visPad = isSoftBand ? 0.06 : 0.03;
        const surfPad = isSoftBand ? 0.1 : 0.06;
        this.scratchBox.copy(union).expandByScalar(visPad);
        if (frustum.intersectsBox(this.scratchBox)) {
          visReqMask |= band.adjMask;
          activeOffsets.push(b * 20);
          surfBandMask |= band.adjMask;
        } else {
          this.scratchBox.copy(union).expandByScalar(surfPad);
          if (frustum.intersectsBox(this.scratchBox)) {
            surfBandMask |= band.adjMask;
          }
        }
      }
      if (reset || tierChanged) surfBandMask = 0xffff;
      this.skinSeen.setMesh(false, activeOffsets);
    } else {
      this.skinSeen.setMesh(false, null);
    }

    const uncovered = !nextMedium && (visReqMask & ~this.lastSurfBandMask) !== 0;
    const pending = this.pendingDisplay;
    this.pendingDisplay = null;
    if (pending !== null) {
      // Suppress hair contact travel only on bands whose surface representation (or 1-ring)
      // changed between the previous and current displayed poses.
      const prevEff = this.lastSurfMedium ? 0 : this.lastSurfBandMask & 0x7fff;
      const nextEff = nextMedium ? 0 : surfBandMask & 0x7fff;
      const diff = prevEff ^ nextEff;
      let changedBandMask = 0;
      if (diff !== 0) {
        if (weave.bands !== null) {
          for (let b = 0; b < SKIN_BAND_COUNT; b++) {
            if ((diff & weave.bands[b]!.adjMask) !== 0) changedBandMask |= 1 << b;
          }
        } else {
          changedBandMask = 0xffff;
        }
      }
      this.surface.update(renderer, this.clothed, nextMedium, surfBandMask, true);
      this.hairDynamics?.update(
        renderer,
        this.headMount.shown.matrix,
        this.deltaBone(pending.pose, this.jointIdx.spine3!, this.scratchMatA),
        body.rig.joints[3 * this.jointIdx.head! + 1]! - body.rig.floorY,
        windAt(pending.motion, pending.time),
        pending.clampedDt,
        pending.discontinuous,
        true,
        changedBandMask,
      );
      for (const { shelter } of this.strands) shelter.settle(renderer);
      this.lastSurfBandMask = nextMedium ? 0x8000 : surfBandMask;
      this.lastSurfMedium = nextMedium;
    } else if (tierChanged || uncovered) {
      this.surface.update(renderer, this.clothed, nextMedium, surfBandMask, false);
      this.lastSurfBandMask = nextMedium ? 0x8000 : surfBandMask;
      this.lastSurfMedium = nextMedium;
    }
    return tierChanged || uncovered;
  }

  /** Puts the figure in the row; its skin and hairs mark their pixels with numbers from `mark` on, and the next free one is returned. */
  stand(x: number, mark: number, part?: EnsemblePart): number {
    // A row change can put the same rig in a different pose on the very
    // next tick. Never carry the velocity of that cut into the solver.
    const prior = this.part;
    if (
      this.activeMotion === "idle" &&
      (prior?.index !== part?.index ||
        prior?.dancer !== part?.dancer ||
        prior?.previous !== part?.previous ||
        prior?.next !== part?.next)
    )
      this.lastMotionTime = -1;
    this.part = part;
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

  /** What sifts the strands that fall inside `frustum` right now, with each volume's live transform matrix. */
  sievesFor(frustum: THREE.Frustum): (readonly [Sieve, THREE.Matrix4])[] {
    const out: (readonly [Sieve, THREE.Matrix4])[] = [];
    for (let i = 0; i < this.strands.length; i++) {
      const hair = this.strands[i]!;
      if (!hair.enabled) continue;
      const worldMat = hair.shown.matrixWorld;
      if (hair.bounds.isEmpty()) {
        hair.setCulled(false);
        if (hair.sieve !== null) out.push([hair.sieve, worldMat]);
        continue;
      }
      const box = this.scratchBox.copy(hair.bounds).applyMatrix4(worldMat);
      // Pad for attached hair and expression offsets.
      if (this.motionActive) box.expandByScalar(0.08);
      const visible = frustum.intersectsBox(box);
      hair.setCulled(!visible);
      if (visible && hair.sieve !== null) out.push([hair.sieve, worldMat]);
    }
    return out;
  }

  /** True when this figure must rebase/sync immediately before drawing at the studio's active motion. */
  needsMotionSync(motion: PlaybackMotion): boolean {
    return this.activeMotion !== motion || this.lastMotionTime < 0;
  }

  set visible(visible: boolean) {
    this.group.visible = visible;
    this.counted.visible = visible;
    if (!visible) this.lastMotionTime = -1;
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
      this.leftNipple.update(state);
      this.rightNipple.update(state);
      this.pelvis.update(state);
      this.syncOpening();
      this.leftNippleSeen.sync(renderer);
      this.rightNippleSeen.sync(renderer);
      this.pelvisSeen.sync(renderer);
      const lBox = geometryBounds(this.leftNipple.shown.geometry);
      const rBox = geometryBounds(this.rightNipple.shown.geometry);
      this.nippleBox = {
        minX: Math.min(lBox.minX, rBox.minX),
        maxX: Math.max(lBox.maxX, rBox.maxX),
        minY: Math.min(lBox.minY, rBox.minY),
        maxY: Math.max(lBox.maxY, rBox.maxY),
        minZ: Math.min(lBox.minZ, rBox.minZ),
        maxZ: Math.max(lBox.maxZ, rBox.maxZ),
      };
      this.pelvisBox = geometryBounds(this.pelvis.shown.geometry);
      if (this.motionActive && this.pelvis.tissue) {
        this.livePelvisBox = this.transformBounds(this.pelvisBox, this.pelvisMount.shown.matrix);
      }
    }
    this.surface.redress(renderer);
    this.lastMotionTime = -1;
  }

  /** Sets what the skin shows of a physiological state. */
  private feel(state: FigureState): void {
    const metrics = nippleStateMetrics(this.spec, this.shape.bust, state);
    this.look.areolaDome.value = metrics.areolaDomeLift;
    this.look.nippleInvert.value = metrics.invertDip;
    this.look.areolaContract.value = metrics.areolaContract;
    this.look.cold.value = metrics.cold;
    this.look.arousal.value = metrics.arousal;
    this.gpuDynamics?.setNipplePhysics(
      nipplePhysicsParams(this.spec, this.shape.bust, state, 1, this.shape.areolaRadius),
      nipplePhysicsParams(this.spec, this.shape.bust, state, -1, this.shape.areolaRadius),
    );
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
    const boxes = this.motionActive ? this.liveBoxes : this.bodyBoxes;
    for (const box of boxes) push(box);
    if (!this.clothed) push(this.motionActive ? this.livePelvisBox : this.pelvisBox);
    if (!(this.clothed && this.isTopped))
      push(this.motionActive ? this.liveNippleBox : this.nippleBox);
  }

  /** Metres from a place in the studio to the figure's body; hair may hang a little nearer. */
  away({ x, y, z }: THREE.Vector3): number {
    const beyond = (v: number, low: number, high: number) => Math.max(low - v, 0, v - high);
    const own = x - this.group.position.x;
    const boxes = this.motionActive ? this.liveBoxes : this.bodyBoxes;
    return Math.min(
      ...boxes.map((box) =>
        Math.hypot(
          beyond(own, box.minX, box.maxX),
          beyond(y, box.minY, box.maxY),
          beyond(z, box.minZ, box.maxZ),
        ),
      ),
    );
  }

  /** Radial extent during a turn, and space to reach between neighbours. */
  get half(): number {
    return this.reach;
  }

  get dancesInIdle(): boolean {
    return this.idle !== "relaxed";
  }

  get rowHalf(): number {
    return this.armReach;
  }

  dispose(shared: Weave): void {
    this.skinSeen.disposeWrapper();
    for (const group of [this.group, this.counted]) {
      group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        if (
          object.geometry !== shared.fine &&
          object.geometry !== shared.medium &&
          object.geometry !== shared.caster
        )
          object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      });
      group.removeFromParent();
    }
    this.gpuDynamics?.dispose();
    this.gpuDynamics = null;
    this.look.facePaint.dispose();
    this.nippleXformStub.dispose();
    this.surface.dispose();
    this.look.vulvaBed?.rows.dispose();
    for (const one of this.attached.splice(0)) one.dispose();
    this.liveAttached.length = 0;
    for (const strands of this.strands.splice(0)) strands.dispose();
    for (const strands of this.understudyStrands.splice(0)) strands.dispose();
  }
}
