import { Anatomy, breasts, type Mound } from "../body/anatomy.ts";
import { Faces } from "../body/face.ts";
import { Fitter, type ProportionMeasure, type Targets } from "../body/fit.ts";
import { type BodyModel, clamp, edgesOf, long, mix, smooth } from "../body/model.ts";
import { bodyVolume, type Composition, compose, type Person } from "../body/person.ts";
import { Poser, type Quat } from "../body/pose.ts";
import type { Work } from "../body/work.ts";
import { buildDynamicRigData, type DynamicRigData } from "./dynamic.ts";
import { type HeightField, LAYERS, Tissue } from "./tissue.ts";

/** Where along the direction to closed eyes a relaxed look rests. */
const LIDS = 0.13;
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

/** A person's body, standing and at rest. */
export interface Shape {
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
  /** Canonical template areola radius in metres. */
  areolaRadius: number;
  /** 0 flat chest to 1 full female breast. */
  bust: number;
  composition: Composition;
  /** Measured on the finished body. */
  height: number;
  waist: number;
  hips: number;
  /** What is left unbalanced of the tissue, as a share of its weight. */
  residual: number;
  /** Per-body skeletal & volumetric soft-tissue rest data for live GPU motion/physics. */
  rig: DynamicRigData;
}

interface Standing {
  composition: Composition;
  /** Skin (and eyes) as posed, with a flat chest under breasts, and the muscle wall inside it. */
  skin: Float32Array;
  wall: Float32Array;
  joints: Float64Array;
  standingQuats: readonly Quat[];
  floorY: number;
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

  constructor(model: BodyModel) {
    this.model = model;
    const { cage, skinCount, skinQuads } = model;
    const sharedEdges = edgesOf(skinQuads, skinCount);
    this.anatomy = new Anatomy(model, sharedEdges);
    this.fitter = new Fitter(model, sharedEdges);
    this.poser = new Poser(model);
    this.faces = new Faces(model);
    this.tissue = new Tissue(cage.nodes.length, cage.tris, cage.border);
    this.all = Uint32Array.from({ length: skinCount }, (_, v) => v);
  }

