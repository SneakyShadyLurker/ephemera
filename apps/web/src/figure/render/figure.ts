import {
  type FigureGesture,
  type FigureSpec,
  type FigureState,
  FRECKLE_ZONES,
  faceValues,
  type HairStroke,
  sideOf,
  skinDetails,
  TAN_LINES,
} from "@ephemera/core";
import * as THREE from "three/webgpu";
import { Acting, fitGestures } from "../body/acting.ts";
import { growBeard } from "../body/beard.ts";
import type { Lashes } from "../body/brows.ts";
import { Collider, type Grid } from "../body/collider.ts";
import type { DensePortrait } from "../body/dense.ts";
import type { EnsemblePart } from "../body/ensemble.ts";
import { fitEyes } from "../body/eyes.ts";
import { random } from "../body/face.ts";
import { gluteLayout } from "../body/glutes.ts";
import { type GroomedHair, prepareHair } from "../body/groom.ts";
import { type BodyModel, clamp, FACIAL_STRIDE, inRegion, mix, smooth } from "../body/model.ts";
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
import { Crown, underBand } from "../body/ornaments.ts";
import { type SkinSurfaceData, type Strands, skinSurfaceData } from "../body/plant.ts";
import { type EvaluatedPose, type PoseFrame, Poser } from "../body/pose.ts";
import {
  growMajoraPubic,
  growPubic,
  type MajoraStrands,
  type PubicStrands,
  pubicProfile,
  resnapMajoraPubic,
  resnapMonsPubic,
  type SnappedPubic,
  snapPubicToSurface,
} from "../body/pubic.ts";
import type { Work } from "../body/work.ts";
import { invertRigidMat4 } from "../sim/dynamic.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { nipplePhysicsParams } from "../sim/nipple.ts";
import { Wearables } from "./accessories.ts";
import { createMalePelvis, type PelvisRig } from "./anatomy.ts";
import { CLAY, clayMaterial, finishClay } from "./clay.ts";

import { earSite, facePaint } from "./complexion.ts";

import { type DynamicTopology, GpuDynamics, identityNippleXform } from "./dynamics.ts";
import { Eyes } from "./eyes.ts";
import { browMesh, eyeMesh, type Feature, mouthMesh, tearMesh, trackFeature } from "./face.ts";
import { fitFacialForm } from "./facial.ts";
import { bareFootMesh } from "./feet.ts";
import type { HairDynamics } from "./hair.ts";
import { Cosmetics } from "./makeup.ts";
import {
  anchorOnSurfaceWork,
  areolaMetric,
  chestMuscleOffset,
  createNipples,
  type NippleRig,
  nippleSideDimensions,
  type SurfaceAnchor,
} from "./nipples.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { type BoundsBox, rayBoxInterval } from "./orbit.ts";
import { type Hit, pick } from "./pick.ts";
import type { RayScene } from "./rays.ts";
import { type Gesture, Response } from "./response.ts";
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
import {
  bandOfRest,
  type MeshTier,
  personal,
  SKIN_BAND_COUNT,
  Surface,
  type Weave,
} from "./surface.ts";
import {
  type AttachedKind,
  type AttachedLiveTransform,
  type AttachedSeen,
  attachedMeshes,
  marks,
  type Seen,
  type SkinSeen,
  skinMeshes,
} from "./visible.ts";
import { createFemalePelvis, joinVulvaPoint, VULVA_UV_SCALE, vulvaBed } from "./vulva.ts";

const { storage, uniform, vertexIndex } = tsl;

const irisPigment = () => ({
  inner: uniform(new THREE.Vector3()),
  outer: uniform(new THREE.Vector3()),
});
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
  pubic: PubicStrands | null;
}

