import * as THREE from "three/webgpu";
import { retractBareFeet } from "../body/feet.ts";
import type { BodyModel } from "../body/model.ts";
import type { Work } from "../body/work.ts";
import { blank } from "./blank.ts";
import { garment } from "./garment.ts";
import { mottled, specked } from "./mottle.ts";
import { type N, projectNematicTensor, tangentBasis, tsl, type Uniform } from "./nodes.ts";
import { around, type Level, subdivide, triangles } from "./subdivide.ts";

export { retractBareFeet };

const {
  abs,
  exp,
  float,
  Fn,
  If,
  instanceIndex,
  Loop,
  max,
  mix,
  mx_noise_float,
  normalize,
  sin,
  smoothstep,
  storage,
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

function mesh(count: number, indices: Uint32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3 * count), 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 3);
  return geometry;
}

/** Pure CPU Catmull-Clark topology, reusable across Studio instances in tab memory. */
interface MeshTopology {
  readonly baseCount: number;
  readonly one: Level;
  readonly two: Level;
  readonly near: { readonly offset: Uint32Array; readonly face: Uint32Array };
  readonly fineIndex: Uint32Array;
  readonly coarseIndex: Uint32Array;
}
/** The same with what is painted on the template. */
export interface WeaveTopology extends MeshTopology {
  readonly rest: Float32Array<ArrayBuffer>;
  readonly paint: Float32Array<ArrayBuffer>;
  readonly finger: Float32Array<ArrayBuffer>;
}

/** Builds the static Catmull-Clark subdivision tables once per tab, for which the mesh alone will do. */
export function* buildMeshTopology(quads: Uint32Array, count: number): Work<MeshTopology> {
  const one = yield* subdivide(quads, count);
  const two = yield* subdivide(one.quads, one.count);
  yield;
  const near = around(two.quads, two.count);
  const fineIndex = triangles(two.quads);
  // Base-level quads indexed into level-1 smoothed vertices [0 .. count-1]: exact smooth surface, 4x fewer shadow tris.
  const coarseIndex = triangles(quads);
  return { baseCount: count, one, two, near, fineIndex, coarseIndex };
}

/**
 * What all skins share: how the mesh refines twice, to half a million
 * points, and what is painted on the template once.
 */
export class Weave {
  readonly fine: THREE.BufferGeometry;
  readonly caster: THREE.BufferGeometry;
  readonly count: number;
  readonly coarseCount: number;
  /** Template position, and in w whether it is an arm. */
  readonly rest: THREE.StorageBufferAttribute;
  /** Direction of the template's skin, so textures never smear when it stretches. */
  readonly restNormal: THREE.StorageBufferAttribute;
  readonly paint: THREE.StorageBufferAttribute;
  readonly finger: THREE.StorageBufferAttribute;
  private readonly one: Matrix;
  private readonly two: Matrix;
  /** The fine mesh's quads: `fine` splits number q into its triangles 2q and 2q + 1. */
  readonly quads: THREE.StorageBufferAttribute;
  private readonly from: N;
  private readonly faces: N;
  /** Work space of the refinement, one body at a time: half and fully refined, before any relief. */
  private readonly middle: THREE.StorageBufferAttribute;
  readonly smooth: THREE.StorageBufferAttribute;
  /** Shared L2 scratch buffers for dynamic skin strain `(stretch, compress, mxx, myy)` and `(mxy, myz, mzx, w)`. */
  readonly strain: THREE.StorageBufferAttribute;
  readonly strainDir: THREE.StorageBufferAttribute;

