import { DEFAULT_BUTT, DEFAULT_PROPORTIONS, FIGURE_RANGE, sideOf } from "@ephemera/core";
import { Anatomy, breastLandmark, breasts, FLAT_LANDMARK, type Mound } from "../body/anatomy.ts";
import { type DensePortrait, prepareDense } from "../body/dense.ts";
import { Faces, normal, random } from "../body/face.ts";
import {
  type BodyOutline,
  Fitter,
  type OutlineRow,
  outlineRows,
  type Targets,
} from "../body/fit.ts";
import { sculptButtocks } from "../body/glutes.ts";
import {
  type BodyModel,
  clamp,
  edgesOf,
  headFade,
  LIDS,
  long,
  mix,
  smooth,
  volume,
} from "../body/model.ts";
import {
  bodyVolume,
  type Composition,
  compose,
  frameTargets,
  type Person,
  pelvisConfidence,
} from "../body/person.ts";
import { fitPortrait } from "../body/portrait.ts";
import { Poser, type Quat } from "../body/pose.ts";
import { referenceRows } from "../body/sections.ts";
import type { Work } from "../body/work.ts";
import {
  contactField,
  contactSlope,
  EMPTY_HEIGHT,
  type HeightField,
  REFERENCE_ARM_RADIUS,
  resolveArmSkin,
  settleSkin,
  standingArms,
} from "./contact.ts";
import {
  balanceBreasts,
  buildDynamicRigData,
  coloredCageOf,
  type DynamicRigData,
  MIN_LAYER_GAP,
} from "./dynamic.ts";
import { passiveMaterial, regionalMaterial } from "./material.ts";
import { LAYERS, Tissue } from "./tissue.ts";

/** How often cloth is pulled straight, each time as far as its neighbours reach. */
const PULLS = 36;

/**
 * Whether a point of the template lies well inside the shorts or the top that
 * `render/garment.ts` draws.
 */
function clothed(x: number, y: number, z: number, topped: boolean): boolean {
  if (y > 0.65 && y < 0.965) return true;
  const side = Math.abs(x);
  return topped && y > 1.122 && y < (z > 0 ? 1.31 : 1.335) && side < 0.185;
}

/** The skeletal direction, after the bones, along which women's and men's bodies differ most. */
const SEXED = 1;

const pregnancyStage = (weeks: number) => clamp((weeks - 8) / 32, 0, 1);
// Approximate extra centimetres at the waist tape of the resting model.
// This inverts the local contour for the initial fit. A direct measurement
// on the shaped skin below corrects for frame and individual variation.
const waistGrowth = (weeks: number, height: number) =>
  23 * pregnancyStage(weeks) ** 1.8 * Math.sqrt(height / 168);

/** Tolerance of a stated chest measurement in metres. */
const CHEST_SIGMA = 0.004;

// Every figure with an editable bust needs the same underlying ribcage
// at zero and at positive volume, including intermediate body proportions.
const fitChestWall = (person: Person) => person.male < 0.75 || person.breast > 0;

/** A person's body, standing and at rest. */
export interface Shape {
  /** Render-only metres along the head normals. Never enters the identity or physics solve. */
  facialRelief: Float32Array;
  /** Four numbers per vertex, eyes included: bare anatomy in metres and a free one. */
  skin: Float32Array<ArrayBuffer>;
  /** The same standing body with training clothes pulled across the hollows under them. */
  clothedSkin: Float32Array<ArrayBuffer>;
  /** Four per skin vertex: fat depth in mm, muscle definition, breast mound height in m, openness. */
  traits: Float32Array<ArrayBuffer>;
  /** Canonical template (|x|, y) mean of the nipple apexes. */
  nipple: readonly [x: number, y: number];
  /** Canonical template (x > 0, y) of the anatomical left nipple apex. */
  nippleLeft: readonly [x: number, y: number];
  /** Canonical template (x < 0, y) of the anatomical right nipple apex. */
  nippleRight: readonly [x: number, y: number];
  /** Physical areola radius before scale and shape adjustments, in metres. */
  areolaRadius: number;
  /** 0 flat chest to 1 full female breast. */
  bust: number;
  composition: Composition;
  /** Measured on the finished body. */
  height: number;
  chest: number;
  /** Circumference of the fitted ribcage, excluding overhanging tissue. */
  underbust: number;
  waist: number;
  hips: number;
  /** What is left unbalanced of the tissue, as a share of its weight. */
  residual: number;
  /** Per-body skeletal & volumetric soft-tissue rest data for live GPU motion/physics. */
  rig: DynamicRigData;
}

/** Convert a packed surface to the three coordinates per vertex used by the fitter. */
export function positions(skin: Float32Array): Float32Array {
  const out = new Float32Array((skin.length / 4) * 3);
  for (let i = 0, j = 0; i < skin.length; i += 4, j += 3) {
    out[j] = skin[i]!;
    out[j + 1] = skin[i + 1]!;
    out[j + 2] = skin[i + 2]!;
  }
  return out;
}

interface Standing {
  /** Skin (and eyes) as posed, with a flat chest under breasts, and the muscle wall inside it. */
  skin: Float32Array;
  wall: Float32Array;
  joints: Float64Array;
  standingQuats: readonly Quat[];
  floorY: number;
  localizedVolume: number;
  removedChest: number;
  radii: DynamicRigData["radii"];
}

/**
 * Builds bodies one after another: the most typical one with the person's
 * measures, split into a lean core and the fat over it, then breasts, then
 * the soft tissue brought to rest under its own weight.
 */
export class Engine {
  private readonly fitter: Fitter;
  private readonly poser: Poser;
  private readonly anatomy: Anatomy;
  private readonly tissue: Tissue;
  private readonly faces: Faces;
  /** Every skin vertex, for smoothing. */
  private readonly all: Uint32Array;

  readonly model: BodyModel;
  /** Pre-sculpt rest-cell validity mask (`1` where `cellDet(preX, e) > 2e-11`) from the latest `build`. */
  readonly preSculptValid: Uint8Array;

  constructor(model: BodyModel) {
    this.model = model;
    const { cage, skinCount, skinQuads } = model;
    const sharedEdges = edgesOf(skinQuads, skinCount);
    this.anatomy = new Anatomy(model, sharedEdges);
    this.fitter = new Fitter(model, sharedEdges);
    this.poser = new Poser(model);
    this.faces = new Faces(model);
    this.tissue = new Tissue(cage.nodes.length, cage.tris, cage.border);
    this.preSculptValid = new Uint8Array(this.tissue.count);
    this.all = Uint32Array.from({ length: skinCount }, (_, v) => v);
  }

