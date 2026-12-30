import * as THREE from "three/webgpu";
import { CONTACT_EPSILON } from "../body/anatomy.ts";
import { retractBareFeet } from "../body/feet.ts";
import type { BodyModel } from "../body/model.ts";
import { CLEFT } from "../body/sections.ts";
import type { Work } from "../body/work.ts";
import { blank } from "./blank.ts";
import { expressionHeight, facialHeight, facialLevel } from "./facial.ts";
import { foldPatch } from "./folds.ts";
import { garment } from "./garment.ts";
import { mottled, specked } from "./mottle.ts";
import { type N, projectNematicTensor, tangentBasis, tsl, type Uniform } from "./nodes.ts";
import {
  applyLevel3,
  aroundTrisWork,
  composeLevels,
  type Level,
  subdivide,
  subdivideRegion,
  triangles,
} from "./subdivide.ts";
import { joinVulva, type VulvaBed } from "./vulva.ts";

export { retractBareFeet };

const {
  abs,
  atan,
  cos,
  dot,
  exp,
  float,
  Fn,
  If,
  instanceIndex,
  Loop,
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  sin,
  smoothstep,
  sqrt,
  storage,
  uint,
  vec3,
  vec4,
} = tsl;

const buffer = (count: number) => new THREE.StorageBufferAttribute(new Float32Array(4 * count), 4);
const four = (attribute: THREE.StorageBufferAttribute): N => storage(attribute, "vec4");

interface Matrix {
  count: number;
  offset: N;
  index: N;
  weight: N;
}
function matrix(level: Level): Matrix {
  const numbers = (array: Uint32Array | Float32Array, type: string) =>
    storage(new THREE.StorageBufferAttribute(array, 1), type).toReadOnly();
  return {
    count: level.count,
    offset: numbers(level.offset, "uint"),
    index: numbers(level.index, "uint"),
    weight: numbers(level.weight, "float"),
  };
}

/** Multiplies a buffer by a level's matrix: one step of refinement. */
function refine(
  by: Matrix,
  from: THREE.StorageBufferAttribute,
  to: THREE.StorageBufferAttribute,
): N {
  const source = four(from);
  const target = four(to);
  return Fn(() => {
    const sum = vec4(0).toVar();
    Loop(
      {
        start: by.offset.element(instanceIndex),
        end: by.offset.element(instanceIndex.add(1)),
        type: "uint",
        condition: "<",
      },
      ({ i }: { i: N }) => {
        sum.addAssign(source.element(by.index.element(i)).mul(by.weight.element(i)));
      },
    );
    target.element(instanceIndex).assign(sum);
    return undefined;
  })().compute(by.count);
}

function mesh(position: THREE.BufferAttribute, indices: Uint32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 3);
  return geometry;
}

/** Pure CPU Catmull-Clark topology, reusable across Studio instances. */
export interface MeshTopology {
  readonly baseCount: number;
  readonly one: Level;
  readonly extra: readonly Level[];
  readonly finalCount: number;
  readonly near: { readonly offset: Uint32Array; readonly face: Uint32Array };
  readonly fineIndex: Uint32Array<ArrayBuffer>;
  readonly coarseIndex: Uint32Array<ArrayBuffer>;
}
/** The same with what is painted on the template. */
export interface WeaveTopology extends MeshTopology {
  readonly rest: Float32Array<ArrayBuffer>;
  readonly paint: Float32Array<ArrayBuffer>;
  readonly finger: Float32Array<ArrayBuffer>;
}

/**
 * Keep the anatomical minimum level, then refine curved patches elsewhere.
 * The first corner of every child is its parent's updated vertex. Its last
 * subdivision step along the surface normal estimates the remaining bend.
 * Ignore tangential redistribution, especially at irregular vertices.
 */