  /** The posed body and its lean core, before any tissue moves. */
  private *stand(person: Person): Work<Standing> {
    const { model, anatomy, fitter, poser } = this;
    const { male } = person;
    const c = compose(person);
    const bones = model.skeletal;
    const mean = new Float64Array(model.k);
    mean[bones + SEXED] = mix(1.3, -1.2, male);
    const free = new Float64Array(model.k).fill(1);
    // Girths the card shaped hold tighter than the typical ones; an individual stated girth holds tight independently.
    const girth = (cm: number, stated: number | undefined, own: number, loose: number) =>
      [cm / 100, stated !== undefined ? 0.002 : own === 0 ? loose : 0.005] as const;
    const props = person.proportions;
    // For men (or flat-chest figures) with an explicit bust/chest circumference, hold chest tighter.
    const chestTarget: readonly [number, number] =
      props?.bustGirth !== null && props?.bustGirth !== undefined && person.breast <= 0
        ? [props.bustGirth / 100, 0.004]
        : [c.chest / 100, 0.025];
    const baseTargets: Targets = {
      height: [person.height / 100, 0.0005],
      volume: [bodyVolume(person.weight, c.fatPercent), 0.0002],
      waist: girth(c.waist, person.girths?.waist, person.waist, 0.014),
      hips: girth(c.hips, person.girths?.hips, person.hips, 0.018),
      chest: chestTarget,
    };
    let body = yield* fitter.fit(baseTargets, mean, free);
    // Apply regional body proportion cues relative to this person's MAP baseline so height/volume/girths hold.
    if (props !== undefined) {
      const regional: readonly (readonly [ProportionMeasure, number])[] = [
        ["shoulders", props.shoulders],
        ["legRatio", props.legRatio],
        ["thigh", props.thighs],
        ["arm", props.arms],
        ["glute", props.glutes],
        ["belly", props.belly],
      ];
      const active = regional.filter(([, sd]) => Math.abs(sd) > 0.05);
      if (active.length > 0) {
        const refinedTargets: Targets = { ...baseTargets };
        for (const [measure, sd] of active) {
          const scale = fitter.proportionSd[measure];
          const baseline = fitter.measure(body.P, measure);
          // Clamp shift magnitude so extreme combinations stay within anatomical manifold bounds.
          const delta = clamp(sd, -2, 2) * scale * 0.72;
          refinedTargets[measure] = [baseline + delta, scale * 0.28];
        }
        body = yield* fitter.fit(refinedTargets, body.z, free, 4, body);
      }
    }
    // The same skeleton carrying only its lean tissue and essential fat.
    const leanMean = body.z.map((value, i) => (i < bones ? value : 0));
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
    const pose = poser.standing(body.P, joints);
    const skin = pose(body.P);
    yield;
    const core = pose(lean.P);
    yield;
    const floor = fitter.floor(skin);
    // The head keeps its orientation, so the face can be laid on after posing.
    const face = this.faces.shape(person);
    for (const P of [skin, core]) {
      for (let i = 0; i < P.length; i++) P[i]! += face[i]! - (i % 3 === 1 ? floor : 0);
    }
    yield;
    if (person.breast > 0) {
      yield* anatomy.flattenChest(skin);
      yield* anatomy.flattenChest(core);
    }
    const armR = clamp((fitter.measure(body.P, "arm") / (2 * Math.PI)) * 0.92, 0.036, 0.072);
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
      composition: c,
      skin,
      wall: this.wall(skin, core, c),
      joints,
      standingQuats,
      floorY: floor,
      radii,
    };
  }

  /** The rigid surface inside the skin: the lean core, pushed out by what lies behind it. */
  private wall(skin: Float32Array, core: Float32Array, c: Composition): Float32Array {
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
  private *unload({ skin, wall }: Standing, young: number): Work<Float64Array> {
    const { tissue } = this;
    const middle = new Float32Array(skin.length);
    for (let i = 0; i < skin.length; i++) middle[i] = 0.5 * (skin[i]! + wall[i]!);
    const target = this.nodes(wall, middle, skin);
    const offset = new Float64Array(target.length);
    const X = new Float64Array(target.length);
    const surface = 3 * LAYERS * this.model.cage.nodes.length;
    tissue.field = null;
    tissue.overhang.fill(0);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < target.length; i++) X[i] = target[i]! + offset[i]!;
      tissue.setRest(X, { young: () => young });
      tissue.setFibres(X, surface, () => 1);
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

  *build(person: Person): Work<Shape> {
    const { model, anatomy, tissue } = this;
    const { skinCount: n, cage } = model;
    const { male, age } = person;
    const standing = yield* this.stand(person);
    yield;
    const { composition: c, skin, wall } = standing;
    const old = (age - 25) / 55;
    const bMorph = person.intimate?.breasts;
    const ptosis = bMorph?.ptosis ?? 0.34;
    const fat = 2600 * (1 - 0.35 * clamp(old, 0, 1));
    const ptosisFactor = clamp(1.38 - 0.82 * ptosis, 0.56, 1.38);
    const gland = Math.max(950, 2300 * (1 - 0.42 * clamp(old, 0, 1)) * ptosisFactor);
    const offset = yield* this.unload(standing, fat);

    // The weightless body, with breasts laid on it.
    const surface = 3 * LAYERS * cage.nodes.length;
    const lift = anatomy.spread(offset.subarray(surface));
    const depth = new Float32Array(n);
    const rest = skin.slice();
    for (let i = 0; i < 3 * n; i++) rest[i]! += lift[i]!;
    for (let v = 0; v < n; v++) {
      depth[v] = Math.hypot(
        rest[3 * v]! - wall[3 * v]!,
        rest[3 * v + 1]! - wall[3 * v + 1]!,
        rest[3 * v + 2]! - wall[3 * v + 2]!,
      );
    }
    yield;
    const mound: Mound | null =
      person.breast > 0 ? breasts(anatomy, skin, person.breast, bMorph) : null;
    const envelope = rest.slice();
    if (mound) {
      for (let i = 0; i < 3 * n; i++) {
        const raised = mound.height[Math.floor(i / 3)]! * mound.direction[i]!;
        rest[i]! += raised;
        envelope[i]! += 0.5 * raised;
      }
    }
    const middle = rest.map((value, i) => 0.5 * (value + wall[i]!));
    const X = this.nodes(wall, middle, rest);
    const raised = (node: number) => mound?.height[cage.nodes[node]!] ?? 0;
    const youngOf = (x: number, y: number, z: number) => {
      const share = smooth(0.004, 0.02, (raised(x) + raised(y) + raised(z)) / 3);
      return mix(fat, gland, share);
    };
    tissue.setRest(X, { young: youngOf });
    const skinNodes = this.nodes(wall, middle, envelope).subarray(surface);
    const fibreSlack = 0.045 * clamp(old, 0, 1.2) + 0.065 * clamp(ptosis - 0.3, -0.25, 0.7);
    tissue.setFibres(skinNodes, 0, (i) => 1 + fibreSlack * smooth(0.003, 0.015, raised(i)));
    yield;
    for (let i = 0; i < tissue.overhang.length; i++) tissue.overhang[i] = raised(i) > 0.005 ? 1 : 0;
    const trunkField = mound ? this.trunkField(skin) : null;
    tissue.field = trunkField;
    // Start near rest: where this body's own tissue already hangs.
    for (let i = 0; i < X.length; i++) tissue.x[i] = X[i]! - offset[i]!;
    this.hold(X);
    const residual = yield* tissue.settle(1.5e-3);

    const sag = anatomy.spread(tissue.x.map((value, i) => value - X[i]!).subarray(surface));
    const P = rest.slice();
    for (let i = 0; i < 3 * n; i++) P[i]! += sag[i]!;
    yield;
    // Keep bare anatomy untouched in P; bridge hollows on a separate copy for Clothed mode.
    const clothedP = P.slice();
    this.stretchCloth(clothedP, male <= 0.75);
    const waist = this.fitter.tape(P, "waist");
    const hips = this.fitter.tape(P, "hips");
    const height = 100 * this.fitter.height(P);

    // Find exact canonical template coordinates of BOTH left (+x) and right (-x) breast apexes
    // so bilateral nipples and areola maps remain dead-centered even on asymmetric/east-west/bell shapes.
    let nippleLeft: readonly [number, number] = [0.1202, 1.2633];
    let nippleRight: readonly [number, number] = [-0.1202, 1.2633];
    if (mound !== null) {
      const T = model.template;
      const findSide = (side: 1 | -1): readonly [number, number] | null => {
        let maxH = 0;
        for (let v = 0; v < n; v++) {
          if (T[3 * v]! * side > 0.022 && mound.height[v]! > maxH) maxH = mound.height[v]!;
        }
        if (maxH <= 0.002) return null;
        let wx = 0;
        let wy = 0;
        let wSum = 0;
        const cut = 0.88 * maxH;
        for (let v = 0; v < n; v++) {
          const h = mound.height[v]!;
          if (T[3 * v]! * side > 0.022 && h > cut) {
            const w = h - cut;
            wx += T[3 * v]! * w;
            wy += T[3 * v + 1]! * w;
            wSum += w;
          }
        }
        return wSum > 0 ? [wx / wSum, wy / wSum] : null;
      };
      nippleLeft = findSide(1) ?? nippleLeft;
      nippleRight = findSide(-1) ?? nippleRight;
    }
    const nipple: readonly [number, number] = [
      0.5 * (nippleLeft[0] - nippleRight[0]),
      0.5 * (nippleLeft[1] + nippleRight[1]),
    ];
    const bust = person.breast > 0 ? smooth(60, 260, person.breast) : 0;
    const areolaRadius =
      person.breast > 0 ? 0.0185 + 0.009 * smooth(120, 900, person.breast) : 0.0116;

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
      poser: this.poser,
      anatomy,
      joints: standing.joints,
      standingQuats: standing.standingQuats,
      floorY: standing.floorY,
      standingRestSkin: rest,
      standingWallSkin: wall,
      standingSettledSkin: P,
      restCageX: X,
      settledCageX: tissue.x,
      fibreRestOrig: tissue.rest,
      overhang: tissue.overhang,
      trunkField,
      fatDepthMm,
      youngOf,
      radii: standing.radii,
    });
    yield;
    const pack = (source: Float32Array): Float32Array<ArrayBuffer> => {
      const out = new Float32Array(4 * model.n);
      for (let v = 0; v < model.n; v++) {
        for (let k = 0; k < 3; k++) {
          const i = 3 * v + k;
          out[4 * v + k] = source[i]! + LIDS * model.closed.step * model.closed.values[i]!;
        }
      }
      return out;
    };
    return {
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
    const z = new Float32Array(w * h).fill(-1);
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
    return { x0, y0, cell, w, h, z };
  }
}