  /** The posed body and its lean core, before any tissue moves. */
  private *stand(
    person: Person,
    c: Composition,
    portrait: DensePortrait | undefined,
    outlines: readonly OutlineRow[],
    chestTarget: number | null,
    volumeTarget: number,
  ): Work<Standing> {
    const { model, anatomy, fitter, poser } = this;
    const { male } = person;
    const bones = model.skeletal;
    const mean = new Float64Array(model.k);
    // Let the card determine overall build. Sample finer fixed-skeleton
    // contours and the shared left/right hand basis before fitting the tapes.
    // Separate streams keep hands and faces stable when body modes change.
    const bodyNoise = random(person.seed ^ 0x3615bd21);
    const handNoise = random(person.seed ^ 0xab738c5f);
    const handStart = model.k - model.hands;
    for (let d = bones + 8; d < handStart; d++) {
      mean[d] = 0.22 * clamp(normal(bodyNoise), -2.5, 2.5);
    }
    for (let d = handStart; d < model.k; d++) {
      mean[d] = 0.65 * clamp(normal(handNoise), -2.5, 2.5);
    }
    // Body residuals also contain head geometry. Fade their random component
    // out through the neck before fitting height. The GNM head and the eyes
    // should stay with the portrait, even if a different body seed is used.
    const seed = { P: fitter.surface(mean), z: mean.slice() };
    for (let i = 0; i < seed.P.length; i += 3) {
      const w = smooth(1.36, 1.45, model.template[i + 1]!);
      if (w > 0) for (let j = i; j < i + 3; j++) seed.P[j] = mix(seed.P[j]!, model.template[j]!, w);
    }
    mean[bones + SEXED] = mix(1.3, -1.2, male);
    const free = new Float64Array(model.k).fill(1);
    // Girths the card shaped hold tighter than the typical ones; an individual stated girth holds tight independently.
    const girth = (cm: number, stated: number | undefined, own: number, loose: number) =>
      [cm / 100, stated !== undefined ? 0.002 : own === 0 ? loose : 0.005] as const;
    const props = person.proportions ?? DEFAULT_PROPORTIONS;
    // A stated waist already includes the local projection at its stage.
    // Fit only the remaining circumference to the underlying body.
    const waist =
      person.measuredPregnancyWeeks && person.girths?.waist !== undefined
        ? Math.max(
            FIGURE_RANGE.waist[0],
            c.waist - waistGrowth(person.measuredPregnancyWeeks, person.height),
          )
        : c.waist;
    // Outside the survey range an estimated tape is a weak guide to
    // frame size. Let the scan carry soft tissue beyond the hip line.
    // A stated tape always constrains the fullest circumference.
    const [hip, tolerance] = girth(c.hips, person.girths?.hips, person.hips, 0.018);
    const peak = person.girths?.hips !== undefined ? 1 : pelvisConfidence(c.bmi);
    const baseTargets: Targets = {
      height: [person.height / 100, 0.0005],
      volume: [volumeTarget, 0.0002],
      waist: girth(waist, person.girths?.waist, person.waist, 0.014),
      ...(peak > 0 && { hips: [hip, tolerance / peak] as const }),
      ...(peak < 1 && { hipLine: [hip, tolerance / (1 - peak)] as const }),
      chest: [(chestTarget ?? c.chest) / 100, chestTarget === null ? 0.025 : CHEST_SIGMA],
    };
    let body = yield* fitter.fit(baseTargets, mean, free, 6, seed);
    const rows =
      outlines.length || !person.intimate?.butt
        ? outlines
        : referenceRows(
            person.intimate.butt.shape,
            male,
            c.waist / c.hips,
            person.girths?.hips !== undefined && person.girths.waist !== undefined,
          );
    const refined: Targets = {
      ...baseTargets,
      ...frameTargets(person, c, waist, fitter, body.P, outlines.length > 0),
    };
    const { underbustGirth, bustGirth } = props;
    if (underbustGirth !== undefined && (bustGirth === null || underbustGirth <= bustGirth)) {
      // Height, mass and the full chest already constrain this region.
      // Keep a tight measured ring, but bound its shift from the fitted torso.
      const base = fitter.measure(body.P, "underbust");
      const radius = 1.25 * fitter.proportionSd.underbust;
      refined.underbust = [clamp(underbustGirth / 100, base - radius, base + radius), 0.003];
    }
    body = yield* fitter.fit(refined, body.z, free, 4, body, rows);
    // The same skeleton carrying only its lean tissue and essential fat.
    // The person's own finer contours belong to both fits. Their difference
    // should describe tissue thickness, without a second draw of the anatomy.
    const leanMean = body.z.map((value, i) => (i < bones ? value : mean[i]!));
    leanMean[bones + SEXED] = mix(0.35, -1.2, male);
    const lean = yield* fitter.fit(
      { volume: [(c.leanKg / 1.1 + (0.035 * person.weight) / 0.9 + 1.3) / 1000, 0.0002] },
      leanMean,
      free.map((value, i) => (i < bones ? 0 : value)),
      5,
      { z: body.z, P: body.P },
    );
    const joints = poser.joints(body.z);
    const standingQuats = poser.standingQuats(body.P, joints);
    const pose = poser.evaluate(joints, standingQuats, null);
    const skin = poser.skinPoints(body.P, pose.dualQuats);
    yield;
    const core = poser.skinPoints(lean.P, pose.dualQuats);
    const radius = fitter.measure(body.P, "arm") / (2 * Math.PI);
    yield;
    const floor = fitter.floor(skin);
    // The open scan already accounts for the mass of the upper arm.
    const beforeSculpt = volume(skin, model.skinQuads);
    this.upperArms(skin, core, pose.worldJoints, radius, c.muscle);
    for (const P of [skin, core]) for (let i = 1; i < P.length; i += 3) P[i]! -= floor;
    // A portrait takes its adjustments after registration, exactly once.
    const face = this.faces.shape(person, portrait !== undefined);
    for (const v of model.facial.vertices) {
      const blend = headFade(model.template[3 * v + 1]!);
      for (let i = 3 * v; i < 3 * v + 3; i++) {
        const d = blend * face[i]!;
        skin[i]! += d;
        core[i]! += d;
      }
    }
    if (portrait !== undefined) {
      const delta = fitPortrait(
        model,
        skin,
        portrait,
        person.faceLocks && this.faces.edits(person.faceLocks),
      );
      // Apply the same change to the wall and skin before building any rest data.
      for (let i = 0; i < model.facial.vertices.length; i++) {
        const v = model.facial.vertices[i]!;
        for (let k = 0; k < 3; k++) {
          skin[3 * v + k]! += delta[3 * i + k]!;
          core[3 * v + k]! += delta[3 * i + k]!;
        }
      }
    }
    // Neither arm restoration nor face fitting may change the body
    // through the feedback from measured volume to target girths.
    let localizedVolume = volume(skin, model.skinQuads) - beforeSculpt;
    // The joint basis still includes the body noise removed at the neck
    // and knows nothing of the procedural face or portrait. Translate the
    // template pivot by the final globe displacement in joint space.
    for (const name of ["left_eye", "right_eye"]) {
      const joint = model.jointNames.indexOf(name);
      const shift = [0, 0, 0];
      let count = 0;
      for (let v = model.skinCount; v < model.n; v++) {
        if (model.boneIndex[4 * v] !== joint) continue;
        count++;
        for (let k = 3 * v; k < 3 * v + 3; k++) shift[k % 3]! += skin[k]! - model.template[k]!;
      }
      if (!count) continue;
      for (let k = 0; k < 3; k++) {
        const j = 3 * joint + k;
        joints[j] = model.joints[j]! + shift[k]! / count + (k === 1 ? floor : 0);
      }
    }
    yield;
    let removedChest = 0;
    if (fitChestWall(person)) {
      const growth = Math.max(0, (chestTarget ?? c.chest) - c.chest) / 100;
      yield* anatomy.flattenChest(skin, growth);
      yield* anatomy.flattenChest(core, growth);
      removedChest = beforeSculpt + localizedVolume - volume(skin, model.skinQuads);
    }
    if (person.pregnancyWeeks && person.pregnancyWeeks > 8) {
      const before = volume(skin, model.skinQuads);
      this.shapeAbdomen(skin, core, person.pregnancyWeeks, person);
      localizedVolume += volume(skin, model.skinQuads) - before;
    }
    const armR = clamp(radius * 0.92, 0.036, 0.072);
    const thighR = clamp((fitter.measure(body.P, "thigh") / (2 * Math.PI)) * 0.95, 0.068, 0.125);
    const waistR = c.waist / (100 * 2 * Math.PI);
    const radii: DynamicRigData["radii"] = {
      arm: armR,
      thigh: thighR,
      shin: clamp(thighR * 0.64, 0.045, 0.08),
      trunkHalfX: clamp(waistR * 1.15, 0.12, 0.26),
      trunkHalfZ: clamp(waistR * 0.85, 0.09, 0.22),
    };
    return {
      skin,
      wall: this.wall(skin, core, c, 1 - male),
      joints,
      standingQuats,
      floorY: floor,
      localizedVolume,
      removedChest,
      radii,
    };
  }