  private constructor(topology: WeaveTopology, renderer: THREE.WebGPURenderer) {
    const { baseCount, one, two, near, fineIndex, coarseIndex } = topology;
    this.count = two.count;
    this.coarseCount = one.count;
    this.fine = mesh(two.count, fineIndex);
    this.caster = mesh(baseCount, coarseIndex);
    this.one = matrix(one);
    this.two = matrix(two);
    this.quads = new THREE.StorageBufferAttribute(two.quads, 4);
    this.from = storage(new THREE.StorageBufferAttribute(near.offset, 1), "uint").toReadOnly();
    this.faces = storage(new THREE.StorageBufferAttribute(near.face, 1), "uint").toReadOnly();
    this.middle = blank(renderer, one.count);
    this.smooth = blank(renderer, two.count);
    this.strain = blank(renderer, two.count);
    this.strainDir = blank(renderer, two.count);
    this.rest = blank(renderer, two.count);
    this.restNormal = blank(renderer, two.count);
    this.paint = blank(renderer, two.count);
    this.finger = blank(renderer, two.count);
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

  /** The passes that refine control points to the fine mesh. */
  refined(
    from: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    coarse = this.middle,
  ): N[] {
    return [refine(this.one, from, coarse), refine(this.two, coarse, to)];
  }

  /** The pass that finds the fine mesh's normals, optionally preserving the existing `.w` payload. */
  normals(
    of: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    preserveW = false,
  ): N {
    const P = four(of);
    const out = four(to);
    const { from, faces } = this;
    const quads = storage(this.quads, "uvec4").toReadOnly();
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
          const q = quads.element(faces.element(i)).toVar();
          const across = P.element(q.z).xyz.sub(P.element(q.x).xyz);
          sum.addAssign(across.cross(P.element(q.w).xyz.sub(P.element(q.y).xyz)));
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

export interface Relief {
  /** 0 a man's muscle outline, 1 a woman's. */
  female: Uniform<number>;
  /** 0 male pelvic anatomy, 1 female pelvic anatomy (follows explicit anatomy independently of body proportions). */
  femalePelvis: Uniform<number>;
  /** 0 at 20 years, 1 at 80. */
  age: Uniform<number>;
  /** 1 with a sports top (when clothed). */
  topped: Uniform<number>;
  /** 0 bare anatomy, 1 wearing training clothes and socks. */
  clothed: Uniform<number>;
  /** Canonical template bilateral nipple apexes: (leftX > 0, leftY, -rightX > 0, rightY). */
  nipples: Uniform<THREE.Vector4>;
  /** Canonical template areola radius in metres (before physiological contraction). */
  areolaRadius: Uniform<number>;
  /** 0 flat chest, 1 full female breast. */
  bust: Uniform<number>;
  /** Inframammary crease prominence multiplier (0.65 shallow athletic to 1.55 deep bell/relaxed). */
  breastFold: Uniform<number>;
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
  /** Stable per-person offset so freckles, moles, veins and mottling are unique to each person. */
  seed: Uniform<THREE.Vector3>;
}

/** The place on the template a person's own noises are read at. */
export const personal = (rest: N, { seed }: Pick<Relief, "seed">): N => rest.add(seed.mul(0.11));

/** One person's skin on the GPU: control points in, a million shaded triangles out. */
export class Surface {
  /** With `mottled` in w. */
  readonly position: THREE.StorageBufferAttribute;
  /** With `specked` in w. */
  readonly normal: THREE.StorageBufferAttribute;
  readonly traits: THREE.StorageBufferAttribute;
  /** The half-refined mesh, which casts the shadows. */
  readonly coarse: THREE.StorageBufferAttribute;
  /** Exposed L0 bare skin and strain control buffers so `GpuDynamics` writes directly with zero copy. */
  readonly bareControl: THREE.StorageBufferAttribute;
  readonly strainControl: THREE.StorageBufferAttribute;
  readonly strainDirControl: THREE.StorageBufferAttribute;
  private readonly controls: Readonly<
    Record<"bare" | "clothed" | "traits" | "strain" | "strainDir", THREE.StorageBufferAttribute>
  >;
  private readonly traitPasses: readonly N[];
  private readonly strainPasses: readonly N[];
  private readonly mottlePass: N;
  private readonly barePasses: readonly N[];
  private readonly clothedPasses: readonly N[];
  private readonly model: BodyModel;

  /** A surface with no shape yet: `wear` gives it one. */
  constructor(renderer: THREE.WebGPURenderer, weave: Weave, model: BodyModel, relief: Relief) {
    const { count } = weave;
    this.model = model;
    this.position = blank(renderer, count);
    this.normal = blank(renderer, count);
    this.traits = blank(renderer, count);
    this.coarse = blank(renderer, weave.coarseCount);
    this.controls = {
      bare: buffer(model.skinCount),
      clothed: buffer(model.skinCount),
      traits: buffer(model.skinCount),
      strain: buffer(model.skinCount),
      strainDir: buffer(model.skinCount),
    };
    this.bareControl = this.controls.bare;
    this.strainControl = this.controls.strain;
    this.strainDirControl = this.controls.strainDir;
    this.traitPasses = weave.refined(this.controls.traits, this.traits);
    this.strainPasses = [
      ...weave.refined(this.controls.strain, weave.strain),
      ...weave.refined(this.controls.strainDir, weave.strainDir),
    ];
    // Static per-person template mottle/speck noise + lossless 8-bit openness packing into `traits.w`
    // (low 8 bits = openness, mid 6 bits = stretch, next 6 bits = compress, top 4 bits = principal stretch bin).
    const traitsRW = four(this.traits);
    this.mottlePass = Fn(() => {
      const p = personal(four(weave.rest).element(instanceIndex).xyz, relief).toVar();
      four(this.position)
        .element(instanceIndex)
        .assign(vec4(0, 0, 0, mottled(p)));
      four(this.normal)
        .element(instanceIndex)
        .assign(vec4(0, 0, 0, specked(p)));
      const t = traitsRW.element(instanceIndex).toVar();
      const openByte = t.w.clamp(0, 1).mul(255).add(0.5).toUint().toFloat();
      traitsRW.element(instanceIndex).assign(vec4(t.xyz, openByte));
      return undefined;
    })().compute(count);
    const packStrain = this.packStrain(weave, relief);
    const build = (control: THREE.StorageBufferAttribute): readonly N[] => [
      ...weave.refined(control, weave.smooth, this.coarse),
      weave.normals(weave.smooth, this.normal, true),
      this.emboss(weave, weave.smooth, relief),
      packStrain,
      weave.normals(this.position, this.normal, true),
    ];
    this.barePasses = build(this.controls.bare);
    this.clothedPasses = build(this.controls.clothed);
  }

  /** Puts on a body; `update` then refines it. */
  wear(
    renderer: THREE.WebGPURenderer,
    {
      skin,
      clothedSkin,
      traits,
    }: Readonly<Record<"skin" | "clothedSkin" | "traits", Float32Array>>,
  ): void {
    const { controls } = this;
    // The eyes come after the skin and have a mesh of their own.
    const bare = skin.slice(0, traits.length);
    retractBareFeet(this.model, bare);
    controls.bare.array.set(bare);
    controls.clothed.array.set(clothedSkin.subarray(0, traits.length));
    controls.traits.array.set(traits);
    (controls.strain.array as Float32Array).fill(0);
    (controls.strainDir.array as Float32Array).fill(0);
    for (const control of Object.values(controls)) control.needsUpdate = true;
    for (const pass of this.traitPasses) void renderer.compute(pass as never);
    for (const pass of this.strainPasses) void renderer.compute(pass as never);
    void renderer.compute(this.mottlePass as never);
  }

  /** Restores static standing bare skin & zero strain after returning to `Still` mode. */
  restoreStill(renderer: THREE.WebGPURenderer, skin: Float32Array, traitsLen: number): void {
    const bare = skin.slice(0, traitsLen);
    retractBareFeet(this.model, bare);
    this.controls.bare.array.set(bare);
    (this.controls.strain.array as Float32Array).fill(0);
    (this.controls.strainDir.array as Float32Array).fill(0);
    this.controls.bare.needsUpdate = true;
    this.controls.strain.needsUpdate = true;
    this.controls.strainDir.needsUpdate = true;
    this.update(renderer, false);
  }

  /** All that is computed to dress a body so, for `Darkroom.prepare`. */
  passes(clothed: boolean): THREE.ComputeNode[] {
    const passes = [
      ...this.traitPasses,
      ...this.strainPasses,
      this.mottlePass,
      ...(clothed ? this.clothedPasses : this.barePasses),
    ];
    return passes as unknown as THREE.ComputeNode[];
  }

  /** Recomputes bare or clothed subdivided geometry, strain packing, and normals in one batched GPU submit (~1.5 ms). */
  update(renderer: THREE.WebGPURenderer, clothed: boolean): void {
    const passes = clothed ? this.clothedPasses : [...this.strainPasses, ...this.barePasses];
    void renderer.compute(passes as never);
  }

  /** Gives back what this surface holds on the graphics chip; the weave stays with the studio. */
  dispose(): void {
    for (const pass of [
      ...this.traitPasses,
      ...this.strainPasses,
      this.mottlePass,
      ...this.barePasses,
      ...this.clothedPasses,
    ]) {
      (pass as unknown as THREE.ComputeNode).dispose();
    }
    const { position, normal, traits, coarse, controls } = this;
    for (const held of [position, normal, traits, coarse, ...Object.values(controls)]) {
      held.dispose();
    }
  }

  /** Lays fine anatomical relief on the smooth body: muscles, chest, pelvis, glutes, feet, cloth and nails. */
  private emboss(weave: Weave, smoothBuf: THREE.StorageBufferAttribute, relief: Relief): N {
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
      areolaDome,
      nippleInvert,
      areolaContract,
      vulvaOuter,
    } = relief;
    const sq = (v: N) => v.mul(v);
    const posBuf = four(this.position);
    const traitsBuf = four(this.traits).toReadOnly();
    return Fn(() => {
      const p = four(smoothBuf).element(instanceIndex).toVar();
      const normal = four(this.normal).element(instanceIndex).xyz;
      const rest = four(weave.rest).element(instanceIndex).toVar();
      const r = rest.xyz;
      const t = traitsBuf.element(instanceIndex).toVar();
      const bare = clothed.oneMinus();
      const trunk = smoothstep(0.55, 0.45, rest.w).toVar();
      const h = muscles(r, female).mul(t.y).mul(0.001).toVar();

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
          const nipR2 = sq(nipDx).add(sq(nipDy));
          const effAreolaR = max(areolaRadius.mul(areolaContract), float(0.008));
          const areolaW2 = max(sq(effAreolaR.mul(0.76)), float(0.00008));
          const areolaLift = exp(nipR2.div(areolaW2).negate()).mul(areolaDome);
          const invertIndent = exp(nipR2.div(sq(float(0.0052))).negate()).mul(nippleInvert);
          h.addAssign(areolaLift.sub(invertIndent).mul(nipFront).mul(bareChest));
        },
      );

      // Bare-only anatomical sculpting (uniform-coherent skip when clothed = 1).
      If(bare.greaterThan(0), () => {
        // Shape-calibrated female inframammary crease along the lower breast-ribcage junction.
        If(
          bust
            .greaterThan(0)
            .and(trunk.greaterThan(0))
            .and(r.z.greaterThan(0.05))
            .and(t.z.greaterThan(0.001)),
          () => {
            const underBreast = smoothstep(0.001, 0.012, t.z)
              .mul(smoothstep(0.024, 0.007, t.z))
              .mul(smoothstep(nipY.sub(0.024), nipY.sub(0.068), r.y))
              .mul(smoothstep(0.05, 0.1, r.z))
              .mul(trunk);
            h.subAssign(underBreast.mul(bust).mul(breastFold).mul(bare).mul(0.0014));
          },
        );

        // Bare gluteal, pelvic, inguinal, and perianal sculpting (trunk pelvic band only).
        If(trunk.greaterThan(0).and(r.y.greaterThan(0.66)).and(r.y.lessThan(1.02)), () => {
          If(r.z.lessThan(-0.015), () => {
            const backPelvis = smoothstep(-0.015, -0.055, r.z).mul(trunk);
            const cleftBand = smoothstep(0.735, 0.77, r.y).mul(smoothstep(0.94, 0.89, r.y));
            const intergluteal = exp(sq(r.x.div(0.0165)).negate())
              .mul(cleftBand)
              .mul(backPelvis);
            h.subAssign(intergluteal.mul(mix(0.01, 0.013, female)).mul(bare));
            const gluteCheek = exp(
              sq(abs(r.x).sub(0.082).div(0.056))
                .add(sq(r.y.sub(0.835).div(0.068)))
                .negate(),
            )
              .mul(smoothstep(-0.04, -0.085, r.z))
              .mul(trunk);
            h.addAssign(gluteCheek.mul(mix(0.0022, 0.0042, female)).mul(bare));
            const foldY = float(0.758).add(abs(r.x).sub(0.02).max(0).mul(0.14));
            const infragluteal = exp(sq(r.y.sub(foldY).div(0.011)).negate())
              .mul(smoothstep(0.015, 0.045, abs(r.x)))
              .mul(smoothstep(0.165, 0.115, abs(r.x)))
              .mul(smoothstep(-0.03, -0.07, r.z))
              .mul(trunk);
            h.subAssign(infragluteal.mul(mix(0.0024, 0.0038, female)).mul(bare));
            const dimples = exp(
              sq(abs(r.x).sub(0.042).div(0.011))
                .add(sq(r.y.sub(0.942).div(0.012)))
                .negate(),
            )
              .mul(smoothstep(-0.04, -0.08, r.z))
              .mul(trunk);
            h.subAssign(dimples.mul(0.0018).mul(bare));
            const perianal = exp(
              sq(r.x.div(0.0085))
                .add(sq(r.y.sub(0.784).div(0.01)))
                .add(sq(r.z.add(0.044).div(0.014)))
                .negate(),
            )
              .mul(trunk)
              .mul(bare);
            h.subAssign(perianal.mul(0.0022));
          });

          // Bilateral inguinal V-creases (mons/groin boundary).
          If(r.z.greaterThan(0.055), () => {
            const ingT = r.y.sub(0.768).div(0.155).clamp(0, 1);
            const ingX = mix(float(0.024), float(0.118), ingT);
            const inguinal = exp(sq(abs(r.x).sub(ingX).div(0.009)).negate())
              .mul(smoothstep(0.76, 0.785, r.y))
              .mul(smoothstep(0.93, 0.88, r.y))
              .mul(smoothstep(0.055, 0.095, r.z))
              .mul(trunk);
            h.subAssign(inguinal.mul(mix(0.0018, 0.0024, female)).mul(bare));
          });

          // Seamless female bare pelvic anatomy sculpted directly into the body mesh across all 8 vulva
          // shapes (matched 1:1 with groom.ts `femaleLift`).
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
                .mul(smoothstep(0.085, 0.118, r.z))
                .mul(trunk);
              const vulvaZone = smoothstep(zLo, zLo.add(0.018), r.z)
                .mul(smoothstep(zHi, zHi.sub(0.019), r.z))
                .mul(smoothstep(0.814, 0.79, r.y))
                .mul(trunk);
              const upperPart = smoothstep(0.062, 0.108, r.z).mul(
                max(float(0), majSpread.sub(0.98)),
              );
              const majCenterX = float(0.0112).add(spread01.mul(0.0084)).add(upperPart.mul(0.0042));
              const majWidth = float(0.0108).add(majFull.sub(0.75).clamp(0, 0.8).mul(0.0038));
              const labiaMajora = exp(sq(abs(r.x).sub(majCenterX).div(majWidth)).negate()).mul(
                vulvaZone,
              );
              const cleftWidth = float(0.0038).add(spread01.mul(0.0054)).add(upperPart.mul(0.0028));
              const pudendalCleft = exp(sq(r.x.div(cleftWidth)).negate()).mul(vulvaZone);
              const cleftDepth = float(0.0064).add(spread01.mul(0.0048));
              h.addAssign(
                mons
                  .mul(0.0046)
                  .mul(monsFull)
                  .add(labiaMajora.mul(0.0056).mul(majFull))
                  .sub(pudendalCleft.mul(cleftDepth))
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

      const keepMottle = posBuf.element(instanceIndex).w;
      posBuf.element(instanceIndex).assign(vec4(p.xyz.add(normal.mul(h)), keepMottle));
      return undefined;
    })().compute(weave.count);
  }

  /**
   * Projects the Catmull-Clark refined 3D symmetric nematic strain tensor into each L2 vertex's
   * canonical rest tangent frame and packs `(openness 8b, stretch 6b, compress 6b, angleBin 4b)`
   * into `traits.w` (4 storage buffers: `weave.strain`, `weave.strainDir`, `weave.restNormal`, `traits`).
   */
  private packStrain(weave: Weave, relief: Relief): N {
    const { clothed } = relief;
    const traitsBuf = four(this.traits);
    const strainBuf = four(weave.strain).toReadOnly();
    const strainDirBuf = four(weave.strainDir).toReadOnly();
    const restNormBuf = four(weave.restNormal).toReadOnly();
    return Fn(() => {
      const bare = clothed.oneMinus();
      const t = traitsBuf.element(instanceIndex).toVar();
      const openByte = t.w.toUint().mod(256).toFloat();
      const sA = strainBuf.element(instanceIndex).toVar();
      const sB = strainDirBuf.element(instanceIndex).toVar();
      const nRest = normalize(restNormBuf.element(instanceIndex).xyz).toVar();
      const { tU, tV } = tangentBasis(nRest);
      const mzz = max(float(0), sB.w.sub(sA.z).sub(sA.w));
      const ang = projectNematicTensor(vec3(sA.z, sA.w, mzz), sB.xyz, tU, tV);
      const strQ = sA.x.mul(bare).clamp(0, 1).mul(63).add(0.5).toUint().toFloat();
      const cmpQ = sA.y.mul(bare).clamp(0, 1).mul(63).add(0.5).toUint().toFloat();
      const angQ = ang.div(Math.PI).mul(bare).mul(16).add(0.5).toUint().mod(16).toFloat();
      traitsBuf
        .element(instanceIndex)
        .assign(
          vec4(t.xyz, openByte.add(strQ.mul(256)).add(cmpQ.mul(16384)).add(angQ.mul(1048576))),
        );
      return undefined;
    })().compute(weave.count);
  }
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