function* maskQuads(
  quads: Uint32Array,
  coords: Float32Array,
  previous: Float32Array,
  tolerance: number,
  pred: (x: number, y: number, z: number) => boolean,
): Work<Uint8Array> {
  const faces = quads.length / 4;
  const out = new Uint8Array(faces);
  for (let q = 0; q < faces; q++) {
    if (q % 24000 === 0) yield;
    const q4 = 4 * q;
    const a = 3 * quads[q4]!;
    const b = 3 * quads[q4 + 1]!;
    const c = 3 * quads[q4 + 2]!;
    const d = 3 * quads[q4 + 3]!;
    const cx = 0.25 * (coords[a]! + coords[b]! + coords[c]! + coords[d]!);
    const cy = 0.25 * (coords[a + 1]! + coords[b + 1]! + coords[c + 1]! + coords[d + 1]!);
    const cz = 0.25 * (coords[a + 2]! + coords[b + 2]! + coords[c + 2]! + coords[d + 2]!);
    if (pred(cx, cy, cz)) {
      out[q] = 1;
      continue;
    }
    const ux = coords[c]! - coords[a]!;
    const uy = coords[c + 1]! - coords[a + 1]!;
    const uz = coords[c + 2]! - coords[a + 2]!;
    const vx = coords[d]! - coords[b]!;
    const vy = coords[d + 1]! - coords[b + 1]!;
    const vz = coords[d + 2]! - coords[b + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const bend =
      nx * (previous[a]! - coords[a]!) +
      ny * (previous[a + 1]! - coords[a + 1]!) +
      nz * (previous[a + 2]! - coords[a + 2]!);
    if (bend * bend > tolerance ** 2 * (nx * nx + ny * ny + nz * nz)) out[q] = 1;
  }
  return out;
}

/**
 * Builds the static Catmull-Clark subdivision tables once per tab:
 * - Global L0 -> L1 -> L2 across the full body (~508k vertices).
 * - When `template` is provided, conforming regional Catmull-Clark steps (L3 through L6)
 *   refine facial features, breasts, sternum, buttocks, intergluteal cleft, infragluteal fold, and pelvic/vulvar
 *   anatomy up to 256x denser without T-junctions.
 */
export function* buildMeshTopology(
  quads: Uint32Array,
  count: number,
  template?: Float32Array,
): Work<MeshTopology> {
  const one = yield* subdivide(quads, count);
  const two = yield* subdivide(one.quads, one.count);
  yield;
  const extra: Level[] = [two];
  let finalCount = two.count;
  let fineIndex: Uint32Array<ArrayBuffer>;
  let coarseIndex: Uint32Array<ArrayBuffer>;

  if (template !== undefined) {
    const t1 = applyLevel3(one, template);
    coarseIndex = shadowTriangles(one.quads, two.quads, t1);
    yield;
    const t2 = applyLevel3(two, t1);
    yield;

    // L2 -> L3: generous outer halo around breasts/chest, buttocks/hips, and pelvic floor.
    const mask3 = yield* maskQuads(two.quads, t2, t1, 0.0001, (x, y, z) => {
      const ax = Math.abs(x);
      const chest = z > -0.015 && y > 1.03 && y < 1.375 && ax < 0.21;
      const butt = z < 0.03 && y > 0.63 && y < 1.03 && ax < 0.225;
      const groin = y > 0.67 && y < 0.915 && ax < 0.14;
      return chest || butt || groin || facialLevel(x, y, z) >= 3;
    });
    const three = yield* subdivideRegion(two.quads, two.count, mask3);
    const t3 = applyLevel3(three, t2);
    yield;

    // L3 -> L4 (16x L2 = 256x L0): full breasts + sternum + IMF, full buttocks + folds, full groin/vulva.
    const mask4 = yield* maskQuads(three.quads, t3, t2, 0.00005, (x, y, z) => {
      const ax = Math.abs(x);
      const chest = z > 0.015 && y > 1.065 && y < 1.35 && ax < 0.19;
      const butt = z < 0.0 && y > 0.67 && y < 0.99 && ax < 0.2;
      const groin = y > 0.705 && y < 0.885 && ax < 0.11;
      return chest || butt || groin || facialLevel(x, y, z) >= 4;
    });
    const four = yield* subdivideRegion(three.quads, three.count, mask4, three.interiorChild);
    const t4 = applyLevel3(four, t3);
    yield;

    // L4 -> L5 (64x L2 = 1024x L0): sub-half-mm precision in intergluteal cleft, perianal, vulva/labia majora & sternum/IMF.
    const mask5 = yield* maskQuads(four.quads, t4, t3, 0.000018, (x, y, z) => {
      const ax = Math.abs(x);
      const buttCleft = z < -0.015 && y > 0.715 && y < 0.96 && ax < 0.036;
      const groinCore = y > 0.725 && y < 0.86 && ax < 0.072 && z > -0.015;
      const sternumCore = z > 0.045 && y > 1.095 && y < 1.315 && ax < 0.032;
      // Follow the curved lower attachments without refining the entire trunk a fifth time.
      const gluteFold =
        z < -0.035 && ax < 0.132 && Math.abs(y - 0.75 - 2.3 * (ax - 0.052) ** 2) < 0.024;
      const breastFold =
        z > 0.06 && ax < 0.166 && Math.abs(y - 1.157 - 3.5 * (ax - 0.098) ** 2) < 0.023;
      return (
        buttCleft ||
        groinCore ||
        sternumCore ||
        gluteFold ||
        breastFold ||
        facialLevel(x, y, z) >= 5
      );
    });
    const five = yield* subdivideRegion(four.quads, four.count, mask5, four.interiorChild);
    yield;

    // Double the linear sampling on both sides of each attachment.
    // Each child's first corner is an L4 vertex, so the mask needs no
    // extra full-resolution copy of the template.
    const mask6 = new Uint8Array(five.interiorChild.length);
    for (let q = 0; q < mask6.length; q++) {
      if (q % 24000 === 0) yield;
      const p = 3 * five.quads[4 * q]!;
      const x = Math.abs(t4[p]!),
        y = t4[p + 1]!,
        z = t4[p + 2]!;
      const sternum = x < 0.019 && z > 0.06 && y > 1.14 && y < 1.3;
      const sacrum = x < 0.009 && z < -0.045 && y > 0.745 && y < 0.92;
      if (sternum || sacrum) mask6[q] = 1;
    }
    const six = yield* subdivideRegion(five.quads, five.count, mask6, five.interiorChild);
    extra.push(three, four, yield* composeLevels(five, six));
    finalCount = six.count;
    const parts = [
      three.frozenTris,
      four.frozenTris,
      five.frozenTris,
      six.frozenTris,
      triangles(six.quads),
    ];
    fineIndex = new Uint32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let off = 0;
    for (const part of parts) {
      fineIndex.set(part, off);
      off += part.length;
    }
  } else {
    fineIndex = triangles(two.quads);
    coarseIndex = triangles(quads);
  }

  yield;
  const near = yield* aroundTrisWork(fineIndex, finalCount);
  return { baseCount: count, one, extra, finalCount, near, fineIndex, coarseIndex };
}

/** A chord across a narrow hollow can sit above the lit skin by more than
 * the shadow bias. Sample the displaced surface at quarter edges there. */
function shadowLevel(x: number, y: number, z: number): number {
  const across = Math.abs(x);
  if (z > 0.02 && y > 0.72 && y < 0.96 && across < 0.15) return 2;
  if (z > 0.08 && Math.abs(y - 1.0165) < 0.043 && across < 0.04) return 2;
  return foldPatch(x, y, z) || facialLevel(x, y, z) > 2 ? 1 : 0;
}

/** Both faces choose the same divisions from their shared edge midpoint.
 * The vertex IDs survive all later refinement, embossing and motion. */
function shadowTriangles(
  children: Uint32Array,
  grandchildren: Uint32Array,
  rest: Float32Array,
): Uint32Array<ArrayBuffer> {
  const tris: number[] = [];
  for (let q = 0; q < children.length; q += 16) {
    const centre = children[q + 2]!;
    let mask = 0;
    let quarters = 0;
    for (let j = 0; j < 4; j++) {
      const p = 3 * children[q + 4 * j + 1]!;
      const level = shadowLevel(rest[p]!, rest[p + 1]!, rest[p + 2]!);
      if (level > 0) mask |= 1 << j;
      if (level === 2) quarters |= 1 << j;
    }
    if (quarters === 15) {
      for (let k = 4 * q; k < 4 * q + 64; k += 4) {
        const a = grandchildren[k]!,
          c = grandchildren[k + 2]!;
        tris.push(a, grandchildren[k + 1]!, c, a, c, grandchildren[k + 3]!);
      }
      continue;
    }
    if (!mask) {
      tris.push(
        children[q]!,
        children[q + 4]!,
        children[q + 8]!,
        children[q]!,
        children[q + 8]!,
        children[q + 12]!,
      );
      continue;
    }
    for (let j = 0; j < 4; j++) {
      const a = children[q + 4 * j]!,
        b = children[q + 4 * ((j + 1) % 4)]!;
      const mid = children[q + 4 * j + 1]!;
      if (quarters & (1 << j)) {
        // The first grandchild at each end holds the midpoint of its half edge.
        const first = grandchildren[4 * q + 16 * j + 1]!;
        const last = grandchildren[4 * q + 16 * ((j + 1) % 4) + 3]!;
        tris.push(a, first, centre, first, mid, centre, mid, last, centre, last, b, centre);
      } else if (mask & (1 << j)) tris.push(a, mid, centre, mid, b, centre);
      else tris.push(a, b, centre);
    }
  }
  return new Uint32Array(tris);
}

/**
 * What all skins share: how the mesh refines globally twice and regionally up to
 * four more times on high-detail anatomy, and what is
 * painted on the template once.
 */
export class Weave {
  readonly fine: THREE.BufferGeometry;
  readonly caster: THREE.BufferGeometry;
  readonly count: number;
  /** Template position, and in w whether it is an arm. */
  readonly rest: THREE.StorageBufferAttribute;
  /** Direction of the template's skin, so textures never smear when it stretches. */
  readonly restNormal: THREE.StorageBufferAttribute;
  readonly paint: THREE.StorageBufferAttribute;
  readonly finger: THREE.StorageBufferAttribute;
  private readonly levels: readonly Matrix[];
  /** Flat fine triangle indices (`3 * triCount`) matching `fine.index` 1:1 for visibility-buffer & normal passes. */
  readonly tris: THREE.StorageBufferAttribute;
  private readonly from: N;
  private readonly faces: N;
  private readonly scratch: THREE.StorageBufferAttribute;
  /** One body at a time. After embossing, the undisplaced position is
   * dead and its storage can hold the first four strain components. */
  readonly smoothOrStrain: THREE.StorageBufferAttribute;
  readonly strainDir: THREE.StorageBufferAttribute;

  private constructor(topology: WeaveTopology, renderer: THREE.WebGPURenderer) {
    const { one, extra, finalCount, near, fineIndex, coarseIndex } = topology;
    this.count = finalCount;
    // Both draws fetch live positions by vertex ID. The template already
    // spans every ID, so neither geometry needs a placeholder buffer.
    this.rest = blank(renderer, finalCount);
    this.fine = mesh(this.rest, fineIndex);
    this.caster = mesh(this.rest, coarseIndex);
    this.levels = [one, ...extra].map(matrix);
    this.tris = new THREE.StorageBufferAttribute(fineIndex, 1);
    this.from = storage(new THREE.StorageBufferAttribute(near.offset, 1), "uint").toReadOnly();
    this.faces = storage(new THREE.StorageBufferAttribute(near.face, 1), "uint").toReadOnly();
    // Subdivision never removes a vertex. The penultimate matrix sets
    // the largest intermediate size for both global and regional meshes.
    this.scratch = blank(renderer, this.levels[this.levels.length - 2]!.count);
    this.smoothOrStrain = blank(renderer, finalCount);
    this.strainDir = blank(renderer, finalCount);
    this.restNormal = blank(renderer, finalCount);
    this.paint = blank(renderer, finalCount);
    this.finger = blank(renderer, finalCount);
  }

  /** Uploads cached CPU topology onto a fresh WebGPU renderer and refines template rest/paint buffers. */
  static fromTopology(topology: WeaveTopology, renderer: THREE.WebGPURenderer): Weave {
    const weave = new Weave(topology, renderer);
    for (const [values, to] of [
      [topology.rest, weave.rest],
      [topology.paint, weave.paint],
      [topology.finger, weave.finger],
    ] as const) {
      const from = new THREE.StorageBufferAttribute(values, 4);
      for (const pass of weave.refined(from, to)) void renderer.compute(pass as never);
    }
    void renderer.compute(weave.normals(weave.rest, weave.restNormal) as never);
    return weave;
  }

  /** The passes that refine control points to the fine adaptive mesh. */
  refined(from: THREE.StorageBufferAttribute, to: THREE.StorageBufferAttribute): N[] {
    // Work back from the final destination. Alternate with one scratch
    // buffer, including the first pass, without reading and writing in place.
    const passes: N[] = [];
    let src = from;
    for (let i = 0; i < this.levels.length; i++) {
      const dst = (this.levels.length - i) % 2 === 1 ? to : this.scratch;
      passes.push(refine(this.levels[i]!, src, dst));
      src = dst;
    }
    return passes;
  }

  /** The pass that finds the fine mesh's smooth area-weighted normals, optionally preserving `.w`. */
  normals(
    of: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    preserveW = false,
  ): N {
    const P = four(of);
    const out = four(to);
    const { from, faces } = this;
    const tris = storage(this.tris, "uint").toReadOnly();
    return Fn(() => {
      const sum = vec3(0).toVar();
      Loop(
        {
          start: from.element(instanceIndex),
          end: from.element(instanceIndex.add(1)),
          type: "uint",
          condition: "<",
        },
        ({ i }: { i: N }) => {
          const t3 = faces.element(i).mul(3).toVar();
          const a = P.element(tris.element(t3)).xyz.toVar();
          const b = P.element(tris.element(t3.add(1))).xyz;
          const c = P.element(tris.element(t3.add(2))).xyz;
          sum.addAssign(b.sub(a).cross(c.sub(a)));
        },
      );
      const keep = preserveW ? out.element(instanceIndex).w : float(0);
      out.element(instanceIndex).assign(vec4(normalize(sum.add(vec3(0, 1e-12, 0))), keep));
      return undefined;
    })().compute(this.count);
  }

  dispose(): void {
    this.fine.dispose();
    this.caster.dispose();
  }
}

/** Keep the crease on the posterior surface, clear of the pelvic floor. */
export function cleftSupport(r: N, female: N): N {
  const support = smoothstep(CLEFT.shallow, CLEFT.deep, r.z.negate()).mul(
    smoothstep(CLEFT.low, CLEFT.high, r.y),
  );
  return mix(1, support, female);
}

/** Same fitted coordinates for surface displacement and its material. */
export function areolaPlane(relief: Relief, left: N, dx: N, dy: N): N {
  const m = left.select(relief.areolaLeft, relief.areolaRight).toVar();
  return tsl.vec2(m.x.mul(dx).add(m.y.mul(dy)), m.z.mul(dx).add(m.w.mul(dy))).toVar();
}

/** The same lower attachment on the displaced skin and in the fold mask.
 * The material height follows the footprint of each fitted side. */
export function lowerBreastFold(relief: Relief, r: N, nipY: N, height: N): N {
  const edge = nipY.add(relief.breastSculpt.w.mul(0.012));
  const below = smoothstep(edge.sub(0.026), edge.sub(0.068), r.y);
  const roll = mix(0.024, 0.016, relief.breastSculpt.y);
  return smoothstep(0.0025, 0.0085, height)
    .mul(smoothstep(roll, 0.0075, height))
    .mul(below)
    .mul(smoothstep(0.015, 0.038, abs(r.x)));
}

export interface Relief {
  /** Shared smile, brow lift and jaw opening for skin and its attachments. */
  expression: Uniform<THREE.Vector3>;
  /** 0 a man's muscle outline, 1 a woman's. */
  female: Uniform<number>;
  /** 0 male pelvic anatomy, 1 female pelvic anatomy (follows explicit anatomy independently of body proportions). */
  femalePelvis: Uniform<number>;
  vulvaBed?: VulvaBed;
  /** 0 at 20 years, 1 at 80. */
  age: Uniform<number>;
  /** Pore contrast, oil, crease strength and lip pigment. */
  finish: Uniform<THREE.Vector4>;
  /** 1 with a sports top (when clothed). */
  topped: Uniform<number>;
  /** 0 bare anatomy, 1 wearing training clothes and socks. */
  clothed: Uniform<number>;
  /** Canonical template bilateral nipple apexes: (leftX > 0, leftY, -rightX > 0, rightY). */
  nipples: Uniform<THREE.Vector4>;
  /** Map chart displacements to the fitted areola plane on each side. */
  areolaLeft: Uniform<THREE.Vector4>;
  areolaRight: Uniform<THREE.Vector4>;
  /** Physical radius in metres (before physiological contraction). */
  areolaRadius: Uniform<number>;
  /** 0 flat chest, 1 full female breast. */
  bust: Uniform<number>;
  /** Inframammary crease prominence multiplier (0.65 shallow athletic to 1.55 deep bell/relaxed). */
  breastFold: Uniform<number>;
  /** Breast sculpting parameters: (spacing, firmness, augmentedMask, ptosis). */
  breastSculpt: Uniform<THREE.Vector4>;
  /** Buttock sculpting parameters A: (upperFullness, lowerFullness, projection, cleftDepth). */
  buttA: Uniform<THREE.Vector4>;
  /** Buttock sculpting parameters B: (width, hipDip, fold height, dimples). */
  buttB: Uniform<THREE.Vector4>;
  /** Prominence of Montgomery's tubercles (0.15 to 1.0). */
  montgomery: Uniform<number>;
  /** Areola dome centre lift in metres (synced with nipples.ts across phenotypes & states). */
  areolaDome: Uniform<number>;
  /** Central inversion dimple depth in metres on relaxed inverted nipples (0 when everted). */
  nippleInvert: Uniform<number>;
  /** Physiological contraction multiplier on areola radius (0.84 cold to 1.0 relaxed). */
  areolaContract: Uniform<number>;
  /** 0 relaxed to 1 cold/taut thermoregulatory state. */
  cold: Uniform<number>;
  /** 0 relaxed to 1 full arousal state. */
  arousal: Uniform<number>;
  /** Female outer vulva sculpture: (majoraFullness, majoraSpread, monsFullness, cleftLength). */
  vulvaOuter: Uniform<THREE.Vector4>;
  pelvicWarp: Uniform<THREE.Matrix4>;
  openingProjection: Uniform<THREE.Matrix4>;
  openingAxis: Uniform<THREE.Vector3>;
  /** Stable per-person offset so freckles, moles, veins and mottling are unique to each person. */
  seed: Uniform<THREE.Vector3>;
}

/** The place on the template a person's own noises are read at. */
export const personal = (rest: N, { seed }: Pick<Relief, "seed">): N => rest.add(seed.mul(0.11));

/** One person's skin on the GPU: control points in, a million shaded triangles out. */
export class Surface {
  /** Current and previous displayed positions, with `mottled` in w. */
  readonly position: THREE.StorageBufferAttribute;
  /** With `specked` in w. */
  readonly normal: THREE.StorageBufferAttribute;
  readonly traits: THREE.StorageBufferAttribute;
  /** Exposed L0 skin and strain control buffers so `GpuDynamics` writes directly with zero copy. */
  readonly skinControl: THREE.StorageBufferAttribute;
  readonly strainControl: THREE.StorageBufferAttribute;
  readonly strainDirControl: THREE.StorageBufferAttribute;
  private readonly controls: Readonly<
    Record<"skin" | "traits" | "strain" | "strainDir", THREE.StorageBufferAttribute>
  >;
  private readonly traitPasses: readonly N[];
  private readonly barePasses: readonly N[];
  private readonly mottlePass: N | null;
  private readonly shapePasses: readonly N[];
  private readonly model: BodyModel;

  /** A surface with no shape yet: `wear` gives it one. */
  constructor(
    renderer: THREE.WebGPURenderer,
    weave: Weave,
    model: BodyModel,
    relief: Relief,
    clay = false,
  ) {
    const { count } = weave;
    this.model = model;
    this.position = blank(renderer, 2 * count);
    this.normal = blank(renderer, count);
    this.traits = blank(renderer, count);
    this.controls = {
      // Skin xyz and indentation in w, followed by the contact plane.
      skin: buffer(model.skinCount + 1),
      traits: buffer(model.skinCount),
      strain: buffer(model.skinCount),
      strainDir: buffer(model.skinCount),
    };
    this.skinControl = this.controls.skin;
    this.strainControl = this.controls.strain;
    this.strainDirControl = this.controls.strainDir;
    this.traitPasses = [
      ...weave.refined(this.controls.traits, this.traits),
      this.heights(weave, relief),
    ];
    // Static per-person template mottle/speck noise.
    this.mottlePass = clay
      ? null
      : Fn(() => {
          const rest = four(weave.rest).element(instanceIndex).toVar();
          const p = personal(rest.xyz, relief).toVar();
          four(this.position)
            .element(instanceIndex)
            .assign(vec4(0, 0, 0, mottled(p, rest)));
          four(this.normal)
            .element(instanceIndex)
            .assign(vec4(0, 0, 0, specked(p)));
          return undefined;
        })().compute(count);
    this.shapePasses = [
      ...weave.refined(this.controls.skin, weave.smoothOrStrain),
      weave.normals(weave.smoothOrStrain, this.normal, true),
      this.emboss(weave, weave.smoothOrStrain, relief),
      weave.normals(this.position, this.normal, true),
    ];
    // Strain modulates skin textures. Neither garments nor clay read it.
    this.barePasses = clay
      ? this.shapePasses
      : [
          ...this.shapePasses,
          ...weave.refined(this.controls.strain, weave.smoothOrStrain),
          ...weave.refined(this.controls.strainDir, weave.strainDir),
          this.packStrain(weave),
        ];
  }

  /** Puts on a body; `update` then refines it. */
  wear(
    renderer: THREE.WebGPURenderer,
    { traits, facialRelief }: Readonly<Record<"traits" | "facialRelief", Float32Array>>,
  ): void {
    const { controls } = this;
    controls.traits.array.set(traits);
    // The third channel is regional. Above the neck it stores fine GNM relief.
    for (let i = 0; i < facialRelief.length; i++) {
      controls.traits.array[4 * this.model.facial.vertices[i]! + 2] = facialRelief[i]!;
    }
    controls.traits.needsUpdate = true;
    this.redress(renderer);
    if (this.mottlePass) void renderer.compute(this.mottlePass as never);
  }

  /** All that is computed to dress a body so, for `Darkroom.prepare`. */
  passes(): THREE.ComputeNode[] {
    const passes = [
      ...this.traitPasses,
      ...(this.mottlePass ? [this.mottlePass] : []),
      ...this.barePasses,
    ];
    return passes as unknown as THREE.ComputeNode[];
  }

  /** Recomputes bare or clothed subdivided geometry, strain packing, and normals in one batched GPU submit (~1.5 ms). */
  update(renderer: THREE.WebGPURenderer, clothed: boolean): void {
    const passes = clothed ? this.shapePasses : this.barePasses;
    void renderer.compute(passes as never);
  }

  /** Clothing and physiological state change the fixed displacement field. */
  redress(renderer: THREE.WebGPURenderer): void {
    void renderer.compute(this.traitPasses as never);
  }

  /** Gives back what this surface holds on the graphics chip; the weave stays with the studio. */
  dispose(): void {
    for (const pass of this.passes()) pass.dispose();
    const { position, normal, traits, controls } = this;
    for (const held of [position, normal, traits, ...Object.values(controls)]) {
      held.dispose();
    }
  }

  /** Keep the muscle contour separate from total displacement so material
   * highlights follow fitted muscles, never cloth seams or body markings. */
  private heights(weave: Weave, relief: Relief): N {
    const {
      female,
      femalePelvis,
      age,
      topped,
      clothed,
      nipples,
      areolaRadius,
      bust,
      breastFold,
      breastSculpt,
      buttA,
      buttB,
      montgomery,
      areolaDome,
      nippleInvert,
      areolaContract,
      vulvaOuter,
      seed,
    } = relief;
    const sq = (v: N) => v.mul(v);
    const traitsBuf = four(this.traits);
    return Fn(() => {
      const rest = four(weave.rest).element(instanceIndex).toVar();
      const r = rest.xyz;
      const t = traitsBuf.element(instanceIndex).toVar();
      const bare = clothed.oneMinus();
      const trunk = smoothstep(0.55, 0.45, rest.w).toVar();
      const h = muscles(r, female).mul(t.y.mul(0.001)).toVar();
      const tissue = packTissue(t.x, h).toVar();

      If(r.y.greaterThan(1.46).and(rest.w.lessThan(0.5)), () => {
        h.addAssign(t.z);
        If(r.z.greaterThan(0.008).and(r.y.lessThan(1.67)), () => {
          const face = facialHeight(r, age.add(relief.finish.z.mul(0.16)).clamp(0, 1.28), seed);
          h.addAssign(face.height);
          t.w.mulAssign(face.occlusion.oneMinus());
        });
      });

      // Fat lobules press through only where the fat layer is thick below r.y = 1.15.
      const thick = smoothstep(14, 45, t.x).toVar();
      If(thick.greaterThan(0).and(r.y.lessThan(1.15)), () => {
        const lower = smoothstep(1.02, 0.86, r.y).mul(smoothstep(0.42, 0.55, r.y));
        const belly = smoothstep(1.15, 1.02, r.y).mul(0.35);
        const zone = lower.max(belly).toVar();
        If(zone.greaterThan(0), () => {
          const lumps = mx_noise_float(r.mul(vec3(46, 38, 46)))
            .mul(0.6)
            .add(mx_noise_float(r.mul(vec3(88, 70, 88)).add(7)).mul(0.4));
          h.addAssign(
            lumps
              .mul(thick)
              .mul(zone)
              .mul(mix(0.35, 1, female))
              .mul(mix(0.4, 1.25, age))
              .mul(0.0017),
          );
        });
      });

      // The navel sits deeper where there is more fat around it.
      If(
        r.z
          .greaterThan(0.1)
          .and(abs(r.x).lessThan(0.04))
          .and(abs(r.y.sub(1.0165)).lessThan(0.04)),
        () => {
          const nx = r.x.div(0.0062);
          const ny = r.y.sub(1.0165).div(0.0078);
          const nd = sq(nx).add(sq(ny));
          const ahead = smoothstep(0.1, 0.13, r.z);
          const bowl = exp(nd.negate()).mul(ahead);
          h.subAssign(bowl.mul(smoothstep(4, 45, t.x).mul(0.0085).add(0.0055)));
          h.addAssign(
            exp(sq(nd.sqrt().sub(1.75).div(0.7)).negate())
              .mul(ahead)
              .mul(0.0006),
          );
        },
      );

      // Bare-chest areola dome (and central dimple for relaxed inverted nipples) tracked per side;
      // the high-poly 3D papilla mesh in nipples.ts anchors directly onto this exact dome height.
      const bareChest = clothed.mul(topped).oneMinus();
      const isLeft = r.x.greaterThanEqual(0);
      const nipX = isLeft.select(nipples.x, nipples.z);
      const nipY = isLeft.select(nipples.y, nipples.w).toVar();
      If(
        bareChest
          .greaterThan(0)
          .and(r.z.greaterThan(0.08))
          .and(trunk.greaterThan(0))
          .and(abs(abs(r.x).sub(nipX)).lessThan(0.14))
          .and(abs(r.y.sub(nipY)).lessThan(0.14)),
        () => {
          const nipDx = abs(r.x).sub(nipX);
          const nipDy = r.y.sub(nipY);
          const nipFront = smoothstep(0.08, 0.12, r.z).mul(trunk);
          const uv = areolaPlane(relief, isLeft, nipDx, nipDy);
          const nipR2 = sq(uv.x).add(sq(uv.y));
          const effAreolaR = max(areolaRadius.mul(areolaContract), float(0.008));
          const areolaW2 = max(sq(effAreolaR.mul(0.76)), float(0.00008));
          const areolaLift = exp(nipR2.div(areolaW2).negate()).mul(areolaDome);
          const invertIndent = exp(nipR2.div(sq(float(0.0052))).negate()).mul(nippleInvert);
          // Delicate 3D Montgomery's tubercles strictly on the mid-areola ring (0 at center so nipples.ts stays flush).
          const nipRad = sqrt(nipR2).div(effAreolaR).toVar();
          const montRing = smoothstep(0.32, 0.48, nipRad)
            .mul(smoothstep(0.96, 0.78, nipRad))
            .toVar();
          const montBump = float(0).toVar();
          If(montRing.greaterThan(0).and(montgomery.greaterThan(0.05)), () => {
            const mp = r.add(seed.mul(0.09)).mul(360);
            const g = mx_noise_float(mp)
              .mul(0.65)
              .add(mx_noise_float(mp.mul(1.85).add(3.7)).mul(0.35));
            montBump.assign(smoothstep(0.38, 0.78, g).mul(montRing).mul(montgomery).mul(0.00038));
          });
          h.addAssign(areolaLift.add(montBump).sub(invertIndent).mul(nipFront).mul(bareChest));
        },
      );

      // Bare-only anatomical sculpting (uniform-coherent skip when clothed = 1).
      If(bare.greaterThan(0), () => {
        // High-resolution L4/L5 breast separation: crisp sternal cleavage trough, sharp inframammary
        // crease, and subtle upper-pole implant dome contour on silicone-augmented silhouettes.
        If(
          bust
            .greaterThan(0)
            .and(trunk.greaterThan(0))
            .and(r.z.greaterThan(0.045))
            .and(r.y.greaterThan(1.06))
            .and(r.y.lessThan(1.36)),
          () => {
            const frontChest = smoothstep(0.045, 0.1, r.z).mul(trunk);
            const spacing = breastSculpt.x;
            const augmented = breastSculpt.z;

            // Sternal fascia midline groove (pushed strictly inward along -normal -> opens cleanly, zero fusion).
            const sternalW = float(0.0115).add(spacing.add(0.45).clamp(0, 1.2).mul(0.0055));
            const sternalBand = smoothstep(1.12, 1.175, r.y).mul(smoothstep(1.345, 1.285, r.y));
            const sternalTrough = exp(sq(r.x.div(sternalW)).negate())
              .mul(sternalBand)
              .mul(frontChest);
            const closeBoost = spacing.negate().max(0).mul(0.0014).add(augmented.mul(0.0011));
            h.subAssign(sternalTrough.mul(float(0.0024).add(closeBoost)).mul(bust).mul(bare));

            If(t.z.greaterThan(0.0025), () => {
              const imfCrease = lowerBreastFold(relief, r, nipY, t.z).mul(frontChest);
              h.subAssign(imfCrease.mul(0.0012).mul(bust).mul(breastFold).mul(bare));
            });
          },
        );

        // Bare gluteal, pelvic, inguinal, and perianal L4/L5 sculpting (trunk pelvic band only).
        If(trunk.greaterThan(0).and(r.y.greaterThan(0.66)).and(r.y.lessThan(1.02)), () => {
          If(r.z.lessThan(-0.012), () => {
            const backPelvis = smoothstep(-0.012, -0.052, r.z).mul(trunk);
            const buttLower = buttA.y;
            const buttProj = buttA.z;
            const cleftScale = buttA.w.mul(cleftSupport(r, female));
            const foldBase = buttB.z;
            const dimpleAmt = buttB.w;

            // Tight two-scale V-shaped intergluteal crease running continuously down between the thighs
            // (zero wide trench, zero parallel rail ridges, zero bottom skin bridge).
            const cleftBand = smoothstep(0.692, 0.728, r.y).mul(smoothstep(0.935, 0.885, r.y));
            const cleftBevel = exp(sq(r.x.div(0.0072)).negate())
              .mul(cleftBand)
              .mul(backPelvis);
            const cleftInner = exp(sq(r.x.div(0.0038)).negate())
              .mul(smoothstep(0.696, 0.732, r.y))
              .mul(smoothstep(0.918, 0.875, r.y))
              .mul(backPelvis);
            const cleftDepthBase = mix(float(0.84), float(1.06), female).mul(cleftScale);
            h.subAssign(
              cleftBevel.mul(0.0028).add(cleftInner.mul(0.0055)).mul(cleftDepthBase).mul(bare),
            );

            // Individual left & right medial-cheek hemispheres swelling closely toward the tight V-cleft.
            const cheekGate = smoothstep(0.004, 0.018, abs(r.x));
            const cheekCenterY = foldBase.add(0.082);
            const pole = smoothstep(cheekCenterY.sub(0.04), cheekCenterY.add(0.04), r.y);
            const span = mix(buttLower, buttA.x, pole).mul(0.018).add(0.048);
            const gluteCheek = exp(
              sq(abs(r.x).sub(0.056).div(buttB.x.mul(0.014).add(0.034)))
                .add(sq(r.y.sub(cheekCenterY).div(span)))
                .negate(),
            )
              .mul(cheekGate)
              .mul(smoothstep(-0.036, -0.082, r.z))
              .mul(trunk);
            h.addAssign(
              gluteCheek
                .mul(mix(0.0018, 0.0036, female))
                .mul(buttProj.clamp(0.55, 1.4))
                .mul(bare),
            );

            // Natural curved crescent infragluteal fold (smooth under-cheek crease, no pinched lip).
            const foldY = foldBase.add(sq(abs(r.x).sub(0.052).div(0.072)).mul(0.012)).toVar();
            const foldMask = smoothstep(0.012, 0.034, abs(r.x))
              .mul(smoothstep(0.136, 0.095, abs(r.x)))
              .mul(smoothstep(-0.026, -0.068, r.z))
              .mul(trunk);
            const foldGroove = exp(sq(r.y.sub(foldY).div(0.0068)).negate())
              .mul(0.6)
              .add(exp(sq(r.y.sub(foldY).div(0.014)).negate()).mul(0.4))
              .mul(foldMask);
            const foldStrength = mix(0.0026, 0.0046, female).mul(
              buttLower.mul(0.6).add(buttProj.mul(0.4)).clamp(0.45, 1.38),
            );
            h.subAssign(foldGroove.mul(foldStrength).mul(bare));

            // Sacral triangle & Dimples of Venus above the intergluteal apex.
            const dimples = exp(
              sq(abs(r.x).sub(0.041).div(0.0105))
                .add(sq(r.y.sub(0.942).div(0.0115)))
                .negate(),
            )
              .mul(smoothstep(-0.038, -0.078, r.z))
              .mul(trunk);
            const sacralFlat = exp(
              sq(r.x.div(0.028))
                .add(sq(r.y.sub(0.945).div(0.018)))
                .negate(),
            )
              .mul(smoothstep(-0.038, -0.078, r.z))
              .mul(trunk);
            h.subAssign(dimples.mul(0.0026).mul(dimpleAmt).add(sacralFlat.mul(0.0009)).mul(bare));

            // Sub-millimeter L5 perianal verge & delicate radial mucosal pleats on the measured inferior perineal floor
            // landmark (0, 0.782, -0.026): concealed anteriorly behind closed standing cheeks, never on posterior wall.
            const paDx = r.x;
            const paDy = r.y.sub(0.782);
            const paR = sqrt(
              sq(paDx)
                .add(sq(paDy))
                .add(sq(r.z.add(0.026).mul(0.8))),
            );
            const perianalZone = smoothstep(0.0115, 0.0035, paR)
              .mul(smoothstep(-0.041, -0.031, r.z))
              .mul(smoothstep(-0.012, -0.02, r.z))
              .mul(trunk)
              .mul(bare)
              .toVar();
            If(perianalZone.greaterThan(0), () => {
              const verge = exp(sq(paR.div(0.0052)).negate());
              const paAng = atan(paDy, paDx.add(1e-6));
              const radialRing = smoothstep(0.0018, 0.0045, paR).mul(
                smoothstep(0.0125, 0.0075, paR),
              );
              const pleats = sin(paAng.mul(12))
                .mul(0.6)
                .add(cos(paAng.mul(18).add(1.1)).mul(0.4))
                .mul(radialRing)
                .mul(0.00038);
              h.subAssign(verge.mul(0.0028).sub(pleats).mul(perianalZone));
            });
          });

          // Bilateral inguinal V-creases (mons/groin boundary).
          If(r.z.greaterThan(0.055), () => {
            const ingT = r.y.sub(0.768).div(0.155).clamp(0, 1);
            const ingX = mix(float(0.024), float(0.118), ingT);
            const inguinal = exp(sq(abs(r.x).sub(ingX).div(0.0085)).negate())
              .mul(smoothstep(0.76, 0.785, r.y))
              .mul(smoothstep(0.93, 0.88, r.y))
              .mul(smoothstep(0.055, 0.095, r.z))
              .mul(trunk);
            h.subAssign(inguinal.mul(mix(0.002, 0.0028, female)).mul(bare));
          });

          // Seamless L5 female bare pelvic anatomy sculpted directly into the body mesh across all 8 vulva
          // shapes: mons pubis, plump/sleek labia majora cushions, lateral labiocrural sulci separating
          // majora from inner thighs, and a crisp two-scale recessed pudendal cleft (matched 1:1 with groom.ts).
          If(
            femalePelvis.greaterThan(0).and(r.y.lessThan(0.92)).and(r.z.greaterThan(0.002)),
            () => {
              const majFull = vulvaOuter.x;
              const majSpread = vulvaOuter.y;
              const monsFull = vulvaOuter.z;
              const cleftLen = vulvaOuter.w;
              const spread01 = majSpread.sub(0.55).div(0.9).clamp(0, 1);
              const zLo = float(0.012).sub(cleftLen.sub(1).mul(0.008));
              const zHi = float(0.118).add(cleftLen.sub(1).mul(0.012));
              const mons = exp(
                sq(r.x.div(0.048))
                  .add(sq(r.y.sub(0.828).div(0.035)))
                  .negate(),
              )
                .mul(smoothstep(0.084, 0.118, r.z))
                .mul(trunk);
              const vulvaZone = smoothstep(zLo, zLo.add(0.017), r.z)
                .mul(smoothstep(zHi, zHi.sub(0.018), r.z))
                .mul(smoothstep(0.816, 0.788, r.y))
                .mul(trunk);
              const upperPart = smoothstep(0.062, 0.108, r.z).mul(
                max(float(0), majSpread.sub(0.98)),
              );
              const majCenterX = float(0.0114).add(spread01.mul(0.0086)).add(upperPart.mul(0.0044));
              const majWidth = float(0.0106).add(majFull.sub(0.75).clamp(0, 0.8).mul(0.0038));
              // Even, differentiable distance through the centre of the paired cushions.
              const lateral = sqrt(sq(r.x).add(0.00000225));
              const labiaMajora = exp(sq(lateral.sub(majCenterX).div(majWidth)).negate()).mul(
                vulvaZone,
              );
              // Lateral labiocrural (genitofemoral) sulcus framing the outer boundary of each labium majus.
              const sulcusX = majCenterX.add(majWidth.mul(1.48));
              const labioSulcus = exp(sq(lateral.sub(sulcusX).div(0.0065)).negate()).mul(vulvaZone);
              const sulcusDepth = float(0.0024).add(majFull.sub(0.65).clamp(0, 1).mul(0.0014));
              const cushion = mons
                .mul(0.0052)
                .mul(monsFull)
                .add(labiaMajora.mul(0.0066).mul(majFull))
                .sub(labioSulcus.mul(sulcusDepth));
              // The clay mesh carries its own cleft all the way to the
              // perineum. A second groove would outlast the fourchette.
              if (relief.vulvaBed) {
                h.addAssign(cushion.mul(femalePelvis).mul(bare));
                return;
              }
              // Two-scale recessed pudendal cleft: crisp inner edge on L5 0.57 mm triangles.
              const cleftBroadW = float(0.0046).add(spread01.mul(0.0058)).add(upperPart.mul(0.003));
              const cleftSharpW = float(0.0024).add(spread01.mul(0.0026));
              const cleftBroad = exp(sq(r.x.div(cleftBroadW)).negate()).mul(vulvaZone);
              const cleftSharp = exp(sq(r.x.div(cleftSharpW)).negate()).mul(vulvaZone);
              const cleftBroadDepth = float(0.0052).add(spread01.mul(0.0042));
              const cleftSharpDepth = float(0.0036).add(spread01.mul(0.002));
              h.addAssign(
                cushion
                  .sub(cleftBroad.mul(cleftBroadDepth))
                  .sub(cleftSharp.mul(cleftSharpDepth))
                  .mul(femalePelvis)
                  .mul(bare),
              );
            },
          );
        });

        // Bare feet: subtle dorsal extensor tendons on the midfoot.
        If(r.y.lessThan(0.072).and(abs(r.x).greaterThan(0.095)), () => {
          const uFoot = abs(r.x).sub(0.148).div(0.092).clamp(0, 1);
          const isFoot = smoothstep(0.072, 0.055, r.y).mul(smoothstep(0.095, 0.125, abs(r.x)));
          const tendons = sin(uFoot.mul(Math.PI * 10))
            .mul(0.5)
            .add(0.5)
            .mul(smoothstep(0.022, 0.038, r.y))
            .mul(smoothstep(0.0, 0.02, r.z))
            .mul(smoothstep(0.086, 0.066, r.z))
            .mul(isFoot);
          h.addAssign(tendons.mul(0.00075).mul(bare));
        });
      });

      // Cloth bridges fine relief, and its elastic sinks into soft tissue (uniform-coherent skip when bare).
      If(clothed.greaterThan(0), () => {
        const worn = garment(rest, topped);
        const cover = worn.cover.mul(clothed);
        h.assign(mix(h, h.mul(0.3), cover));
        h.addAssign(cover.mul(0.0011));
        h.addAssign(worn.ribbed.mul(0.00032).add(worn.seam.mul(0.00028)).mul(clothed));
        h.subAssign(worn.band.mul(clothed).mul(smoothstep(6, 40, t.x).mul(0.0036).add(0.0005)));
      });
      If(rest.w.greaterThan(0.5), () => {
        const tip = four(weave.finger).element(instanceIndex);
        h.addAssign(smoothstep(1.08, 0.95, max(abs(tip.x), abs(tip.y))).mul(0.00025));
      });

      const openByte = t.w.clamp(0, 1).mul(255).add(0.5).toUint().toFloat();
      traitsBuf.element(instanceIndex).assign(vec4(tissue, h, t.z, openByte));
      return undefined;
    })().compute(weave.count);
  }

  /** The normal, animated folds and the opening's live frame follow every displayed pose. */
  private emboss(weave: Weave, smoothBuf: THREE.StorageBufferAttribute, relief: Relief): N {
    const { femalePelvis, vulvaOuter, clothed, expression } = relief;
    const posBuf = four(this.position);
    const sq = (a: N) => a.mul(a);
    return Fn(() => {
      const p = four(smoothBuf).element(instanceIndex).toVar();
      const normal = four(this.normal).element(instanceIndex).xyz;
      const rest = four(weave.rest).element(instanceIndex).toVar();
      const r = rest.xyz;
      const bare = clothed.oneMinus();
      const trunk = smoothstep(0.55, 0.45, rest.w);
      const h = four(this.traits).toReadOnly().element(instanceIndex).y.toVar();
      If(
        r.y
          .greaterThan(1.49)
          .and(r.y.lessThan(1.66))
          .and(r.z.greaterThan(0.106))
          .and(rest.w.lessThan(0.5)),
        () => {
          h.addAssign(expressionHeight(r, expression));
        },
      );
      const last = posBuf.element(instanceIndex).toVar();
      const displaced = p.xyz.add(normal.mul(h)).toVar();
      // Subdivision rounds the rim of a compressed patch back off its
      // neighbour. Recover only the measured indentation, stopping at
      // the common tangent. The final normal pass follows this shape.
      If(p.w.greaterThan(0), () => {
        const plane = four(this.skinControl).toReadOnly().element(this.model.skinCount).toVar();
        const side = r.x.sign();
        const gap = dot(plane.xyz, displaced).add(plane.w).mul(side).sub(CONTACT_EPSILON);
        const depth = max(0, p.w.sub(CONTACT_EPSILON));
        const travel = min(depth, gap).mul(side).div(dot(plane.xyz, plane.xyz));
        displaced.subAssign(plane.xyz.mul(travel));
      });
      if (relief.vulvaBed) {
        joinVulva(relief.vulvaBed, r, displaced, bare);
      } else {
        // Deform only the hairless cleft. The support vanishes before the
        // lower mons and inside growPubic's density exclusion on both sides.
        If(
          femalePelvis
            .mul(bare)
            .greaterThan(0)
            .and(r.y.lessThan(0.798))
            .and(abs(r.x).lessThan(0.019))
            .and(r.z.greaterThan(0.006))
            .and(r.z.lessThan(0.13)),
          () => {
            const spread = vulvaOuter.y.sub(0.55).div(0.9).clamp(0, 1);
            const edge = spread.mul(0.0055).add(0.0132);
            // Carry the anterior roots with the mount before tapering to zero
            // at the hairline. Keep the same lateral and superior exclusion.
            const blend = smoothstep(edge, edge.mul(0.48), abs(r.x))
              .mul(smoothstep(0.798, 0.788, r.y))
              .mul(smoothstep(0.006, 0.034, r.z))
              .mul(smoothstep(0.13, 0.11, r.z))
              .mul(smoothstep(0.72, 0.76, r.y))
              .mul(trunk);
            displaced.assign(mix(displaced, relief.pelvicWarp.mul(vec4(displaced, 1)).xyz, blend));
            // Roll the fine skin inward before its masked edge. Slide along
            // the canal axis so the projected radius stays fixed. Finish
            // behind the lining and recompute normals on the rounded rim.
            const local = relief.openingProjection.mul(vec4(displaced, 1)).xyz.toVar();
            const collar = smoothstep(1.9, 1, local.xz.length())
              .mul(smoothstep(1, 0.75, abs(local.y)))
              .mul(blend);
            const dy = float(0.16).sub(local.y);
            const tuck = dy.add(sqrt(sq(dy).add(0.0004))).mul(0.5);
            displaced.addAssign(relief.openingAxis.mul(tuck.mul(collar)));
          },
        );
      }
      // The cage carries pressure. Interpolation and fine relief must
      // respect the same ground plane as the two mobile layers.
      displaced.y.assign(max(0, displaced.y));
      posBuf.element(instanceIndex.add(uint(weave.count))).assign(last);
      posBuf.element(instanceIndex).assign(vec4(displaced, last.w));
      return undefined;
    })().compute(weave.count);
  }

  /**
   * Projects the Catmull-Clark refined 3D symmetric nematic strain tensor into each L2 vertex's
   * canonical rest tangent frame and packs `(openness 8b, stretch 6b, compress 6b, angleBin 4b)`
   * into `traits.w` (two strain fields, the rest normal and traits).
   */
  private packStrain(weave: Weave): N {
    const traitsBuf = four(this.traits);
    const strainBuf = four(weave.smoothOrStrain).toReadOnly();
    const strainDirBuf = four(weave.strainDir).toReadOnly();
    const restNormBuf = four(weave.restNormal).toReadOnly();
    return Fn(() => {
      const t = traitsBuf.element(instanceIndex).toVar();
      const sA = strainBuf.element(instanceIndex).toVar();
      const sB = strainDirBuf.element(instanceIndex).toVar();
      const openByte = sB.w.clamp(0, 1).mul(255).add(0.5).toUint().toFloat();
      const nRest = normalize(restNormBuf.element(instanceIndex).xyz).toVar();
      const { tU, tV } = tangentBasis(nRest);
      const ang = projectNematicTensor(vec3(sA.z, sA.w, 0), sB.xyz, tU, tV);
      const strQ = sA.x.clamp(0, 1).mul(63).add(0.5).toUint().toFloat();
      const cmpQ = sA.y.clamp(0, 1).mul(63).add(0.5).toUint().toFloat();
      const angQ = ang.div(Math.PI).mul(16).add(0.5).toUint().mod(16).toFloat();
      traitsBuf
        .element(instanceIndex)
        .assign(
          vec4(t.xyz, openByte.add(strQ.mul(256)).add(cmpQ.mul(16384)).add(angQ.mul(1048576))),
        );
      return undefined;
    })().compute(weave.count);
  }
}

// Only the fragment material needs these after fitting. One exact 24-bit
// integer carries depth in 1/128 mm and signed contour in 1/16 mm. The
// separate displacement in traits.y keeps full precision for the mesh.
function packTissue(depthMm: N, contourMetres: N): N {
  const fat = depthMm.mul(128).add(0.5).clamp(0, 65535).floor();
  const height = contourMetres.mul(16000).add(128.5).clamp(0, 255).floor();
  return fat.add(height.mul(65536));
}

/** Unpack at the three corners, before either raster path interpolates. */
export function skinTraits(t: N): N {
  const value = t.x.toUint().toVar();
  const depth = value.bitAnd(65535).toFloat().div(128);
  const contour = value.shiftRight(16).toFloat().sub(128).div(16);
  return vec3(depth, contour, t.z);
}

/** Surface anatomy that shows through thin fat, in millimetres on the template. */
function muscles(r: N, female: N): N {
  const bell = (v: N, width: number) => exp(v.div(width).mul(v.div(width)).negate());
  const x = abs(r.x).toVar();
  const { y, z } = r;
  const h = tsl.float(0).toVar();
  const front = smoothstep(0.02, 0.09, z);
  const back = smoothstep(-0.005, -0.05, z);
  If(y.greaterThan(0.82).and(x.lessThan(0.21)), () => {
    // Rectus abdominis: paired bellies split by the midline and three tendons.
    const wall = bell(x.sub(0.034), 0.03)
      .mul(smoothstep(0.86, 0.95, y))
      .mul(smoothstep(1.215, 1.17, y));
    const dip = (at: number, slope: number) => bell(y.sub(at).sub(x.mul(slope)), 0.0065);
    const tendons = dip(1.052, 0.1).add(dip(1.108, 0.14)).add(dip(1.163, 0.2));
    const midline = bell(x, 0.006)
      .mul(smoothstep(0.98, 1.05, y))
      .mul(smoothstep(1.21, 1.17, y));
    const abdomen = wall.mul(3.4).sub(wall.mul(tendons).mul(4.2)).sub(midline.mul(2.4));
    const semilunar = bell(x.sub(0.071).sub(y.sub(1.08).mul(0.12)), 0.009)
      .mul(smoothstep(0.93, 0.98, y))
      .mul(smoothstep(1.19, 1.15, y))
      .mul(-2.2);
    const iliac = bell(y.sub(0.86).sub(x.mul(0.93)), 0.011)
      .mul(smoothstep(0.045, 0.075, x))
      .mul(smoothstep(0.145, 0.115, x))
      .mul(-2.8);
    const oblique = bell(y.sub(0.885).sub(x.mul(0.93)), 0.024)
      .mul(smoothstep(0.075, 0.105, x))
      .mul(1.8);
    const serratus = sin(y.sub(x.mul(0.8)).mul(210))
      .mul(bell(x.sub(0.145), 0.022))
      .mul(smoothstep(1.1, 1.14, y))
      .mul(smoothstep(1.235, 1.2, y))
      .mul(1.5);
    const male = female.oneMinus();
    const chest = bell(x.sub(0.085), 0.075)
      .mul(bell(y.sub(1.275), 0.055))
      .mul(5.2)
      .mul(male);
    const crease = bell(y.sub(1.2).sub(x.sub(0.03).max(0).mul(0.42)), 0.012)
      .mul(smoothstep(0.012, 0.04, x))
      .mul(smoothstep(0.165, 0.13, x))
      .mul(-3.2)
      .mul(male);
    const sternum = bell(x, 0.011)
      .mul(smoothstep(1.2, 1.23, y))
      .mul(smoothstep(1.37, 1.33, y))
      .mul(-2.2);
    const clavicle = bell(y.sub(1.383).sub(x.mul(0.07)), 0.009)
      .mul(smoothstep(0.02, 0.05, x))
      .mul(smoothstep(0.17, 0.13, x))
      .mul(2.6);
    const ahead = [semilunar, iliac, oblique, serratus, chest, crease, sternum, clavicle];
    h.addAssign(front.mul(ahead.reduce((sum, part) => sum.add(part), abdomen)));
    const spine = bell(x, 0.01)
      .mul(smoothstep(0.96, 1, y))
      .mul(smoothstep(1.36, 1.3, y))
      .mul(-3.4);
    const erector = bell(x.sub(0.033), 0.021)
      .mul(smoothstep(0.95, 1, y))
      .mul(smoothstep(1.25, 1.12, y))
      .mul(3.6);
    const edge = bell(x.sub(0.082).add(y.sub(1.29).mul(0.1)), 0.012)
      .mul(smoothstep(1.2, 1.24, y))
      .mul(smoothstep(1.36, 1.33, y))
      .mul(-1.8);
    const blade = edge.add(
      bell(x.sub(0.115), 0.034)
        .mul(bell(y.sub(1.29), 0.05))
        .mul(3),
    );
    const lat = bell(x.sub(0.125).sub(y.sub(1.16).mul(0.35)), 0.03)
      .mul(smoothstep(1.03, 1.1, y))
      .mul(smoothstep(1.27, 1.2, y))
      .mul(3.4);
    h.addAssign(back.mul(spine.add(erector).add(blade).add(lat)));
  });
  If(x.greaterThan(0.15).and(y.greaterThan(0.98)), () => {
    // Along the arm from the shoulder joint, in the scan's pose.
    const u = x.sub(0.176).mul(0.7).sub(y.sub(1.371).mul(0.714)).toVar();
    const v = x.sub(0.176).mul(0.714).add(y.sub(1.371).mul(0.7)).toVar();
    const w = z.add(0.018);
    const deltoid = bell(u.sub(0.045), 0.055)
      .mul(smoothstep(-0.01, 0.03, v))
      .mul(4.6)
      .sub(
        bell(u.sub(0.118), 0.014)
          .mul(smoothstep(0, 0.02, v))
          .mul(2.2),
      );
    const biceps = bell(u.sub(0.165), 0.05)
      .mul(smoothstep(0.005, 0.035, w))
      .mul(4.4);
    const triceps = bell(u.sub(0.135), 0.06)
      .mul(smoothstep(0, 0.03, w.negate()))
      .mul(3.6);
    const forearm = bell(u.sub(0.315), 0.05)
      .mul(smoothstep(0, 0.025, v))
      .mul(2.8);
    h.addAssign(
      deltoid
        .add(biceps)
        .add(triceps)
        .add(forearm)
        .mul(smoothstep(0.155, 0.19, x)),
    );
  });
  If(y.lessThan(0.86), () => {
    const v = x.sub(tsl.float(0.158).sub(y.sub(0.2).mul(0.075))).toVar();
    const f = smoothstep(0, 0.05, z.sub(0.01));
    const b = smoothstep(0, 0.045, z.add(0.015).negate());
    const medial = bell(v.add(0.034), 0.021)
      .mul(bell(y.sub(0.545), 0.045))
      .mul(4.6);
    const lateral = bell(v.sub(0.04), 0.026)
      .mul(bell(y.sub(0.63), 0.09))
      .mul(3.8);
    const rectus = bell(v, 0.026)
      .mul(bell(y.sub(0.67), 0.1))
      .mul(3);
    const patella = bell(vec3(v, y.sub(0.478), 0).length(), 0.024)
      .mul(2.4)
      .sub(bell(y.sub(0.507), 0.01).mul(bell(v, 0.03)).mul(1.4));
    const shin = bell(v.add(0.008), 0.008)
      .mul(smoothstep(0.12, 0.18, y))
      .mul(smoothstep(0.42, 0.38, y))
      .mul(1.3);
    const ham = bell(v.sub(0.026), 0.02)
      .add(bell(v.add(0.022), 0.02))
      .mul(bell(y.sub(0.62), 0.09))
      .mul(3.2);
    const calf = bell(v.add(0.02), 0.022)
      .mul(bell(y.sub(0.345), 0.06))
      .mul(4.2)
      .add(
        bell(v.sub(0.02), 0.02)
          .mul(bell(y.sub(0.365), 0.05))
          .mul(3.4),
      );
    const tendon = bell(v, 0.009)
      .mul(smoothstep(0.1, 0.14, y))
      .mul(smoothstep(0.24, 0.2, y))
      .mul(2);
    const thigh = f.mul(medial.add(lateral).add(rectus).add(patella).add(shin));
    h.addAssign(thigh.add(b.mul(ham.add(calf).add(tendon))).mul(smoothstep(0.86, 0.79, y)));
  });
  return h.mul(mix(1, 0.62, female));
}