  /** Lowering the arm rolls the shoulder into the inner fold. Restore
   * the lateral deltoid and triceps contour on the fitted humerus before
   * building the tissue wall. Move the lean core with the skin so the
   * person's fat layer remains available to compress and slide. */
  private upperArms(
    skin: Float32Array,
    core: Float32Array,
    joints: Float32Array,
    radius: number,
    tone: number,
  ) {
    const { template: T, skinCount, jointNames } = this.model;
    for (const side of ["left", "right"] as const) {
      const sign = side === "left" ? 1 : -1;
      const a = 3 * jointNames.indexOf(`${side}_arm`);
      const b = 3 * jointNames.indexOf(`${side}_elbow`);
      const dx = joints[b]! - joints[a]!,
        dy = joints[b + 1]! - joints[a + 1]!;
      const length = Math.hypot(dx, dy);
      const nx = (-sign * dy) / length,
        ny = (sign * dx) / length;
      // Less roll on a broad frame whose arm already hangs farther out.
      const roll = smooth(0.51, 0, ny);
      for (let k = 0; k < 3 * skinCount; k += 3) {
        const x = sign * T[k]!;
        if (x < 0.18 || x > 0.42) continue;
        const u = skin[k]! - joints[a]!,
          v = skin[k + 1]! - joints[a + 1]!;
        const t = (u * dx + v * dy) / (length * length);
        const belly = smooth(-0.15, 0.12, t) * smooth(0.98, 0.2, t) * smooth(0.18, 0.24, x);
        if (!belly) continue;
        const outside = smooth(-radius, 0.65 * radius, u * nx + v * ny);
        const shift = belly * radius * (0.22 - 0.055 * tone) * outside * roll;
        skin[k]! += nx * shift;
        skin[k + 1]! += ny * shift;
        core[k]! += nx * shift;
        core[k + 1]! += ny * shift;
      }
    }
  }

  /** Local growth lifts the abdominal wall and its skin together before
   * computing the rest cage. It is not extra fat for the whole-body fit.
   * Template coordinates keep the lower edge above the pelvis on all frames. */
  private shapeAbdomen(
    skin: Float32Array,
    core: Float32Array,
    weeks: number,
    { seed, height, proportions, girths, measuredPregnancyWeeks = 0 }: Person,
  ) {
    const { template, skinCount } = this.model;
    const stage = pregnancyStage(weeks);
    const next = random(seed ^ 0x43f81a16);
    const depth = mix(0.135, 0.153, next()) * stage ** 1.22 * Math.sqrt(height / 168);
    const measured = proportions?.underbustGirth !== undefined;
    const centre = mix(0.96, measured ? 1.003 : 1.017, stage) + 0.012 * (next() - 0.5);
    // Keep an explicit pelvic tape clear of the lower slope. Its
    // horizontal section can cross above the template's hip landmark.
    const bottom = girths?.hips === undefined ? 0.85 : 0.88;
    // Stop at the fitted ribcage ring when it has its own measurement.
    const top = mix(1.078, measured ? 1.147 : 1.175, stage);
    const project = (metres: number) => {
      for (let v = 0; v < skinCount; v++) {
        if (!this.anatomy.trunk[v]) continue;
        const i = 3 * v;
        const y = template[i + 1]!;
        const z = template[i + 2]!;
        const dy = (y - centre) / (y < centre ? centre - bottom : top - centre);
        if (Math.abs(dy) >= 1 || z <= -0.06) continue;
        const x = template[i]!;
        const cap = metres * (1 - dy * dy) ** 1.65;
        const forward = cap * smooth(-0.02, 0.171, z);
        const side = cap * 0.115 * (x / 0.15) * smooth(-0.06, 0.06, z);
        skin[i]! += side;
        core[i]! += side;
        skin[i + 2]! += forward;
        core[i + 2]! += forward;
      }
    };
    if (measuredPregnancyWeeks <= 8 || girths?.waist === undefined) {
      project(depth);
      return;
    }
    const before = this.fitter.tape(skin, "waist");
    project(depth);
    const after = this.fitter.tape(skin, "waist");
    const target =
      girths.waist + waistGrowth(weeks, height) - waistGrowth(measuredPregnancyWeeks, height);
    // Retain a forward contour while matching the tape. Do not force
    // incompatible measurements into an inverted or unbounded projection.
    if (after > before + 0.1 && Math.abs(target - after) > 0.1)
      project(depth * clamp((target - after) / (after - before), -1, 0.35));
  }

  /** The rigid surface inside the skin: the lean core, pushed out by what lies behind it. */
  private wall(
    skin: Float32Array,
    core: Float32Array,
    c: Composition,
    female: number,
  ): Float32Array {
    const { anatomy } = this;
    const { skinCount: n } = this.model;
    const { normals: N, areas: area } = anatomy.areaAndNormals(skin);
    const { soft, trunk, belly: bellyMask } = anatomy;
    // Tissue over the muscle, never thinner than skin itself.
    const depth = new Float32Array(n);
    const aside = new Float32Array(3 * n);
    for (let v = 0; v < n; v++) {
      const i = 3 * v;
      const dx = skin[i]! - core[i]!;
      const dy = skin[i + 1]! - core[i + 1]!;
      const dz = skin[i + 2]! - core[i + 2]!;
      const nx = N[i]!;
      const ny = N[i + 1]!;
      const nz = N[i + 2]!;
      const out = dx * nx + dy * ny + dz * nz;
      aside[i] = dx - out * nx;
      aside[i + 1] = dy - out * ny;
      aside[i + 2] = dz - out * nz;
      const minD = 0.003 + soft[v]! * (0.0025 + 0.0025 * trunk[v]!);
      depth[v] = Math.max(out, minD);
    }
    anatomy.blur(depth, 1, 4, this.all);
    let belly = 0;
    for (let v = 0; v < n; v++) belly += bellyMask[v]! * depth[v]! * area[v]!;
    const behind = clamp(c.visceralKg / 920 / Math.max(belly, 1e-6), 0, 0.8);
    const wall = skin.slice();
    for (let v = 0; v < n; v++) {
      const i = 3 * v;
      const d = Math.max(0.004, depth[v]! * (1 - behind * bellyMask[v]!));
      const ax = aside[i]!;
      const ay = aside[i + 1]!;
      const az = aside[i + 2]!;
      const length = Math.max(1e-6, long(ax, ay, az));
      const share = Math.min(1, (0.35 * d) / length) * smooth(0.012, 0.045, d);
      wall[i] = skin[i]! - d * N[i]! - share * ax;
      wall[i + 1] = skin[i + 1]! - d * N[i + 1]! - share * ay;
      wall[i + 2] = skin[i + 2]! - d * N[i + 2]! - share * az;
      // A long offset along converging normals can cross the adjacent
      // ribcage column. Blend the displacement toward the local sagittal
      // axis over the sternum as the fat layer thickens. Keep its depth.
      const T = this.model.template;
      const front =
        smooth(0.15, 0.06, Math.abs(T[i]!)) *
        smooth(0.05, 0.115, T[i + 2]!) *
        smooth(1.05, 1.16, T[i + 1]!) *
        smooth(1.42, 1.31, T[i + 1]!);
      const blend = female * front * smooth(0.028, 0.075, d);
      if (blend > 0)
        for (let j = 0; j < 2; j++) wall[i + j] = mix(wall[i + j]!, skin[i + j]!, blend);
    }
    return wall;
  }

  /** The cage's nodes on three surfaces, layer by layer. */
  private nodes(wall: Float32Array, middle: Float32Array, skin: Float32Array): Float64Array {
    const { nodes } = this.model.cage;
    const count = nodes.length;
    const out = new Float64Array(9 * count);
    const off1 = 3 * count;
    const off2 = 6 * count;
    for (let i = 0; i < count; i++) {
      const v3 = 3 * nodes[i]!;
      const i3 = 3 * i;
      out[i3] = wall[v3]!;
      out[i3 + 1] = wall[v3 + 1]!;
      out[i3 + 2] = wall[v3 + 2]!;
      out[off1 + i3] = middle[v3]!;
      out[off1 + i3 + 1] = middle[v3 + 1]!;
      out[off1 + i3 + 2] = middle[v3 + 2]!;
      out[off2 + i3] = skin[v3]!;
      out[off2 + i3 + 1] = skin[v3 + 1]!;
      out[off2 + i3 + 2] = skin[v3 + 2]!;
    }
    return out;
  }