/** Computes tight local-space bounding boxes across horizontal height slabs of a posed body skin. */
function bodyBoundsBoxes(skin: Float32Array): BoundsBox[] {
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
function geometryBounds(geometry: THREE.BufferGeometry): BoundsBox {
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
  portrait?: DensePortrait,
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
      spec.hair.curl,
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

/** Damped 3D harmonic oscillator for pendulous pelvic inertia. */
interface Spring3 {
  p: THREE.Vector3;
  v: THREE.Vector3;
  prevAnchor: THREE.Vector3;
  prevVel: THREE.Vector3;
  primed: boolean;
}
const createSpring = (): Spring3 => ({
  p: new THREE.Vector3(),
  v: new THREE.Vector3(),
  prevAnchor: new THREE.Vector3(),
  prevVel: new THREE.Vector3(),
  primed: false,
});

/** Steps a damped 3D spring driven by anchor acceleration without mutating `anchor` (alias-safe). */
function stepSpring3(
  spring: Spring3,
  anchor: THREE.Vector3,
  dt: number,
  omega: number,
  zeta: number,
  gain: number,
  maxDisp: number,
  contact?: THREE.Vector3,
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
  // A unit load targets 70% of the available spring travel. Keep the
  // impulse in world space so the hand still pushes along the viewing ray
  // when the body is turned. Release leaves the existing velocity intact.
  if (contact) spring.v.addScaledVector(contact, dt * k * maxDisp * 0.7);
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
  private planted = 0;
  readonly faceFrame = { halfHeight: 0.18, halfWidth: 0.15 };
  private readonly chest = new THREE.Box3();
  private load?: ReturnType<typeof forwardLoad>;
  private currentSpec: FigureSpec;
  private jewels: Wearables | undefined;
  private standingPose?: EvaluatedPose;
  private styled: GroomedHair | null = null;
  get spec() {
    return this.currentSpec;
  }
  readonly clay: boolean;
  private readonly look: Look;
  private readonly surface: Surface;
  private readonly drive = {
    expression: uniform(new THREE.Vector3()),
    accents: uniform(new THREE.Vector4()),
    sides: uniform(new THREE.Vector2()),
  };
  private readonly irises = { left: irisPigment(), right: irisPigment() };
  private readonly dye: Dye = uniform(new THREE.Vector3());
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
  private meshTier: MeshTier = 0;
  private lastSurfBandMask = 0;
  private lastSurfTier: MeshTier = 0;
  readonly eyes = new Eyes();
  private readonly makeup = new Cosmetics();
  private hairDynamics: HairDynamics | null = null;
  private scalp?: HairMeshes;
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
  private leftFootSeen!: AttachedSeen;
  private rightFootSeen!: AttachedSeen;
  private pelvisSeen!: AttachedSeen;
  private readonly bareOnly: THREE.Mesh[] = [];
  private readonly toppedHide: THREE.Mesh[] = [];
  private monsPubicBase: PubicStrands | null = null;
  private monsPubicSnapped: SnappedPubic | null = null;
  private monsPubicMesh: HairMeshes | null = null;
  private majoraPubic: MajoraStrands | null = null;
  private majoraPubicMesh: HairMeshes | null = null;
  private bodyBoxes: readonly BoundsBox[] = [];
  private liveBoxes: readonly BoundsBox[] = [];
  private leftFootBox!: BoundsBox;
  private rightFootBox!: BoundsBox;
  private pelvisBox!: BoundsBox;
  private livePelvisBox!: BoundsBox;
  private nippleBox!: BoundsBox;
  private liveNippleBox!: BoundsBox;
  private readonly isTopped: boolean;
  private clothed: boolean;
  private state: FigureState;

  // Live motion & GPU soft-tissue state
  private readonly poser: Poser;
  private posePool: readonly [EvaluatedPose, EvaluatedPose] | null = null;
  private gpuDynamics: GpuDynamics | null = null;
  private readonly scratchEuler = new THREE.Euler();
  private readonly scratchInvToe = new Float32Array(16);
  private readonly scratchActiveOffsets: number[] = [];
  private readonly scratchSieves: (readonly [Sieve, THREE.Matrix4])[] = [];
  private readonly scratchLiveBands: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  }[] = Array.from({ length: 6 }, () => ({
    minX: 0,
    maxX: 0,
    minY: 0,
    maxY: 0,
    minZ: 0,
    maxZ: 0,
  }));
  private readonly liveBoxList: BoundsBox[] = [];
  private readonly standMats = new Map<number, THREE.Matrix4>();
  private readonly standInvMats = new Map<number, THREE.Matrix4>();
  private readonly seedPhase: number;
  private acting?: Acting;
  reducedMotion = false;
  private idle: IdleStyle = "relaxed";
  private part: EnsemblePart | undefined;
  private readonly jointIdx: Readonly<{
    hips: number;
    spine3: number;
    head: number;
    leftLeg: number;
    rightLeg: number;
    leftEye: number;
    rightEye: number;
    leftFoot: number;
    rightFoot: number;
    leftToe: number;
    rightToe: number;
  }>;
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
  private rebase = false;
  private delay = 0;
  private response: Response | undefined;

  /** A named section should hit even a single box braid when the tool
   * is narrower than the gap between the braid roots. */
  hairRoot(near: HairStroke["root"]): HairStroke["root"] | undefined {
    const sites = this.hairDynamics?.guides.sites;
    if (!sites?.length) return;
    let closest = 0,
      distance = Infinity;
    for (let i = 0; i < sites.length; i += 3) {
      const d =
        (sites[i]! - near[0]) ** 2 +
        (sites[i + 1]! - near[1]) ** 2 +
        (sites[i + 2]! - near[2]) ** 2;
      if (d < distance) {
        closest = i;
        distance = d;
      }
    }
    return [sites[closest]!, sites[closest + 1]!, sites[closest + 2]!];
  }

  hit(ray: THREE.Ray, styling = false): Promise<Hit | null> {
    if (!this.lastPose || !this.gpuDynamics) return Promise.resolve(null);
    const local = ray.clone();
    local.origin.sub(this.group.position);
    const { origin: p, direction: d } = local;
    const hair = this.hairDynamics?.guides;
    const guides = hair && (styling || !hair.pinned) ? hair : null;
    const intervals: (readonly [number, number])[] = [];
    this.clearanceIntervals(ray.origin.x, p.y, ray.origin.z, d.x, d.y, d.z, 0.24, intervals);
    if (!intervals.length) {
      // Wind or a stroke can take a long lock well outside the body.
      // Reuse the draw bounds, including the solver's maximum excursion.
      if (!guides) return Promise.resolve(null);
      const bounds = this.transformBounds(guides.bounds, this.headMount.shown.matrix);
      if (!rayBoxInterval(p.x, p.y, p.z, d.x, d.y, d.z, bounds, 0)) return Promise.resolve(null);
    }
    const mounted =
      !this.clothed && rayBoxInterval(p.x, p.y, p.z, d.x, d.y, d.z, this.livePelvisBox, 0)
        ? {
            mesh: this.pelvis.shown,
            // Pass the live matrix: pick() samples it synchronously before awaiting, and
            // Response reads it live across the entire hold as setMountMatrix updates it.
            matrix: this.pelvisMount.shown.matrix,
            joint: this.jointIdx.hips,
          }
        : undefined;
    // Snapshot the pooled pose buffers so subsequent simulation ticks cannot overwrite
    // the bone transforms while the async GPU skin readback is in flight.
    const poseSnapshot: EvaluatedPose = {
      dualQuats: this.lastPose.dualQuats.slice(),
      boneMatrices: this.lastPose.boneMatrices.slice(),
      worldJoints: this.lastPose.worldJoints.slice(),
      drivers: this.lastPose.drivers.slice(),
    };
    return pick(
      (buffer) => this.shared.renderer.getArrayBufferAsync(buffer),
      this.shared.model,
      poseSnapshot,
      this.surface.skinControl,
      guides,
      local,
      mounted,
      styling ? this.headMount.shown.matrix.clone() : undefined,
    );
  }

  gesture(cue: FigureGesture) {
    if (!this.response?.touching) this.acting?.play(cue);
  }

  touch(hit: Hit, hand: Gesture, reduced: boolean): void {
    if (!this.gpuDynamics) return;
    this.response ??= new Response(this.shared.model, this.spec.weight, reduced);
    this.response.take(hit, hand);
    hand.anchor.copy(hit.point).add(this.group.position);
  }

  private readonly shared: Shared;
  private readonly features: readonly Feature[];
  /** One of everything that is to grow on the body, too small to see (`rehearse`). */
  private readonly understudies: THREE.Object3D[] = [];

  /** Someone as described: skin that can be drawn for practice, and no body in it yet. */
  constructor(spec: FigureSpec, shared: Shared) {
    const { renderer, model, weave, scans, lashes, counting, clothed, state } = shared;
    this.shared = shared;
    this.currentSpec = spec;
    this.clay = shared.clay;
    this.recolour(spec);
    const traits = faceValues(spec);
    this.pupil = clamp(1 + 0.14 * traits.pupil - 0.0025 * (spec.age - 32), 0.58, 1.56);
    this.irisScale.value.set(clamp(1 + 0.047 * traits.irisSize, 0.86, 1.14), this.pupil);
    this.clothed = clothed;
    this.state = state;
    this.isTopped = spec.male <= 0.75;
    this.poser = new Poser(model);
    const isMalePelvis = spec.intimate.anatomy === "male";
    const root = uniform(vector(this.clay ? CLAY : (spec.naturalHair ?? spec.hair.root)));
    const next = random(spec.seed);
    // Draw the motion phase after the skin seed to preserve existing appearances.
    const seed = uniform(new THREE.Vector3(next() * 23, next() * 23, next() * 23));
    const leftAngle = next() * Math.PI * 2;
    this.seedPhase = next() * Math.PI * 2;
    const rightAngle = next() * Math.PI * 2;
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
    const seat = gluteLayout(buttSpec, spec);
    const fold = (side: 1 | -1) => {
      const { shape, ptosis, firmness, lowerFullness } = sideOf(breastSpec, side);
      const implant = shape === "augmented";
      const depth = 0.72 + 0.58 * ptosis + 0.32 * (lowerFullness - 0.8) + (implant ? 0.22 : 0);
      return uniform(new THREE.Vector3(ptosis, implant ? 1 : firmness, clamp(depth, 0.6, 1.65)));
    };
    const leftNip = sideOf(nipSpec, 1);
    const rightNip = sideOf(nipSpec, -1);
    const earMark = earSite(spec.faceMark, traits.beautyMark);
    const earScar = earSite(spec.faceScar, traits.scar);
    const sd = skinDetails(spec);
    const freckleZoneCode = Math.max(0, FRECKLE_ZONES.indexOf(sd.freckleZones));
    const tanLineCode = Math.max(0, TAN_LINES.indexOf(sd.tanLines));
    const pubProf = pubicProfile(spec.pubic, spec.intimate.anatomy);
    const look: Look = {
      atlas: shared.atlas,
      makeup: this.makeup,
      eyes: this.eyes,
      expression: this.drive.expression,
      eyelids: uniform(new THREE.Vector4()),
      cheeks: uniform(new THREE.Vector4()),
      mouth: uniform(new THREE.Vector4()),
      maturity: uniform(new THREE.Vector4()),
      finish: uniform(
        new THREE.Vector4(
          clamp(traits.skinGrain + sd.grain * 0.45, -2.5, 2.5),
          clamp(traits.sheen + sd.sheen * 0.6, -2.5, 2.5),
          traits.lines,
          traits.lipColour,
        ),
      ),
      lipContrast: uniform(traits.lipContrast),
      facePaint: facePaint(spec, traits),
      earMark: earMark && uniform(earMark),
      earScar: earScar && uniform(earScar),
      browArch: uniform(new THREE.Vector4(...lashes.arch)),
      browFullness: uniform(new THREE.Vector3(...lashes.fullness)),
      female: uniform(1 - spec.male),
      femalePelvis: uniform(isMalePelvis ? 0 : 1),
      ...(!isMalePelvis ? { vulvaBed: vulvaBed(this.pelvisMount.shown.matrix) } : {}),
      age: uniform(Math.min(1, Math.max(0, (spec.age - 20) / 60))),
      topped: uniform(this.isTopped ? 1 : 0),
      clothed: uniform(clothed ? 1 : 0),
      // Those that depend on the body are set by `embody`.
      muscle: uniform(0),
      nipples: uniform(new THREE.Vector4()),
      areolaLeft: uniform(new THREE.Vector4(1, 0, 0, 1)),
      areolaRight: uniform(new THREE.Vector4(1, 0, 0, 1)),
      bust: uniform(0),
      foldLeft: fold(1),
      foldRight: fold(-1),
      hipFrame: uniform(this.hipsMount.shown.matrix),
      gluteFold: uniform(new THREE.Vector4(seat.left.fold, seat.right.fold, seat.arc, seat.end)),
      gluteDetail: uniform(
        new THREE.Vector4(
          0.42 * seat.depth,
          buttSpec.dimples,
          0.0036 * buttSpec.hipDip * (0.5 + buttSpec.lift),
          1,
        ),
      ),
      reliefLeft: uniform(new THREE.Vector4()),
      reliefRight: uniform(new THREE.Vector4()),
      nippleLeft: uniform(new THREE.Vector4()),
      nippleRight: uniform(new THREE.Vector4()),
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
      skinDetailA: uniform(new THREE.Vector4(sd.moles, sd.sunExposure, sd.sheen, sd.grain)),
      skinDetailB: uniform(
        new THREE.Vector4(sd.vascularity, sd.stretchMarks, sd.blemishes, sd.bodyHair),
      ),
      skinDetailC: uniform(new THREE.Vector4(sd.cellulite, sd.scars, freckleZoneCode, tanLineCode)),
      pregnancy: uniform(clamp((spec.pregnancyWeeks ?? 0) / 36, 0, 1)),
      tone: uniform(spec.skin.tone),
      undertone: uniform(spec.skin.undertone),
      freckles: uniform(spec.skin.freckles),
      faceFreckles: uniform(spec.faceFreckles ?? spec.skin.freckles),
      tint: uniform(vector(spec.skin.tint ?? [1, 1, 1])),
      tinted: uniform(spec.skin.tint === null ? 0 : 1),
      hair: root,
      scalpColour: this.dye,
      scalp: uniform(0),
      hairline: uniform(new THREE.Vector4()),
      stubble: uniform(spec.beard === "stubble" ? 1 : spec.beard === "none" ? 0.05 : 0.45),
      pubicGeom: uniform(new THREE.Vector4(...pubProf.geom)),
      pubicLook: uniform(new THREE.Vector4(...pubProf.look)),
      pubicExtra: uniform(new THREE.Vector4(...pubProf.extra)),
      nippleTone: uniform(
        new THREE.Vector4(
          leftNip.pigmentShift,
          leftNip.roseShift,
          rightNip.pigmentShift,
          rightNip.roseShift,
        ),
      ),
      pelvisPigment: uniform(isMalePelvis ? penSpec.pigmentShift : vulvSpec.pigmentShift),
      nippleAngle: uniform(new THREE.Vector2(leftAngle, rightAngle)),
      seed,
    };
    this.look = look;
    const surface = new Surface(renderer, weave, model, look, this.clay);
    this.surface = surface;
    const skin = skinMeshes(
      weave,
      surface,
      counting?.numbers ?? null,
      this.clay ? clayMaterial : (site) => skinMaterial(look, scans, site),
    );
    this.skinSeen = skin;
    this.add(skin);
    const dark = new THREE.MeshBasicNodeMaterial();
    const caster = dark as unknown as Record<string, N>;
    caster.positionNode = storage(surface.position, "vec4")
      .toReadOnly()
      .element(vertexIndex.add(surface.currOffset)).xyz;
    this.cast(new THREE.Mesh(weave.caster, dark));

    const leftIris = { ...this.irises.left, seed, scale: this.irisScale };
    const rightIris = { ...this.irises.right, seed, scale: this.irisScale };
    const socket = {
      eyes: this.eyes,
      expression: look.expression,
      sides: this.drive.sides,
    };
    const leftEye = eyeMesh(model, leftIris, scans.iris, "left", lashes.lids[0]!, {
      ...socket,
      eyeToHead: this.leftEyeToHead,
    });
    const rightEye = eyeMesh(model, rightIris, scans.iris, "right", lashes.lids[1]!, {
      ...socket,
      eyeToHead: this.rightEyeToHead,
    });
    const brows = browMesh(
      lashes,
      spec.browColour ? uniform(vector(spec.browColour)) : root,
      shared.pixel,
      this.eyes,
      model,
      look.expression,
      this.drive.sides,
      this.makeup.mascara,
    );
    const mouth = mouthMesh(model, look.expression, spec);
    const rims = tearMesh(
      model,
      lashes.lids,
      this.eyes,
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
      trackFeature(mesh, this.eyes, look.expression, this.drive.sides);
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
        this.group.position,
        this.look,
        this.clay,
      );
  }

  /** Distinct surface compute passes owned by this figure (both fine and medium tiers). */
  surfacePasses(): THREE.ComputeNode[] {
    return this.surface.passes();
  }

  /** Read only on a stopped lab clock, between submission and the next pose. */
  readonly probe = import.meta.env.DEV
    ? () => ({
        model: this.shared.model,
        skin: this.surface.skinControl,
        kinematic: this.gpuDynamics!.kinSkinAttr,
        guides: this.hairDynamics?.guides,
        head: this.headMount.shown.matrix,
        hips: new THREE.Vector3().fromArray(this.lastPose!.worldJoints, 3 * this.jointIdx.hips),
        lids: [this.eyes.left.pose.value.x, this.eyes.right.pose.value.x],
        expression: this.drive.expression.value.toArray(),
      })
    : undefined;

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
      const hair = hairMeshes(this.shared.renderer, sample, this.look.hair, pixel, counting, {
        drive: this.drive,
      });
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
  embody({ shape, nippleAnchors, hair, beard, skull, pubic }: Build, portrait: boolean) {
    const { spec, look, clothed, state } = this;
    const { renderer, model, weave, dynamics, pixel, counting } = this.shared;
    const root = look.hair;
    // Biologically calibrated pubic melanin: light blond/red scalp hair reads ~1 shade deeper
    // in pubic hair while preserving authentic blond, ginger, auburn, brown, black, and silver tones.
    const scalpRoot = vector(spec.naturalHair ?? spec.hair.root);
    const scalpLuma = scalpRoot.x * 0.2126 + scalpRoot.y * 0.7152 + scalpRoot.z * 0.0722;
    const pubicDarken = mix(0.92, 0.76, smooth(0.18, 0.58, scalpLuma));
    const pubicTint = scalpRoot.multiplyScalar(pubicDarken).clampScalar(0.014, 0.62);
    for (const one of this.understudies) one.visible = false;
    this.body = shape;
    // Reserve a stride and the radius swept by the settled surface in a
    // turn. A projecting chest can travel farther than either shoulder.
    const { rig, skin, traits } = shape;
    let reach2 = 0;
    this.chest.makeEmpty();
    for (let i = 0; i < skin.length; i += 4) {
      reach2 = Math.max(reach2, skin[i]! ** 2 + skin[i + 2]! ** 2);
      if (traits[i + 2]! > 0) this.chest.expandByPoint(this.scratchVecC.fromArray(skin, i));
    }
    const radius = Math.sqrt(reach2);
    this.reach = Math.max(radius, 0.5 * rig.legLength);
    // Standing sweeps the fitted skin plus the weight shift and trailing
    // hand, without a stride. Keep a little air even on the loaded side.
    this.planted = radius + 0.08 * rig.legLength + 0.01;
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
    const target = rig.joints[3 * this.jointIdx.head + 1]! + HEAD_TARGET_RISE;
    this.faceFrame.halfHeight = clamp(
      Math.max((top - bottom) * 0.75, top - target + 0.04),
      0.164,
      0.19,
    );
    if (hair) {
      let crown = top;
      for (let i = 1; i < hair.locks.length; i += 4) crown = Math.max(crown, hair.locks[i]!);
      this.faceFrame.halfHeight = Math.max(
        this.faceFrame.halfHeight,
        Math.min(0.255, crown - target + 0.022),
      );
    }
    this.faceFrame.halfWidth = clamp(side + 0.055, 0.14, 0.16);
    this.load = forwardLoad(model, rig, spec.weight);
    // Keep the wider row fixed across travelling clips. At the bottom of the squat the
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
    this.acting = new Acting(fitGestures(model, this.poser, shape));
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
        const b = bandOfRest(tpl[v3]!, tpl[v3 + 1]!, tpl[v3 + 2]!);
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
        const cz =
          0.25 * (tpl[3 * v0 + 2]! + tpl[3 * v1 + 2]! + tpl[3 * v2 + 2]! + tpl[3 * v3 + 2]!);
        const touched =
          (1 << bandOfRest(cx, cy, cz)) |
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
    this.skinSeen.setMesh(0, null);
    this.meshTier = 0;
    this.lastSurfBandMask = 0;
    this.lastSurfTier = 0;
    const [left, right] = [shape.nippleLeft, shape.nippleRight];
    look.nipples.value.set(left[0], left[1], -right[0], right[1]);
    look.areolaLeft.value.set(...areolaMetric(nippleAnchors[0], spec, 1));
    look.areolaRight.value.set(...areolaMetric(nippleAnchors[1], spec, -1));
    look.bust.value = shape.bust;
    look.gluteDetail.value.w = clamp(
      Math.sqrt((shape.height / 168) * (shape.hips / 96)),
      0.85,
      1.15,
    );
    look.muscle.value = shape.composition.muscle;
    look.scalp.value =
      hair === null
        ? 0
        : spec.hair.style === "Fade" || spec.hair.style === "Taper fade"
          ? 0.065
          : spec.hair.sides < 0.008
            ? 0.32
            : 1;
    this.feel(state);
    // High-poly variable male or female external pelvic anatomy bound to `hips` (+ pendulum inertia for male).
    this.pelvis = look.vulvaBed
      ? createFemalePelvis(
          model,
          shape.skin,
          spec,
          state,
          PLACEHOLDER_MATERIAL,
          look.vulvaBed,
          this.clay,
        )
      : createMalePelvis(model, shape.skin, spec, state, PLACEHOLDER_MATERIAL);
    fitFacialForm(look, model, shape.skin, spec, portrait);
    this.surface.wear(renderer, shape);
    const livePasses: THREE.ComputeNode[] = [];
    const fit = fitEyes(model, shape.skin, this.shared.lashes, shape.rig.joints);
    this.eyes.fit(fit);
    for (const { wear } of this.features) wear(shape.skin, fit);

    // Precompute standing bone transforms, inverses, and real-time WebGPU XPBD soft-tissue dynamics engine.
    const standEval = this.poser.evaluate(
      shape.rig.joints,
      shape.rig.standingQuats,
      null,
      shape.rig.floorY,
      undefined,
      shape.rig.ground,
    );
    this.standingPose = standEval;
    this.standMats.clear();
    this.standInvMats.clear();
    for (let idx = 0; idx < model.jointNames.length; idx++) {
      this.standMats.set(idx, new THREE.Matrix4().fromArray(standEval.boneMatrices, 16 * idx));
      const inv = invertRigidMat4(standEval.boneMatrices, idx);
      this.standInvMats.set(idx, new THREE.Matrix4().fromArray(inv));
    }
    const headIdx = this.jointIdx.head;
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
      fit,
      this.eyes,
      [look.reliefLeft, look.reliefRight],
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
      atlasAngle.x,
    );
    this.rightNipple = createNipples(
      nippleAnchors,
      shape,
      spec,
      state,
      PLACEHOLDER_MATERIAL,
      -1,
      atlasAngle.y,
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
    const lToe = this.jointIdx.leftToe;
    const rToe = this.jointIdx.rightToe;
    if (lToe >= 0) this.leftToePivotZ.value = standEval.worldJoints[3 * lToe + 2]!;
    if (rToe >= 0) this.rightToePivotZ.value = standEval.worldJoints[3 * rToe + 2]!;
    this.leftFootSeen = addAttached(
      leftFoot.shown.geometry,
      leftFoot.caster,
      "foot",
      this.bareOnly,
      this.leftFootMount,
      { kind: "toe", mat: this.leftToeDelta, pivotZ: this.leftToePivotZ },
    );
    this.rightFootSeen = addAttached(
      rightFoot.shown.geometry,
      rightFoot.caster,
      "foot",
      this.bareOnly,
      this.rightFootMount,
      { kind: "toe", mat: this.rightToeDelta, pivotZ: this.rightToePivotZ },
    );
    this.leftFootBox = geometryBounds(leftFoot.shown.geometry);
    this.rightFootBox = geometryBounds(rightFoot.shown.geometry);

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

    // Marschner strand-based pubic hair: mons strands snap to the exact `joinVulva` body apron
    // on `hipsMount`; outer-majora & anterior commissure strands ride `pelvisMount` locked to `PelvicFrame`.
    if (pubic !== null && !this.clay) {
      const subpixelMinKeep =
        spec.pubic === "regrowth" ? 0.14 : spec.pubic === "full" ? 0.32 : 0.24;
      const bed = this.look.vulvaBed;
      const mons = bed
        ? snapPubicToSurface(pubic, (rx, ry, rz, px, py, pz, out) =>
            joinVulvaPoint(bed, rx, ry, rz, px, py, pz, out),
          )
        : pubic;
      if (mons !== null) {
        const strands = hairMeshes(renderer, mons, uniform(pubicTint), pixel, counting, {
          subpixelMinKeep,
        });
        addHair(strands, this.hipsMount);
        this.bareHair.push(strands);
        strands.setEnabled(!clothed);
        if (bed && "activeCount" in mons) {
          this.monsPubicBase = pubic;
          this.monsPubicSnapped = mons;
          this.monsPubicMesh = strands;
        }
      }
      if (this.pelvis.tissue !== undefined) {
        const majora = growMajoraPubic(
          this.pelvis.shown.geometry,
          spec.pubic,
          spec.seed,
          VULVA_UV_SCALE,
          spec.hair.curl,
        );
        if (majora !== null) {
          const majoraStrands = hairMeshes(renderer, majora, uniform(pubicTint), pixel, counting, {
            subpixelMinKeep,
          });
          addHair(majoraStrands, this.pelvisMount);
          this.bareHair.push(majoraStrands);
          majoraStrands.setEnabled(!clothed);
          this.majoraPubic = majora;
          this.majoraPubicMesh = majoraStrands;
        }
      }
    }
    for (const mesh of this.bareOnly) mesh.visible = !clothed;

    let scalp: HairMeshes | undefined;
    if (hair !== null) {
      const fitted = this.fitScalp(spec, hair);
      this.wearScalp(fitted);
      livePasses.push(...fitted.passes);
      scalp = fitted.meshes;
    } else this.fitAccessories();
    if (beard !== null)
      addHair(
        hairMeshes(renderer, beard, root, pixel, counting, {
          drive: this.drive,
          skull,
        }),
        this.headMount,
      );
    return { passes: livePasses, scalp };
  }

  private fitAccessories() {
    this.jewels?.release();
    this.jewels = undefined;
    const pieces = this.spec.accessories;
    if (!this.standingPose || (!pieces && !this.styled?.bands.length)) return;
    const { model, lashes } = this.shared;
    this.jewels = new Wearables(
      model,
      this.clothed ? this.shape.clothedSkin : this.shape.skin,
      this.standingPose,
      lashes,
      this.styled,
      pieces ?? {},
      this.clay,
    );
    this.group.add(this.jewels.root);
    if (this.lastPose) this.jewels.move(this.lastPose, 0, true);
  }

  /** A swatch changes only pigment. Keep the same eyes, pose and moving strands. */
  recolour(spec: FigureSpec, styled?: GroomedHair) {
    const fit =
      styled || JSON.stringify(this.currentSpec.accessories) !== JSON.stringify(spec.accessories);
    this.currentSpec = spec;
    if (styled) this.styled = styled;
    if (fit) this.fitAccessories();
    for (const side of ["left", "right"] as const) {
      const iris = side === "right" && spec.eyes.right ? spec.eyes.right : spec.eyes;
      this.irises[side].inner.value.set(...iris.inner);
      this.irises[side].outer.value.set(...iris.outer);
    }
    this.makeup.set(spec.makeup);
    const natural = spec.naturalHair ?? spec.hair.root;
    this.hairDynamics?.recolour(spec.hair, natural, this.clay ? CLAY : undefined);
    this.dye.value.set(...(this.clay ? CLAY : spec.hair.dye?.regrowth ? natural : spec.hair.root));
  }

  /** Build a replacement independently. Until compilation succeeds the
   * current scalp remains attached, with its own solver and output. */
  fitScalp(spec: FigureSpec, hair: GroomedHair) {
    const { renderer, pixel, counting } = this.shared;
    const band = spec.accessories?.Headband;
    const styled = band
      ? underBand(hair, new Crown(this.shared.model, this.shape.skin, hair).centre, band)
      : hair;
    const { meshes, dynamics } = scalpMeshes(
      renderer,
      styled,
      spec.hair,
      this.surface,
      this.dye,
      pixel,
      counting,
    );
    const passes = [...dynamics.passes, ...(meshes.sieve?.passes ?? []), ...meshes.shelter.passes];
    return { spec, styled, meshes, dynamics, passes };
  }

  wearScalp({ spec, styled, meshes, dynamics }: ReturnType<Figure["fitScalp"]>) {
    const prior = this.scalp;
    if (prior) {
      this.strands.splice(this.strands.indexOf(prior), 1);
      const pair = this.pairs.indexOf(prior);
      if (pair >= 0) this.pairs.splice(pair, 1);
      this.releaseScalp(prior);
      // A paused or quarter-speed clock may present before the next
      // motion tick. Seed the new guides at the current pose in that case.
      if (this.lastPose && this.activeMotion) {
        this.pendingDisplay = {
          pose: this.lastPose,
          clampedDt: 0,
          discontinuous: true,
          time: this.lastMotionTime,
          motion: this.activeMotion === "relaxedIdle" ? "idle" : this.activeMotion,
        };
      }
    }
    this.look.hairline.value.set(...styled.scalp);
    this.scalp = meshes;
    this.hairDynamics = dynamics;
    this.recolour(spec, styled);
    this.add(meshes, this.headMount);
    this.cast(meshes.caster, this.headMount);
    this.strands.push(meshes);
  }

  releaseScalp(meshes: HairMeshes) {
    for (const mesh of [meshes.shown, ...meshes.counted, meshes.caster]) {
      mesh.removeFromParent();
      mesh.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          (object.material as THREE.Material).dispose();
        }
      });
    }
    meshes.dispose();
  }

  /** Dispatches initial GPU mottle compute passes for live attached anatomy after async compilation. */
  syncAttached(renderer: THREE.WebGPURenderer): void {
    for (const seen of this.liveAttached) seen.dispatch(renderer);
    // The stand-ins have had their shaders compiled, and never need what they would calculate in.
    for (const { shelter } of this.understudyStrands) shelter.forget();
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
    const jointNames = this.shared.model.jointNames;
    const count = jointNames.length;
    const loY: readonly number[] = [-0.1, 0.35, 0.72, 1.08, 1.45];
    const hiY: readonly number[] = [0.35, 0.72, 1.08, 1.45, 2.5];
    const pool = this.scratchLiveBands;
    for (let b = 0; b < 5; b++) {
      const box = pool[b]!;
      box.minX = Infinity;
      box.maxX = -Infinity;
      box.minY = Infinity;
      box.maxY = -Infinity;
      box.minZ = Infinity;
      box.maxZ = -Infinity;
    }
    for (let j = 0; j < count; j++) {
      const x = wj[3 * j]!;
      const y = wj[3 * j + 1]!;
      const z = wj[3 * j + 2]!;
      const name = jointNames[j]!;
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
      for (let b = 0; b < 5; b++) {
        if (y + pad >= loY[b]! && y - pad <= hiY[b]!) {
          const box = pool[b]!;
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
    const dSpine3 = this.deltaBone(pose, this.jointIdx.spine3, this.scratchMatA);
    const out = this.liveBoxList;
    out.length = 0;
    for (let b = 0; b < 5; b++) {
      const box = pool[b]!;
      if (Number.isFinite(box.minX)) out.push(box);
    }
    // Joint padding alone misses the free surface when zooming or
    // placing the near plane. Follow the ribs without a GPU readback.
    if (!this.chest.isEmpty()) {
      const c = this.transformBounds(this.chest, dSpine3);
      const slot = pool[5]!;
      slot.minX = c.minX;
      slot.maxX = c.maxX;
      slot.minY = c.minY;
      slot.maxY = c.maxY;
      slot.minZ = c.minZ;
      slot.maxZ = c.maxZ;
      out.push(slot);
    }
    this.liveBoxes = out;
    this.liveNippleBox = this.transformBounds(this.nippleBox, dSpine3);
  }

  /** Live world-space face target for Face preset camera tracking during motion. */
  liveHeadPoint(): THREE.Vector3 {
    return this.scratchVecA.copy(this.liveHead).add(this.group.position);
  }

  liveTrunkPoint(): THREE.Vector3 {
    const p = new THREE.Vector3();
    if (this.lastPose) p.fromArray(this.lastPose.worldJoints, 3 * this.jointIdx.spine3);
    return p.add(this.group.position);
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
    const footLiveInv = invertRigidMat4(pose.boneMatrices, footJoint, this.scratchInvToe);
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
    batch?: THREE.ComputeNode[],
  ): void {
    const { body, gpuDynamics } = this;
    if (body === null || gpuDynamics === null) return;
    const display = phase === "display";
    const clampedDt = Math.min(1 / 30, Math.max(1 / 240, dt));
    const elapsed = phase === "rebase" || time === this.lastMotionTime ? 0 : dt;
    const restarted = this.activeMotion !== playback || time < this.lastMotionTime;
    const discontinuous =
      phase === "rebase" ||
      restarted ||
      this.rebase ||
      Math.abs(time - this.lastMotionTime - clampedDt) > 0.015;
    this.rebase = false;
    this.activeMotion = playback;
    this.lastMotionTime = time;

    const motion = playback === "relaxedIdle" ? "idle" : playback;
    const style = playback === "relaxedIdle" ? "relaxed" : this.idle;
    // A surface or view change resets solver history, not the pose clock.
    if (restarted) this.delay = 0;
    if (discontinuous) {
      this.response?.cancel();
      this.response = undefined;
    }
    if (this.response && this.lastPose) {
      this.response.step(this.lastPose, clampedDt);
      this.hairDynamics?.comb(this.response.combing, this.response.brush);
      if (this.response.done) this.response = undefined;
    } else if (discontinuous) this.hairDynamics?.comb(null);
    // Keep an independent phase per person. Gently rejoin ensemble timing
    // after release without skipping a single frame of the authored motion.
    if (this.response) this.delay += clampedDt * this.response.slowing;
    else if (this.part && this.delay) this.delay -= clampedDt * Math.min(0.16, this.delay);
    const localTime = time - this.delay;
    const authored = sampleMotion(
      motion,
      localTime,
      this.seedPhase,
      body.rig.legLength,
      style,
      this.load,
      playback === "idle" || playback === "standing" ? this.part : undefined,
      heading,
      time,
    );
    const sampled =
      this.acting?.layer(
        authored,
        motion,
        localTime,
        elapsed,
        this.seedPhase,
        this.spec.bearing,
        this.reducedMotion || playback === "relaxedIdle",
        this.response,
      ) ?? authored;
    const frame =
      this.response && this.lastPose
        ? this.response.apply(sampled, this.lastPose, heading, clampedDt)
        : sampled;
    const action = faceAt(motion, time, this.seedPhase, frame);
    this.drive.expression.value.set(...action.expression);
    this.drive.accents.value.set(...action.accents);
    this.drive.sides.value.set(...action.sides);
    this.irisScale.value.y = this.pupil * action.pupil;
    const makePose = (): EvaluatedPose => ({
      dualQuats: new Float32Array(8 * 88),
      boneMatrices: new Float32Array(16 * this.shared.model.jointNames.length),
      worldJoints: new Float32Array(3 * this.shared.model.jointNames.length),
      drivers: new Float32Array(16),
    });
    if (this.posePool === null) this.posePool = [makePose(), makePose()];
    const nextBuf = this.lastPose === this.posePool[0] ? this.posePool[1] : this.posePool[0];
    const poseOf = (current: PoseFrame) =>
      this.poser.evaluate(
        body.rig.joints,
        body.rig.standingQuats,
        current,
        body.rig.floorY,
        this.response ? undefined : nextBuf,
        body.rig.ground,
      );
    const current = { ...frame, blink: action.blink, heading };
    const pose = this.response ? this.response.resolve(current, body.rig, poseOf) : poseOf(current);

    this.eyes.advance(
      action.blink,
      current.gazePitch,
      this.deltaBone(pose, this.jointIdx.head, this.scratchMatA),
      elapsed,
    );
    this.eyes.emote(this.drive);

    // 1. Run GPU DQS + correctives + adaptive XPBD soft tissue + strain + GPU nipple frames (rebasing cleanly on discontinuities).
    if (discontinuous) {
      this.pelvisSpring.primed = false;
      this.pelvisSpring.p.set(0, 0, 0);
      this.pelvisSpring.v.set(0, 0, 0);
    }
    gpuDynamics.step(
      renderer,
      pose,
      clampedDt,
      discontinuous,
      display,
      this.response?.skinLoad,
      batch,
    );
    this.jewels?.move(pose, elapsed, discontinuous);
    const dHips = this.deltaBone(pose, this.jointIdx.hips, this.scratchMatHips);
    const tissue = this.pelvis.tissue;
    const contact = this.response?.mountForce;
    if (tissue) {
      const left = this.deltaBone(pose, this.jointIdx.leftLeg, this.scratchMatA);
      const right = this.deltaBone(pose, this.jointIdx.rightLeg, this.scratchMatC);
      // Use the same fitted base that was submitted with the skin pass.
      const base = gpuDynamics.pelvicFrame!.delta;
      tissue.step(
        base,
        left,
        right,
        clampedDt,
        discontinuous,
        this.look.cold.value + this.look.arousal.value,
        contact,
      );
      setMountMatrix(this.pelvisMount, this.scratchMatA.multiplyMatrices(base, tissue.local));
      this.look.vulvaBed?.inverse.value.copy(this.pelvisMount.shown.matrix).invert();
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
        this.deltaBone(pose, this.jointIdx.spine3, this.scratchMatA),
        body.rig.joints[3 * this.jointIdx.head + 1]! - body.rig.floorY,
        windAt(motion, time),
        clampedDt,
        discontinuous,
        false,
      );
    }

    if (display || phase === "rebase") {
      // Transform rigid skeletal mounts (`ΔM = M_live * M_stand⁻¹`) and distal bare toe articulation.
      const { head, leftEye, rightEye, leftFoot, rightFoot, leftToe, rightToe } = this.jointIdx;
      const dHead = this.deltaBone(pose, head, this.scratchMatA);
      setMountMatrix(this.headMount, dHead);
      setMountMatrix(this.leftEyeMount, this.deltaBone(pose, leftEye, this.scratchMatA));
      setMountMatrix(this.rightEyeMount, this.deltaBone(pose, rightEye, this.scratchMatA));
      const headInverse = this.scratchMatC.copy(this.headMount.shown.matrix).invert();
      this.leftEyeToHead.value.multiplyMatrices(headInverse, this.leftEyeMount.shown.matrix);
      this.rightEyeToHead.value.multiplyMatrices(headInverse, this.rightEyeMount.shown.matrix);
      setMountMatrix(this.hipsMount, dHips);
      setMountMatrix(this.leftFootMount, this.deltaBone(pose, leftFoot, this.scratchMatA));
      setMountMatrix(this.rightFootMount, this.deltaBone(pose, rightFoot, this.scratchMatA));
      this.computeLocalToeDelta(pose, leftFoot, leftToe, this.leftToeDelta.value);
      this.computeLocalToeDelta(pose, rightFoot, rightToe, this.rightToeDelta.value);

      // Track live head center (slightly forward of head joint toward face) for Face preset camera tracking.
      if (head >= 0) {
        this.liveHead.set(
          pose.worldJoints[3 * head]!,
          pose.worldJoints[3 * head + 1]! + HEAD_TARGET_RISE,
          pose.worldJoints[3 * head + 2]!,
        );
      }
    }

    // 4. Male pendulous pelvic secondary inertia (subtle authentic sway on relaxed/cold male anatomy).
    if (
      this.spec.intimate.anatomy === "male" &&
      (this.state === "relaxed" || this.state === "cold")
    ) {
      // The attachment travels around the turn axis. Integrate its inertia in
      // world space, then resolve the swing along the moving hip's local axes.
      const pivot = this.scratchVecC.copy(this.pelvisPivot).applyMatrix4(dHips);
      const sway = stepSpring3(this.pelvisSpring, pivot, clampedDt, 16, 0.34, 0.08, 0.018, contact);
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
        .multiply(this.scratchMatC.makeRotationFromEuler(this.scratchEuler.set(pitch, 0, roll)))
        .multiply(
          this.scratchMatA.makeTranslation(
            -this.pelvisPivot.x,
            -this.pelvisPivot.y,
            -this.pelvisPivot.z,
          ),
        );
      this.scratchMatA.multiplyMatrices(dHips, pMat);
      setMountMatrix(this.pelvisMount, this.scratchMatA);
    } else if (!tissue && (contact || this.pelvisSpring.primed)) {
      // A stiff mount yields only a few millimetres and has no free swing.
      const pivot = this.scratchVecC.copy(this.pelvisPivot).applyMatrix4(dHips);
      const shift = stepSpring3(this.pelvisSpring, pivot, clampedDt, 32, 0.58, 0, 0.005, contact);
      setMountMatrix(this.pelvisMount, this.scratchMatA.makeTranslation(shift).multiply(dHips));
    } else if (!tissue) {
      setMountMatrix(this.pelvisMount, dHips);
    }

    if (display) {
      this.response?.track(pose, this.group.position);
      this.liveJoints = pose.worldJoints;
    }
    if (display || phase === "rebase") {
      this.refreshLiveBounds(pose);
      this.group.updateMatrixWorld(true);
      this.counted.updateMatrixWorld(true);
    }
  }

  /**
   * Selects the three-tier conforming mesh LOD (L6 with 15-band frustum culling on close-ups,
   * L3 at high-DPI full-body solo distances, L2 for wide groups and lower-DPI views) and
   * executes deferred `Surface` and `HairDynamics` updates against the exact current-frame
   * frustum. Returns true if TAA history must reset.
   */
  publishDisplay(
    renderer: THREE.WebGPURenderer,
    camera: THREE.PerspectiveCamera,
    frustum: THREE.Frustum,
    pixel: number,
    reset: boolean,
    batch?: THREE.ComputeNode[],
  ): boolean {
    const { body, lastPose } = this;
    if (body === null || lastPose === null) return false;
    const { weave, counting } = this.shared;
    const offset = this.group.position;
    const boxes = this.motionActive ? this.liveBoxes : this.bodyBoxes;
    let minDistSq = Infinity;
    const cx = camera.position.x - offset.x;
    const cy = camera.position.y;
    const cz = camera.position.z - offset.z;
    for (const box of boxes) {
      const dx = Math.max(box.minX - cx, 0, cx - box.maxX);
      const dy = Math.max(box.minY - cy, 0, cy - box.maxY);
      const dz = Math.max(box.minZ - cz, 0, cz - box.maxZ);
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < minDistSq) minDistSq = d2;
    }
    const minDist = Number.isFinite(minDistSq) ? Math.sqrt(minDistSq) : 0;
    const mmPerPx = minDist * pixel;
    const canMid = weave.mid !== null && counting !== null;
    const canMedium = weave.medium !== null && counting !== null;
    // Three-tier mesh hysteresis:
    // - Tier 0 (Fine L6, 5.03M tris + 15-band culling): all close-ups (< 0.90 mm/px, back at < 0.80 mm/px).
    // - Tier 1 (Mid L3, 2.41M tris): high-DPI full-body solo views (0.90..1.85 mm/px, back at < 1.70 mm/px).
    // - Tier 2 (Coarse L2, 1.02M tris): wide group & lower-DPI views (>= 1.85 mm/px, back at < 1.70 mm/px).
    let nextTier: MeshTier = this.meshTier;
    if (canMedium && (nextTier === 2 ? mmPerPx >= 0.0017 : mmPerPx >= 0.00185)) {
      nextTier = 2;
    } else if (canMid && (nextTier >= 1 ? mmPerPx >= 0.0008 : mmPerPx >= 0.0009)) {
      nextTier = 1;
    } else {
      nextTier = 0;
    }
    const tierChanged = nextTier !== this.meshTier;
    this.meshTier = nextTier;

    let visReqMask = 0xffff;
    let surfBandMask = 0xffff;
    if (nextTier !== 0) {
      this.skinSeen.setMesh(nextTier, null);
    } else if (
      counting !== null &&
      weave.canBandCull &&
      weave.bands !== null &&
      this.bandJointBoxes.length === SKIN_BAND_COUNT
    ) {
      this.bandDeltaReady.fill(0);
      visReqMask = 0x8000;
      surfBandMask = 0x8000;
      const activeOffsets = this.scratchActiveOffsets;
      activeOffsets.length = 0;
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
        union.translate(offset);
        // Conservative padding: rigid limbs/head/upper-chest need 2.5 cm (4 cm surf lookahead),
        // soft breasts/pelvis need 4.5 cm (6 cm surf); mid/lower chest bands keep enough upward
        // clearance for breathing, emboss lift, and vertical breast rebound (and lift caps during grabs).
        const isSoftBand = b >= 5 && b <= 8;
        const grabbing = this.response !== undefined;
        const visPad = isSoftBand ? 0.045 : 0.025;
        const surfPad = isSoftBand ? 0.06 : 0.04;
        this.scratchBox.copy(union).expandByScalar(visPad);
        if (!grabbing) {
          if (b === 4 || b === 12 || b === 14) this.scratchBox.max.y = union.max.y + 0.015;
          else if (b === 5) this.scratchBox.max.y = union.max.y + 0.035;
        }
        if (frustum.intersectsBox(this.scratchBox)) {
          visReqMask |= band.adjMask;
          activeOffsets.push(b * 20);
          surfBandMask |= band.adjMask;
        } else if ((surfBandMask & (1 << b)) === 0) {
          this.scratchBox.copy(union).expandByScalar(surfPad);
          if (!grabbing) {
            if (b === 4 || b === 12 || b === 14) this.scratchBox.max.y = union.max.y + 0.025;
            else if (b === 5) this.scratchBox.max.y = union.max.y + 0.05;
          }
          if (frustum.intersectsBox(this.scratchBox)) {
            surfBandMask |= band.adjMask;
          }
        }
      }
      if (reset || tierChanged) surfBandMask = 0xffff;
      this.skinSeen.setMesh(0, activeOffsets);
    } else {
      this.skinSeen.setMesh(0, null);
    }

    // Frustum-cull off-screen attached organs (pelvis, feet, nipples) from visibility & shading
    // passes without touching shadow casters, saving >500k off-screen triangles on close-ups.
    const setAttachedVisible = (seen: AttachedSeen, visible: boolean) => {
      seen.shown.visible = visible;
      for (let i = 0; i < seen.counted.length; i++) seen.counted[i]!.visible = visible;
    };
    const boxInFrustum = (box: BoundsBox, worldMat: THREE.Matrix4, pad: number): boolean => {
      this.scratchBox.min.set(box.minX, box.minY, box.minZ);
      this.scratchBox.max.set(box.maxX, box.maxY, box.maxZ);
      this.scratchBox.applyMatrix4(worldMat).expandByScalar(pad);
      return frustum.intersectsBox(this.scratchBox);
    };
    if (!this.clothed) {
      setAttachedVisible(
        this.pelvisSeen,
        boxInFrustum(this.pelvisBox, this.pelvisMount.shown.matrixWorld, 0.06),
      );
      setAttachedVisible(
        this.leftFootSeen,
        boxInFrustum(this.leftFootBox, this.leftFootMount.shown.matrixWorld, 0.05),
      );
      setAttachedVisible(
        this.rightFootSeen,
        boxInFrustum(this.rightFootBox, this.rightFootMount.shown.matrixWorld, 0.05),
      );
    }
    if (!(this.clothed && this.isTopped)) {
      const dChest = this.deltaBone(lastPose, this.jointIdx.spine3, this.scratchMatA);
      const extra = this.response !== undefined ? 0.08 : 0;
      this.scratchBox.min.set(this.nippleBox.minX, this.nippleBox.minY, this.nippleBox.minZ);
      this.scratchBox.max.set(this.nippleBox.maxX, this.nippleBox.maxY, this.nippleBox.maxZ);
      this.scratchBox.applyMatrix4(dChest).translate(offset);
      this.scratchBox.min.x -= 0.12 + extra;
      this.scratchBox.max.x += 0.12 + extra;
      this.scratchBox.min.y -= 0.18 + extra;
      this.scratchBox.max.y += 0.08 + extra;
      this.scratchBox.min.z -= 0.12 + extra;
      this.scratchBox.max.z += 0.12 + extra;
      const nipVis = frustum.intersectsBox(this.scratchBox);
      setAttachedVisible(this.leftNippleSeen, nipVis);
      setAttachedVisible(this.rightNippleSeen, nipVis);
    }

    const uncovered = nextTier === 0 && (visReqMask & ~this.lastSurfBandMask) !== 0;
    const pending = this.pendingDisplay;
    this.pendingDisplay = null;
    if (pending !== null) {
      // Suppress hair contact travel only on bands whose surface representation (or 1-ring)
      // changed between the previous and current displayed poses.
      const tierDiff = this.lastSurfTier !== nextTier;
      const prevEff = this.lastSurfTier !== 0 ? 0 : this.lastSurfBandMask & 0x7fff;
      const nextEff = nextTier !== 0 ? 0 : surfBandMask & 0x7fff;
      const diff = prevEff ^ nextEff;
      let changedBandMask = tierDiff ? 0xffff : 0;
      if (!tierDiff && diff !== 0) {
        if (weave.bands !== null) {
          for (let b = 0; b < SKIN_BAND_COUNT; b++) {
            if ((diff & weave.bands[b]!.adjMask) !== 0) changedBandMask |= 1 << b;
          }
        } else {
          changedBandMask = 0xffff;
        }
      }
      this.surface.update(renderer, this.clothed, nextTier, surfBandMask, true, batch);
      this.hairDynamics?.update(
        renderer,
        this.headMount.shown.matrix,
        this.deltaBone(pending.pose, this.jointIdx.spine3, this.scratchMatA),
        body.rig.joints[3 * this.jointIdx.head + 1]! - body.rig.floorY,
        windAt(pending.motion, pending.time),
        pending.clampedDt,
        pending.discontinuous,
        true,
        changedBandMask,
        batch,
      );
      for (const { shelter } of this.strands) shelter.settle(renderer, batch);
      this.lastSurfBandMask = nextTier !== 0 ? 0x8000 : surfBandMask;
      this.lastSurfTier = nextTier;
    } else if (tierChanged || uncovered) {
      this.surface.update(renderer, this.clothed, nextTier, surfBandMask, false, batch);
      this.lastSurfBandMask = nextTier !== 0 ? 0x8000 : surfBandMask;
      this.lastSurfTier = nextTier;
    }
    return tierChanged || uncovered;
  }

  /** Puts the figure in the row; its skin and hairs mark their pixels with numbers from `mark` on, and the next free one is returned. */
  stand(x: number, z: number, mark: number, part?: EnsemblePart): number {
    // A row change can put the same rig in a different pose on the very
    // next tick. Never carry the velocity of that cut into the solver.
    const prior = this.part;
    if (
      (this.activeMotion === "idle" || this.activeMotion === "standing") &&
      (prior?.index !== part?.index ||
        prior?.dancer !== part?.dancer ||
        prior?.depthAngle !== part?.depthAngle ||
        prior?.previous !== part?.previous ||
        prior?.next !== part?.next)
    )
      this.rebase = true;
    this.part = part;
    for (const group of [this.group, this.counted]) {
      group.position.set(x, 0, z);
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
    const out = this.scratchSieves;
    out.length = 0;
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
    return this.activeMotion !== motion || this.rebase;
  }

  set visible(visible: boolean) {
    this.group.visible = visible;
    this.counted.visible = visible;
    if (!visible) {
      this.response?.cancel();
      this.rebase = true;
    }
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
      if (this.spec.accessories?.Neck) this.fitAccessories();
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
      // The next ray must use the current shape's bounds.
      this.pelvis.shown.geometry.boundingSphere = null;
      this.leftNippleSeen.sync(renderer);
      this.rightNippleSeen.sync(renderer);
      this.pelvisSeen.sync(renderer);
      const bed = this.look.vulvaBed;
      if (bed && this.monsPubicBase && this.monsPubicSnapped && this.monsPubicMesh) {
        resnapMonsPubic(this.monsPubicBase, this.monsPubicSnapped, (rx, ry, rz, px, py, pz, out) =>
          joinVulvaPoint(bed, rx, ry, rz, px, py, pz, out),
        );
        this.monsPubicMesh.updatePositions?.();
      }
      if (this.majoraPubic && this.majoraPubicMesh) {
        resnapMajoraPubic(this.majoraPubic, this.pelvis.shown.geometry);
        this.majoraPubicMesh.updatePositions?.();
      }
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
      if (this.motionActive) {
        this.livePelvisBox = this.transformBounds(this.pelvisBox, this.pelvisMount.shown.matrix);
      }
    }
    this.surface.redress(renderer);
    this.rebase = true;
  }

  /** Sets what the skin shows of a physiological state. */
  private feel(state: FigureState): void {
    const { look, spec, shape } = this;
    for (const side of [1, -1] as const) {
      const { metrics, effAreolaR, collarRadius, collarLift } = nippleSideDimensions(
        spec,
        shape.bust,
        shape.areolaRadius,
        state,
        side,
      );
      const nip = sideOf(spec.intimate.nipples, side);
      const relief = side > 0 ? look.reliefLeft : look.reliefRight;
      const props = side > 0 ? look.nippleLeft : look.nippleRight;
      relief.value.set(effAreolaR, metrics.areolaDomeLift, metrics.invertDip, collarLift);
      props.value.set(nip.borderSoftness, nip.texture, nip.montgomery, collarRadius);
      look.cold.value = metrics.cold;
      look.arousal.value = metrics.arousal;
    }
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
    const lz = oz - this.group.position.z;
    const push = (box: BoundsBox) => {
      const iv = rayBoxInterval(lx, oy, lz, dx, dy, dz, box, margin);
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
    const lx = x - this.group.position.x;
    const lz = z - this.group.position.z;
    const boxes = this.motionActive ? this.liveBoxes : this.bodyBoxes;
    let best = Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]!;
      const dx = Math.max(box.minX - lx, 0, lx - box.maxX);
      const dy = Math.max(box.minY - y, 0, y - box.maxY);
      const dz = Math.max(box.minZ - lz, 0, lz - box.maxZ);
      const d = Math.hypot(dx, dy, dz);
      if (d < best) best = d;
    }
    return best;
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

  get standingHalf(): number {
    return this.planted;
  }

  dispose(shared: Weave): void {
    this.skinSeen.disposeWrapper();
    for (const group of [this.group, this.counted]) {
      group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        if (
          object.geometry !== shared.fine &&
          object.geometry !== shared.mid &&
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
    this.monsPubicBase = null;
    this.monsPubicSnapped = null;
    this.monsPubicMesh = null;
    this.majoraPubic = null;
    this.majoraPubicMesh = null;
  }
}