  /**
   * The offset to the weightless shape. The scans the statistics come from
   * were standing, so gravity is in them already: this finds what sags into
   * exactly the standing body, so that weight is not applied twice.
   */
  private *unload(
    { skin, wall }: Standing,
    base: ReturnType<typeof passiveMaterial>,
  ): Work<Float64Array> {
    const { tissue } = this;
    const middle = new Float32Array(skin.length);
    for (let i = 0; i < skin.length; i++) middle[i] = 0.5 * (skin[i]! + wall[i]!);
    const target = this.nodes(wall, middle, skin);
    const offset = new Float64Array(target.length);
    const X = new Float64Array(target.length);
    const surface = 3 * LAYERS * this.model.cage.nodes.length;
    tissue.field = null;
    tissue.overhang.fill(0);
    tissue.medial.fill(0);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < target.length; i++) X[i] = target[i]! + offset[i]!;
      tissue.setRest(X, base);
      tissue.setFibres(X, surface, () => 1, base.reinforcement);
      yield;
      tissue.x.set(target);
      this.hold(X);
      yield* tissue.settle(4e-3);
      for (let node = 0; node < tissue.n; node++) {
        if (tissue.free[node] === 0) continue;
        const i = 3 * node;
        offset[i]! += target[i]! - tissue.x[i]!;
        offset[i + 1]! += target[i + 1]! - tissue.x[i + 1]!;
        offset[i + 2]! += target[i + 2]! - tissue.x[i + 2]!;
      }
    }
    return offset;
  }

  /** Puts the nodes that never move where the shape has them. */
  private hold(X: Float64Array): void {
    const { free, x } = this.tissue;
    for (let node = 0; node < this.tissue.n; node++) {
      if (free[node] !== 0) continue;
      const i = 3 * node;
      x[i] = X[i]!;
      x[i + 1] = X[i + 1]!;
      x[i + 2] = X[i + 2]!;
    }
  }

  /** Validate and detach the caller's portrait before the first work slice. */
  build(person: Person, portrait?: DensePortrait, views: readonly BodyOutline[] = []): Work<Shape> {
    return this.assemble(
      person,
      portrait && prepareDense(this.model, portrait),
      outlineRows(views),
    );
  }

  /** Signed pixel errors on the settled clothing envelope, including views withheld from the fit. */
  outlineErrors(shape: Shape, views: readonly BodyOutline[]): number[] {
    return this.fitter.outlineErrors(positions(shape.clothedSkin), outlineRows(views));
  }

  private *assemble(
    person: Person,
    portrait: DensePortrait | undefined,
    outlines: readonly OutlineRow[],
    corrected?: { chest: number | null; volume: number; firstChest?: number },
  ): Work<Shape> {
    const { model, anatomy, tissue } = this;
    const { skinCount: n, cage } = model;
    const { male, age } = person;
    const female = male < 0.75;
    const c = compose(person);
    const stated = person.proportions?.bustGirth ?? null;
    // Keep incompatible measurements within 2.5 GNM standard deviations of the weight prior.
    const bound = (cm: number) => {
      if (!fitChestWall(person)) return cm;
      const radius = 2.5 * 100 * this.fitter.proportionSd.chest;
      return clamp(cm, c.chest - radius, c.chest + radius);
    };
    const target = corrected?.chest ?? (stated === null ? null : bound(stated));
    const intended = bodyVolume(person.weight, c.fatPercent);
    const allowance = 0.06 * intended;
    // When just one side exceeds the whole adjustment available to the
    // torso, start at its leanest allowable fit. Verify the settled volume
    // below as usual. Coupled tape and outline fits need their own baseline.
    const initial =
      stated === null && !outlines.length && person.breast / 1e6 > allowance
        ? intended - allowance
        : intended;
    const standing = yield* this.stand(
      person,
      c,
      portrait,
      outlines,
      target,
      corrected?.volume ?? initial,
    );
    yield;
    const { skin, wall } = standing;
    const old = (age - 25) / 55;
    const bMorph = person.intimate?.breasts;
    const buttMorph = person.intimate?.butt ?? DEFAULT_BUTT;
    const fat = 2600 * (1 - 0.35 * clamp(old, 0, 1));
    const base = passiveMaterial(model, anatomy.belly, skin, wall, c.muscle, fat);
    const offset = yield* this.unload(standing, base);

    // The weightless body, with individual separated buttocks and breasts laid on it.
    const surface = 3 * LAYERS * cage.nodes.length;
    const lift = anatomy.spread(offset.subarray(surface));
    const depth = new Float32Array(n);
    const preRest = skin.slice();
    for (let i = 0; i < 3 * n; i++) preRest[i]! += lift[i]!;
    const rest = preRest.slice();
    const T = model.template;

    // Record pre-sculpt cage tetrahedra validity so sculpting never inverts a previously positive rest cell.
    const preMiddle = preRest.map((value, i) => 0.5 * (value + wall[i]!));
    const preX = this.nodes(wall, preMiddle, preRest);
    const cellDet = (coords: Float64Array, e: number): number => {
      const a = 3 * tissue.cells[4 * e]!;
      const b = 3 * tissue.cells[4 * e + 1]!;
      const c0 = 3 * tissue.cells[4 * e + 2]!;
      const d = 3 * tissue.cells[4 * e + 3]!;
      const ax = coords[a]!;
      const ay = coords[a + 1]!;
      const az = coords[a + 2]!;
      const p = coords[b]! - ax;
      const s = coords[b + 1]! - ay;
      const v = coords[b + 2]! - az;
      const q = coords[c0]! - ax;
      const t = coords[c0 + 1]! - ay;
      const w = coords[c0 + 2]! - az;
      const r = coords[d]! - ax;
      const u = coords[d + 1]! - ay;
      const x = coords[d + 2]! - az;
      return p * (t * x - u * w) - q * (s * x - u * v) + r * (s * w - t * v);
    };
    const preDet = new Float64Array(tissue.count);
    const wasValid = this.preSculptValid;
    wasValid.fill(0);
    for (let e = 0; e < tissue.count; e++) {
      const d = cellDet(preX, e);
      preDet[e] = d;
      if (d > 2e-11) wasValid[e] = 1;
    }

    // Both sides share the fitted hip tape and settle under the same load.
    const explicitHips = person.girths?.hips !== undefined;
    const confidence = explicitHips ? 1 : pelvisConfidence(c.bmi);
    // An estimated tape leaves more freedom for the described local shape.
    // Keep the full circumference correction below for both sources.
    const sculptConstraint = explicitHips ? 1 : 0.5 * confidence;
    sculptButtocks(model, rest, buttMorph, person, sculptConstraint, c.hips);

    // Inferred tapes already include the described seat. Keep its relief
    // and contours without adding the same volume a second time.
    if (confidence > 0) {
      let tape = this.fitter.tape(preRest, "hips");
      // Posing the legs changes the lower rings. Take up a small residual
      // from standing when an actual measurement is available.
      if (explicitHips) tape += clamp(c.hips - tape, -1.5, 1.5);
      else if (confidence < 1) tape = mix(this.fitter.tape(rest, "hips"), tape, confidence);
      let zCenter = 0;
      let zN = 0;
      for (let v = 0; v < n; v++) {
        const ty = T[3 * v + 1]!;
        if (ty > 0.78 && ty < 0.88) {
          zCenter += preRest[3 * v + 2]!;
          zN++;
        }
      }
      zCenter = zN > 0 ? zCenter / zN : 0;
      for (let pass = 0; pass < 3; pass++) {
        const curTape = this.fitter.tape(rest, "hips");
        if (Math.abs(curTape - tape) < 0.12) break;
        const ratio = clamp(tape / Math.max(curTape, 1), 0.91, 1.09);
        const gain = ratio - 1;
        for (let v = 0; v < n; v++) {
          const v3 = 3 * v;
          const ty = T[v3 + 1]!;
          if (ty < 0.66 || ty > 1.0) continue;
          const band = smooth(0.66, 0.76, ty) * smooth(1.0, 0.9, ty);
          if (band <= 0) continue;
          // Compensate at the sides and rear. Pulling in the front here
          // would carve a ledge below the fitted lower abdomen.
          const z = rest[v3 + 2]! - zCenter;
          rest[v3] = rest[v3]! * (1 + gain * band);
          rest[v3 + 2] = zCenter + z * (1 + gain * band * smooth(0.075, 0, z));
        }
      }
    }

    // Keep wall strictly inside sculpted glutes/pelvis (>= 4 mm normal clearance across all builds).
    const restWall = wall.slice();
    const restN = anatomy.normals(rest);
    const baseDepth = new Float32Array(n);
    for (let v = 0; v < n; v++) {
      const v3 = 3 * v;
      baseDepth[v] = Math.hypot(
        preRest[v3]! - wall[v3]!,
        preRest[v3 + 1]! - wall[v3 + 1]!,
        preRest[v3 + 2]! - wall[v3 + 2]!,
      );
      const ty = T[v3 + 1]!;
      if (ty > 0.64 && ty < 1.0) {
        const dx = rest[v3]! - preRest[v3]!;
        const dy = rest[v3 + 1]! - preRest[v3 + 1]!;
        const dz = rest[v3 + 2]! - preRest[v3 + 2]!;
        if (dx !== 0 || dy !== 0 || dz !== 0) {
          const nx = restN[v3]!;
          const ny = restN[v3 + 1]!;
          const nz = restN[v3 + 2]!;
          const outMove = dx * nx + dy * ny + dz * nz;
          // Track tangential sculpt (medial cleft closure / lateral hip shape) and any inward recession
          // so posterior tissue columns never collapse or shear flat.
          const tangX = dx - outMove * nx;
          const tangY = dy - outMove * ny;
          const tangZ = dz - outMove * nz;
          const normFollow = outMove < 0 ? outMove : 0.35 * outMove;
          restWall[v3]! += 0.85 * tangX + normFollow * nx;
          restWall[v3 + 1]! += 0.85 * tangY + normFollow * ny;
          restWall[v3 + 2]! += 0.85 * tangZ + normFollow * nz;
          const curOut =
            (rest[v3]! - restWall[v3]!) * nx +
            (rest[v3 + 1]! - restWall[v3 + 1]!) * ny +
            (rest[v3 + 2]! - restWall[v3 + 2]!) * nz;
          const minClear = Math.max(0.0042, Math.min(0.006, baseDepth[v]!));
          if (curOut < minClear) {
            const push = minClear - curOut;
            restWall[v3]! -= push * nx;
            restWall[v3 + 1]! -= push * ny;
            restWall[v3 + 2]! -= push * nz;
          }
        }
      }
      depth[v] = Math.hypot(
        rest[v3]! - restWall[v3]!,
        rest[v3 + 1]! - restWall[v3 + 1]!,
        rest[v3 + 2]! - restWall[v3 + 2]!,
      );
    }
    yield;
    const mound: Mound | null =
      person.breast > 0 ? breasts(anatomy, rest, person.breast, bMorph, depth) : null;
    const envelope = rest.slice();
    // Preserve true breast projection without crushing it via a half-size skin binder:
    // firm/augmented shapes hold taut near 96-100%, natural shapes relax gently at 88-96%.
    if (mound) {
      const share = (side: 1 | -1) => {
        const b = bMorph && sideOf(bMorph, side);
        return b?.shape === "augmented" ? 0.99 : mix(0.88, 0.97, b?.firmness ?? 0.54);
      };
      const left = share(1);
      const right = share(-1);
      for (let v = 0; v < n; v++) {
        const envShare = model.template[3 * v]! > 0 ? left : right;
        for (let i = 3 * v; i < 3 * v + 3; i++) {
          const raised = mound.height[v]! * mound.direction[i]!;
          rest[i]! += raised;
          envelope[i]! += envShare * raised;
        }
      }
    }
    const middle = rest.map((value, i) => 0.5 * (value + restWall[i]!));
    const X = this.nodes(restWall, middle, rest);

    // Continuous rest-cell positivity guard: Gauss-Seidel analytic volume projection onto the
    // valid half-space `det(X, e) >= target` along exact `∇det`. Every per-cell update is strictly
    // continuous (zero binary flags, zero active-count discontinuities, zero snap-to-preRest jumps),
    // so tiny parameter edits (e.g. 1 ml breast volume) produce smooth sub-millimetre surface motion.
    const cageN = cage.nodes.length;
    // A positive but almost flat tetrahedron still amplifies rounding and
    // contact impulses. All builds need clearance at the same folds,
    // even when there is no added volume over the ribcage.
    // 6V = (twice the opposite face area) * altitude. Freeze this target
    // before relaxation so the projection cannot chase its own displacement.
    const twiceArea = (a: number, b: number, c: number) => {
      const ux = X[b]! - X[a]!,
        uy = X[b + 1]! - X[a + 1]!,
        uz = X[b + 2]! - X[a + 2]!;
      const vx = X[c]! - X[a]!,
        vy = X[c + 1]! - X[a + 1]!,
        vz = X[c + 2]! - X[a + 2]!;
      return long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    };
    const minDet = new Float64Array(tissue.count);
    const marginal: number[] = [];
    // Reserve room for both layers at the front of the shoulder. The
    // moving arm also displaces tissue sideways. Scale that additional
    // clearance with its cross-sectional area above the reference size.
    const armAreaRatio = Math.max(1, standing.radii.arm / REFERENCE_ARM_RADIUS) ** 2;
    const development = mound?.development ?? 0;
    const shoulder = (2 + armAreaRatio * development) * MIN_LAYER_GAP;
    // Opening the front can leave a newly unfolded cell paper-thin on
    // the opposite side of the crease. Carry the minimum around the fold
    // as it takes load. A wider arm needs more of that space at the
    // front, but retain at least half a layer behind it.
    const rear = MIN_LAYER_GAP / Math.min(armAreaRatio, 2);
    const backGap = mix(0.0002, rear, development);
    const foldStart = mix(-0.015, -0.095, development);
    for (let e = 0; e < tissue.count; e++) {
      const d0 = preDet[e]!;
      if (wasValid[e]) minDet[e] = Math.max(Math.min(d0, 8e-11), Math.min(d0 * 0.14, 1.2e-7));
      const a = 3 * tissue.cells[4 * e]!;
      const v = 3 * cage.nodes[(a / 3) % cageN]!;
      const ax = Math.abs(T[v]!),
        y = T[v + 1]!,
        z = T[v + 2]!;
      // A loaded overhang carries the contact patch farther down the
      // chest. Leave the lower attachment room for both sliding layers
      // as the ribs turn across the abdominal wall.
      const stress = mound?.loadScale[T[v]! > 0 ? 0 : 1] ?? 1;
      const loaded = 1 - 1 / stress;
      const chest =
        smooth(1.075, 1.14, y + 0.02 * loaded) *
        smooth(1.39, 1.33, y) *
        smooth(0.015, 0.075, z) *
        smooth(0.21, 0.17, ax);
      const pelvis =
        smooth(0.67, 0.75, y) *
        smooth(1, 0.93, y) *
        smooth(-0.01, -0.05, z) *
        smooth(0.205, 0.165, ax);
      // The lateral attachment continues into the arm crease. Retain
      // its thin layers, but keep the skin from leaving a film only a
      // few micrometres thick that amplifies arm contact during a bend.
      const axilla =
        smooth(1.2, 1.27, y) *
        smooth(1.41, 1.355, y) *
        smooth(0.14, 0.175, ax) *
        smooth(0.28, 0.225, ax);
      // Reserve both layer gaps at the lower fold, easing down to one
      // over the flatter ribcage.
      const root =
        (MIN_LAYER_GAP * (1 + (1 + loaded) * smooth(1.2, 1.14, y)) +
          0.0012 * smooth(0.06, 0.03, ax)) *
        chest;
      const crease = mix(backGap, shoulder, smooth(0, 0.04, z)) * axilla;
      // The sculpt can reopen a previously flat cell at either end of
      // the breast. Give it a usable thickness before it takes any load.
      const support = wasValid[e] ? 1 : smooth(0.05, 0.18, chest);
      const upper = Math.max(root, crease) * support;
      // A hip cell straddling a concave wall can also reopen as the
      // cheek gains volume. Leave it enough depth to carry shear.
      const floor = Math.max(0.00035 * axilla * smooth(foldStart, 0.02, z), 0.0014 * pelvis);
      // Include the sides of the hip and front of the thigh. Slivers on
      // either boundary amplify forces from the adjacent fold in a bend.
      const ring = 0.00035 * smooth(0.65, 0.72, y) * smooth(1.03, 0.96, y);
      const height = upper + Math.max(0.0023 * pelvis, ring) * support;
      if (height <= 0 && floor <= 0) continue;
      const b = 3 * tissue.cells[4 * e + 1]!,
        c = 3 * tissue.cells[4 * e + 2]!,
        d = 3 * tissue.cells[4 * e + 3]!;
      const face = Math.max(
        twiceArea(a, b, c),
        twiceArea(a, b, d),
        twiceArea(a, c, d),
        twiceArea(b, c, d),
      );
      minDet[e] = Math.max(minDet[e]!, height * face);
      if (floor > height) marginal.push(e, floor * face);
    }
    const cNode = new Int32Array(4);
    const cLayer = new Int32Array(4);
    const gx = new Float64Array(4);
    const gy = new Float64Array(4);
    const gz = new Float64Array(4);
    const uCn = new Int32Array(4);
    const uRx = new Float64Array(4);
    const uRy = new Float64Array(4);
    const uRz = new Float64Array(4);
    const uWx = new Float64Array(4);
    const uWy = new Float64Array(4);
    const uWz = new Float64Array(4);
    const mobilityR = new Float64Array(4),
      mobilityW = new Float64Array(4);

    const passes = marginal.length ? 64 : 48;
    for (let pass = 0; pass < passes; pass++) {
      // The scan folds back at the arm and hip. Forcing every folded
      // cell open can crush a healthy neighbour. After the main fit, add
      // thickness only to cells that opened or came within half a gap.
      // Recheck after the first correction. The two layers share an
      // interface so opening a deep cell can flatten the one above it.
      if (pass === 32 || pass === 48) {
        for (let k = 0; k < marginal.length; k += 2) {
          const e = marginal[k]!;
          const target = marginal[k + 1]!;
          const near = smooth(-0.5 * target, 0, cellDet(X, e));
          minDet[e] = Math.max(minDet[e]!, near * target);
        }
      }
      let active = 0;
      for (let e = 0; e < tissue.count; e++) {
        if (minDet[e] === 0) continue;
        const target = minDet[e]!;
        const det = cellDet(X, e);
        if (det >= target) continue;
        active++;
        const ia = tissue.cells[4 * e]!;
        const ib = tissue.cells[4 * e + 1]!;
        const ic = tissue.cells[4 * e + 2]!;
        const id = tissue.cells[4 * e + 3]!;
        const a3 = 3 * ia;
        const b3 = 3 * ib;
        const c3 = 3 * ic;
        const d3 = 3 * id;
        const ax = X[a3]!;
        const ay = X[a3 + 1]!;
        const az = X[a3 + 2]!;
        const bx = X[b3]! - ax;
        const by = X[b3 + 1]! - ay;
        const bz = X[b3 + 2]! - az;
        const cx = X[c3]! - ax;
        const cy = X[c3 + 1]! - ay;
        const cz = X[c3 + 2]! - az;
        const dx = X[d3]! - ax;
        const dy = X[d3 + 1]! - ay;
        const dz = X[d3 + 2]! - az;

        // Exact partial derivatives of det = (B-A) · ((C-A) × (D-A)):
        // d/dB = c × d, d/dC = d × b, d/dD = b × c, d/dA = -(d/dB + d/dC + d/dD).
        gx[1] = cy * dz - cz * dy;
        gy[1] = cz * dx - cx * dz;
        gz[1] = cx * dy - cy * dx;
        gx[2] = dy * bz - dz * by;
        gy[2] = dz * bx - dx * bz;
        gz[2] = dx * by - dy * bx;
        gx[3] = by * cz - bz * cy;
        gy[3] = bz * cx - bx * cz;
        gz[3] = bx * cy - by * cx;
        gx[0] = -(gx[1]! + gx[2]! + gx[3]!);
        gy[0] = -(gy[1]! + gy[2]! + gy[3]!);
        gz[0] = -(gz[1]! + gz[2]! + gz[3]!);

        cNode[0] = ia % cageN;
        cNode[1] = ib % cageN;
        cNode[2] = ic % cageN;
        cNode[3] = id % cageN;
        cLayer[0] = Math.floor(ia / cageN);
        cLayer[1] = Math.floor(ib / cageN);
        cLayer[2] = Math.floor(ic / cageN);
        cLayer[3] = Math.floor(id / cageN);

        // Chain rule onto unique cage columns' (rest, restWall) via middle = 0.5 * (rest + restWall).
        let uCount = 0;
        for (let k = 0; k < 4; k++) {
          const cn = cNode[k]!;
          let slot = -1;
          for (let j = 0; j < uCount; j++) {
            if (uCn[j] === cn) {
              slot = j;
              break;
            }
          }
          if (slot < 0) {
            slot = uCount++;
            uCn[slot] = cn;
            uRx[slot] = 0;
            uRy[slot] = 0;
            uRz[slot] = 0;
            uWx[slot] = 0;
            uWy[slot] = 0;
            uWz[slot] = 0;
          }
          const layer = cLayer[k]!;
          const sv = cage.nodes[cn]!;
          const breastBlend = smooth(0, 0.006, mound?.height[sv] ?? 0);
          const baseAllowR = T[3 * sv + 1]! >= 1.0 ? 0.25 : 0.1;
          // Smoothly blend participation across the breast rim (zero hard height cutoff):
          // on breasts move outer rest skin; on pelvis move inner wall; on chest rim blend gently.
          const rShare = layer === 2 ? 1 : layer === 1 ? 0.5 : 0;
          const wShare = layer === 0 ? 1 : layer === 1 ? 0.5 : 0;
          const allowR = mix(baseAllowR, 1, breastBlend);
          const allowW = mix(1, 0.05, breastBlend);
          mobilityR[slot] = allowR;
          mobilityW[slot] = allowW;
          uRx[slot]! += allowR * rShare * gx[k]!;
          uRy[slot]! += allowR * rShare * gy[k]!;
          uRz[slot]! += allowR * rShare * gz[k]!;
          uWx[slot]! += allowW * wShare * gx[k]!;
          uWy[slot]! += allowW * wShare * gy[k]!;
          uWz[slot]! += allowW * wShare * gz[k]!;
        }

        let norm2 = 0;
        for (let j = 0; j < uCount; j++) {
          // gᵀ M g for the weighted displacement M g, counting mobility once.
          norm2 +=
            (uRx[j]! ** 2 + uRy[j]! ** 2 + uRz[j]! ** 2) / mobilityR[j]! +
            (uWx[j]! ** 2 + uWy[j]! ** 2 + uWz[j]! ** 2) / mobilityW[j]!;
        }
        if (norm2 <= 1e-22) continue;
        // Exact damped Newton step toward det = target (smoothly 0 at det = target).
        const step = (0.7 * (target - det)) / norm2;
        for (let j = 0; j < uCount; j++) {
          const cn = uCn[j]!;
          const v = cage.nodes[cn]!;
          const v3 = 3 * v;
          let rx = step * uRx[j]!;
          let ry = step * uRy[j]!;
          let rz = step * uRz[j]!;
          const rl = Math.hypot(rx, ry, rz);
          if (rl > 0) {
            const cap = 1 / (1 + rl / 0.006);
            rx *= cap;
            ry *= cap;
            rz *= cap;
            rest[v3]! += rx;
            rest[v3 + 1]! += ry;
            rest[v3 + 2]! += rz;
            envelope[v3]! += rx;
            envelope[v3 + 1]! += ry;
            envelope[v3 + 2]! += rz;
          }
          let wx = step * uWx[j]!;
          let wy = step * uWy[j]!;
          let wz = step * uWz[j]!;
          const wl = Math.hypot(wx, wy, wz);
          if (wl > 0) {
            const cap = 1 / (1 + wl / 0.006);
            wx *= cap;
            wy *= cap;
            wz *= cap;
            restWall[v3]! += wx;
            restWall[v3 + 1]! += wy;
            restWall[v3 + 2]! += wz;
          }
          const mx = 0.5 * (rest[v3]! + restWall[v3]!);
          const my = 0.5 * (rest[v3 + 1]! + restWall[v3 + 1]!);
          const mz = 0.5 * (rest[v3 + 2]! + restWall[v3 + 2]!);
          middle[v3] = mx;
          middle[v3 + 1] = my;
          middle[v3 + 2] = mz;
          const x0 = 3 * cn;
          const x1 = 3 * (cageN + cn);
          const x2 = 3 * (2 * cageN + cn);
          X[x0] = restWall[v3]!;
          X[x0 + 1] = restWall[v3 + 1]!;
          X[x0 + 2] = restWall[v3 + 2]!;
          X[x1] = mx;
          X[x1 + 1] = my;
          X[x1 + 2] = mz;
          X[x2] = rest[v3]!;
          X[x2 + 1] = rest[v3 + 1]!;
          X[x2 + 2] = rest[v3 + 2]!;
        }
      }
      if (active === 0) {
        if (!marginal.length || pass >= 48) break;
        // No changes until the next marginal check. Skip only idle sweeps.
        pass = pass < 32 ? 31 : 47;
      }
    }

    // Refresh wall-to-skin depth after all wall corrections so skin fat relief and fascial slip stay exact,
    // subtracting the exact breast mound displacement vector so breast projection never counts as fat depth.
    for (let v = 0; v < n; v++) {
      const v3 = 3 * v;
      const mh = mound?.height[v] ?? 0;
      const sx = rest[v3]! - (mound ? mh * mound.direction[v3]! : 0);
      const sy = rest[v3 + 1]! - (mound ? mh * mound.direction[v3 + 1]! : 0);
      const sz = rest[v3 + 2]! - (mound ? mh * mound.direction[v3 + 2]! : 0);
      // Opening the cage can move an unloaded column beside a large
      // overhang. Bind the fold to the fitted ribs beneath that correction.
      if (mound) {
        lift[v3] = rest[v3]! - skin[v3]!;
        lift[v3 + 1] = rest[v3 + 1]! - skin[v3 + 1]!;
        lift[v3 + 2] = sz - skin[v3 + 2]!;
      }
      depth[v] = Math.hypot(sx - restWall[v3]!, sy - restWall[v3 + 1]!, sz - restWall[v3 + 2]!);
    }
    const material = regionalMaterial(anatomy, person, c, depth, mound, buttMorph, base, tissue);
    tissue.setRest(X, material);
    const skinNodes = this.nodes(restWall, middle, envelope).subarray(surface);
    tissue.setFibres(skinNodes, 0, material.slack, material.reinforcement);
    yield;
    const trunkField = mound ? this.trunkField(skin) : null;
    tissue.field = trunkField;
    // The scan's hanging offset precedes the column corrections. Applying
    // it to the new wall can put slender elements inside out before the
    // first Newton step. Start this solve on the corrected unloaded cage.
    tissue.x.set(X);
    if (!female) {
      for (let i = 0; i < X.length; i++) tissue.x[i]! -= offset[i]!;
      this.hold(X);
    }
    const standEval = this.poser.evaluate(
      standing.joints,
      standing.standingQuats,
      null,
      standing.floorY,
    );
    const axes = new Float32Array(12);
    for (const [i, name] of ["left_arm", "left_elbow", "right_arm", "right_elbow"].entries()) {
      const k = 3 * model.jointNames.indexOf(name);
      axes.set(standEval.worldJoints.subarray(k, k + 3), 3 * i);
    }
    const arms = standingArms(model, tissue, axes);
    // Thin cells beside a thick chest wall can need more Newton steps.
    // The usual case still exits as soon as the force residual converges.
    const residual = yield* tissue.settle(1.5e-3, 80, arms);

    const sag = anatomy.spread(tissue.x.map((value, i) => value - X[i]!).subarray(surface));
    const { skin: P, bindings } = settleSkin(
      model,
      rest,
      lift,
      sag,
      mound?.height,
      female,
      person.height,
      standing.radii.arm,
      mound?.development,
      mound?.loadScale,
      contactSlope(tissue.breastSites, tissue.x, trunkField?.sternumZ ?? 0),
      trunkField?.sternumZ,
    );
    resolveArmSkin(P, axes, standing.radii.arm, coloredCageOf(model).softMap);
    yield;
    // A flat torso widens continuously towards the shoulders. Read the
    // fitted chest landmark there. Only a separate mound can move the peak.
    const chest = mound ? this.fitter.chest(P, mound.height) : this.fitter.tape(P, "chest");
    // Measure the final envelope, including the cloth bridging hollows.
    const clothedP = P.slice();
    this.stretchCloth(clothedP, female);
    // Correct the coupled targets before building the rig. The sensitivities
    // below are estimates from perturbing scan girth and volume independently
    // on the packed model. Fit the wall anew rather than scaling settled skin.
    const bust = smooth(60, 260, person.breast);
    if (corrected === undefined) {
      // Flank contact can change the settled tape even on a flat chest.
      const statedChest = target !== null && stated !== null;
      const shortfall = intended - (volume(P, model.skinQuads) - standing.localizedVolume);
      // When replacing the scanned chest with a smaller volume, let that
      // local difference use the fit's tolerance. Otherwise a small edit
      // can switch the whole torso to another fit and reverse its gain.
      const tolerance = 0.015;
      const removed = Math.min(standing.removedChest, tolerance * intended);
      const unfilled = Math.max(0, removed - (2 * person.breast) / 1e6) * (1 - bust);
      const missing = statedChest || shortfall <= 0 ? shortfall : Math.max(0, shortfall - unfilled);
      const weight = statedChest ? 1 : smooth(tolerance, 0.035, Math.abs(missing) / intended);
      let litres = 1000 * missing * weight;
      let next = target;
      if (statedChest) {
        // The extra frame constraints keep more of a broad scan's
        // expansion at the chest. Interpolate in cm/cm, cm/L and L/cm.
        const broad = smooth(0.96, 1.07, target / c.chest);
        const anchored = person.proportions?.underbustGirth;
        // A constrained ribcage absorbs part of each change to the chest.
        const paired = anchored !== undefined && anchored <= stated;
        const tapeGain = paired
          ? mix(0.55, 0.35, smooth(3, 7, person.breast / person.weight))
          : mix(0.56, 0.72, broad);
        const massGain = mix(0.2, 0.32, broad);
        const lost = mix(0.055, paired ? 0.105 : 0.04, broad);
        const change = (stated - chest - massGain * litres) / (tapeGain + massGain * lost);
        const limit = paired ? 12 : 10;
        const candidate = bound(target + clamp(change, -limit, limit));
        if (Math.abs(candidate - target) >= 100 * CHEST_SIGMA) {
          next = candidate;
          litres += lost * (next - target);
        }
      }
      const adjustedVolume = clamp(
        initial + litres / 1000,
        intended - allowance,
        intended + allowance,
      );
      const error = this.fitter.outlineErrors(clothedP, outlines);
      if (
        next !== target ||
        Math.abs(adjustedVolume - initial) >= 0.0002 ||
        error.some((px, i) => Math.abs(px) > 0.02 * outlines[i]!.hipWidth)
      ) {
        const adjusted = outlines.map((row, i) => ({
          ...row,
          ratio: row.ratio - 0.75 * clamp(error[i]! / row.hipWidth, -0.08, 0.08),
        }));
        return yield* this.assemble(person, portrait, adjusted, {
          chest: next,
          volume: adjustedVolume,
          ...(next !== target ? { firstChest: chest } : {}),
        });
      }
    } else if (
      corrected.firstChest !== undefined &&
      !outlines.length &&
      stated !== null &&
      target !== null &&
      Math.abs(stated - chest) > 0.5
    ) {
      // Only a remaining miss with a measured, positive response merits a
      // last secant step. Do not chase an impossible tape past the scan bounds.
      const start = bound(stated);
      const slope = (chest - corrected.firstChest) / (target - start);
      if (slope > 0 && slope < 1) {
        // The last fit changed mass at the same time. A small net
        // change can underestimate the response to the tape alone.
        const step = clamp((stated - chest) / Math.max(slope, 0.55), -4, 4);
        const next = bound(target + step);
        if (Math.abs(next - target) >= 100 * CHEST_SIGMA) {
          const missing = intended - (volume(P, model.skinQuads) - standing.localizedVolume);
          return yield* this.assemble(person, portrait, outlines, {
            chest: next,
            volume: clamp(corrected.volume + missing, intended - allowance, intended + allowance),
          });
        }
      }
    }
    // Measure hips on the smooth outer envelope (matching a tailor's tape bridging the intergluteal cleft).
    const waist = this.fitter.tape(P, "waist");
    const hips = this.fitter.tape(P, "hips");
    const height = 100 * this.fitter.height(P);

    const area = mound ? anatomy.areas(P) : null;
    const landmark = (side: 1 | -1): readonly [number, number] =>
      (mound && area && breastLandmark(anatomy, P, area, mound, side, bMorph)) ?? [
        side * FLAT_LANDMARK[0],
        FLAT_LANDMARK[1],
      ];
    const nippleLeft = landmark(1);
    const nippleRight = landmark(-1);
    const nipple: readonly [number, number] = [
      0.5 * (nippleLeft[0] - nippleRight[0]),
      0.5 * (nippleLeft[1] + nippleRight[1]),
    ];
    // Preserve a small breast's own geometry independently of the fold mask.
    // The per-person areola scale already includes variation with breast size.
    const areolaRadius = mix(
      0.0175 + 0.0055 * smooth(50, 1200, person.breast),
      mix(0.0116, 0.0185 + 0.009 * smooth(120, 900, person.breast), mound?.development ?? 0),
      male,
    );

    const lean = clamp(1 - (c.fatPercent - mix(16, 8, male)) / 16, 0, 1);
    const fatDepthMm = new Float32Array(n);
    const traits = new Float32Array(4 * n);
    for (let v = 0; v < n; v++) {
      const mh = mound?.height[v] ?? 0;
      fatDepthMm[v] = 1000 * depth[v]!;
      traits[4 * v] = fatDepthMm[v]!;
      // Ribs and muscle do not print through a breast.
      const covered = smooth(0.0005, 0.006, mh);
      traits[4 * v + 1] = lean * (0.25 + 0.95 * c.muscle) * anatomy.soft[v]! * (1 - covered);
      traits[4 * v + 2] = mh;
      traits[4 * v + 3] = model.open[v]! / 255;
    }
    const rig = buildDynamicRigData({
      model,
      weightKg: person.weight,
      poser: this.poser,
      female,
      joints: standing.joints,
      standingQuats: standing.standingQuats,
      standEval,
      floorY: standing.floorY,
      standingRestSkin: rest,
      standingWallSkin: restWall,
      standingSettledSkin: P,
      axes,
      skinBindings: bindings,
      tissue,
      damping: material.damping,
      axillaryTether: material.axillaryTether,
      fascialTether: material.fascialTether,
      fatDepthMm,
      breastLoad: mound?.loadScale,
      radii: standing.radii,
    });
    yield;
    if (mound) {
      balanceBreasts(model, rig, mound.height);
      yield;
    }
    // Rig construction uses the neutral bind pose. Shade the final resting
    // surface, including the lid position shared by both meshes.
    for (let i = 0; i < 3 * model.n; i++) {
      const offset = LIDS * model.closed.step * model.closed.values[i]!;
      P[i]! += offset;
      clothedP[i]! += offset;
    }
    const pack = (source: Float32Array): Float32Array<ArrayBuffer> => {
      const out = new Float32Array(4 * model.n);
      for (let v = 0; v < model.n; v++) {
        for (let k = 0; k < 3; k++) {
          const i = 3 * v + k;
          out[4 * v + k] = source[i]!;
        }
      }
      return out;
    };
    return {
      facialRelief: this.faces.detail(person, P),
      skin: pack(P),
      clothedSkin: pack(clothedP),
      traits,
      nipple,
      nippleLeft,
      nippleRight,
      areolaRadius,
      bust,
      composition: c,
      height,
      chest,
      underbust: this.fitter.tape(skin, "underbust"),
      waist,
      hips,
      residual,
      rig,
    };
  }

  /** Lets cloth span the hollows under it: it is pulled outward to its neighbours, never inward. */
  private stretchCloth(P: Float32Array, topped: boolean): void {
    const { anatomy } = this;
    const { template: T, skinCount } = this.model;
    const N = anatomy.normals(P);
    const list: number[] = [];
    for (let v = 0; v < skinCount; v++) {
      if (anatomy.soft[v] === 0 && anatomy.trunk[v] === 0) continue;
      const x = T[3 * v]!;
      // Past the shoulder's height, what lies further out than the trunk is an arm.
      if (Math.abs(x) < 0.21 && clothed(x, T[3 * v + 1]!, T[3 * v + 2]!, topped)) list.push(v);
    }
    const len = list.length;
    const verts = Uint32Array.from(list);
    const lift = new Float32Array(len);
    const avg = new Float32Array(3);
    for (let pull = 0; pull < PULLS; pull++) {
      for (let i = 0; i < len; i++) {
        const v = verts[i]!;
        const v3 = 3 * v;
        anatomy.mean3(P, v, avg, 0);
        const out =
          (avg[0]! - P[v3]!) * N[v3]! +
          (avg[1]! - P[v3 + 1]!) * N[v3 + 1]! +
          (avg[2]! - P[v3 + 2]!) * N[v3 + 2]!;
        lift[i] = out > 0 ? 0.7 * out : 0;
      }
      for (let i = 0; i < len; i++) {
        const l = lift[i]!;
        if (l === 0) continue;
        const v3 = 3 * verts[i]!;
        P[v3]! += l * N[v3]!;
        P[v3 + 1]! += l * N[v3 + 1]!;
        P[v3 + 2]! += l * N[v3 + 2]!;
      }
    }
  }

  /** The front of the trunk as a height map, so a heavy breast rests on it. */
  private trunkField(P: Float32Array): HeightField {
    const { anatomy } = this;
    const { skinQuads: Q } = this.model;
    const cell = 0.005;
    const invCell = 1 / cell;
    const w = 97;
    const h = 100;
    const x0 = -0.24;
    const y0 = P[3 * this.fitter.front(0.95) + 1]! - 0.06;
    const z = new Float32Array(w * h).fill(EMPTY_HEIGHT);
    const trunk = anatomy.trunk;
    for (let q = 0; q < Q.length; q += 4) {
      const qa = Q[q]!;
      if (trunk[qa] === 0) continue;
      const A = 3 * qa;
      const ax = (P[A]! - x0) * invCell;
      const ay = (P[A + 1]! - y0) * invCell;
      const az = P[A + 2]!;
      for (let s = 0; s < 2; s++) {
        const B = 3 * Q[q + 1 + s]!;
        const C = 3 * Q[q + 2 + s]!;
        const bx = (P[B]! - x0) * invCell;
        const by = (P[B + 1]! - y0) * invCell;
        const cx = (P[C]! - x0) * invCell;
        const cy = (P[C + 1]! - y0) * invCell;
        const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
        if (d <= 1e-6) continue; // faces away from the front
        const invD = 1 / d;
        const bz = P[B + 2]! - az;
        const cz = P[C + 2]! - az;
        const top = Math.min(h - 1, Math.floor(Math.max(ay, by, cy)));
        const right = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx)));
        const bot = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
        const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
        for (let v = bot; v <= top; v++) {
          const rowOff = v * w;
          const vay = v - ay;
          for (let u = left; u <= right; u++) {
            const uax = u - ax;
            const b = (uax * (cy - ay) - (cx - ax) * vay) * invD;
            const c = ((bx - ax) * vay - uax * (by - ay)) * invD;
            if (b < -1e-6 || c < -1e-6 || b + c > 1 + 1e-6) continue;
            const at = az + b * bz + c * cz - 0.0015;
            const idx = rowOff + u;
            if (at > z[idx]!) z[idx] = at;
          }
        }
      }
    }
    // The last rasterized point can still sit several centimetres forward
    // of the flank. Turn the contact wall around the side over two cells
    // instead of dropping a finite reaction to zero at the last column.
    for (let j = 0; j < h; j++) {
      const row = w * j;
      let first = 0,
        last = w - 1;
      while (first < w && z[row + first] === EMPTY_HEIGHT) first++;
      while (last >= 0 && z[row + last] === EMPTY_HEIGHT) last--;
      if (first >= last) continue;
      for (let i = 1; i <= 2; i++) {
        if (first >= i) z[row + first - i] = z[row + first]! - i * cell * 4;
        if (last + i < w) z[row + last + i] = z[row + last]! - i * cell * 4;
      }
    }
    return contactField(x0, y0, cell, w, h, z, P[3 * this.fitter.front(1.22) + 2]!);
  }
}
