import * as THREE from "three/webgpu";
import type { BodyModel } from "../body/model.ts";
import type { Work } from "../body/work.ts";
import { garment } from "./garment.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { paintings } from "./paint.ts";
import { around, type Level, subdivide, triangles } from "./subdivide.ts";

const {
  abs,
  exp,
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

function mesh(count: number, quads: Uint32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3 * count), 3));
  geometry.setIndex(new THREE.BufferAttribute(triangles(quads), 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 3);
  return geometry;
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
  private readonly quads: N;
  private readonly from: N;
  private readonly faces: N;
  /** Work space of the refinement, one body at a time. */
  private readonly middle: THREE.StorageBufferAttribute;

  private constructor(one: Level, two: Level) {
    this.count = two.count;
    this.coarseCount = one.count;
    this.fine = mesh(two.count, two.quads);
    this.caster = mesh(one.count, one.quads);
    this.one = matrix(one);
    this.two = matrix(two);
    const near = around(two.quads, two.count);
    this.quads = storage(new THREE.StorageBufferAttribute(two.quads, 4), "uvec4").toReadOnly();
    this.from = storage(new THREE.StorageBufferAttribute(near.offset, 1), "uint").toReadOnly();
    this.faces = storage(new THREE.StorageBufferAttribute(near.face, 1), "uint").toReadOnly();
    this.middle = buffer(one.count);
    this.rest = buffer(two.count);
    this.restNormal = buffer(two.count);
    this.paint = buffer(two.count);
    this.finger = buffer(two.count);
  }

  static *create(model: BodyModel, renderer: THREE.WebGPURenderer): Work<Weave> {
    const one = yield* subdivide(model.skinQuads, model.skinCount);
    const two = yield* subdivide(one.quads, one.count);
    const weave = new Weave(one, two);
    yield;
    const { rest, paint, finger } = paintings(model);
    yield;
    for (const [values, to] of [
      [rest, weave.rest],
      [paint, weave.paint],
      [finger, weave.finger],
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

  /** The pass that finds the fine mesh's normals. */
  normals(of: THREE.StorageBufferAttribute, to: THREE.StorageBufferAttribute): N {
    const P = four(of);
    const out = four(to);
    const { from, faces, quads } = this;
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
      out.element(instanceIndex).assign(vec4(normalize(sum.add(vec3(0, 1e-12, 0))), 0));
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
  /** 0 at 20 years, 1 at 80. */
  age: Uniform<number>;
  /** 1 with a sports top. */
  topped: Uniform<number>;
}

/** One person's skin on the GPU: control points in, a million shaded triangles out. */
export class Surface {
  readonly position: THREE.StorageBufferAttribute;
  readonly normal: THREE.StorageBufferAttribute;
  readonly traits: THREE.StorageBufferAttribute;
  /** The half-refined mesh, which casts the shadows. */
  readonly coarse: THREE.StorageBufferAttribute;

  constructor(
    renderer: THREE.WebGPURenderer,
    weave: Weave,
    shape: { skin: Float32Array; traits: Float32Array<ArrayBuffer> },
    relief: Relief,
  ) {
    const { count } = weave;
    this.position = buffer(count);
    this.normal = buffer(count);
    this.traits = buffer(count);
    this.coarse = buffer(weave.coarseCount);
    const smooth = buffer(count);
    const skin = shape.skin.slice(0, shape.traits.length);
    const control = new THREE.StorageBufferAttribute(skin, 4);
    const traits = new THREE.StorageBufferAttribute(shape.traits, 4);
    const passes = [
      ...weave.refined(traits, this.traits),
      ...weave.refined(control, smooth, this.coarse),
      weave.normals(smooth, this.normal),
      this.emboss(weave, smooth, relief),
      weave.normals(this.position, this.normal),
    ];
    for (const pass of passes) void renderer.compute(pass as never);
  }

  /** Lays the fine relief on the smooth body: muscle, soft tissue, navel, cloth and nails. */
  private emboss(weave: Weave, smooth: THREE.StorageBufferAttribute, relief: Relief): N {
    const { female, age, topped } = relief;
    return Fn(() => {
      const p = four(smooth).element(instanceIndex).toVar();
      const normal = four(this.normal).element(instanceIndex).xyz;
      const rest = four(weave.rest).element(instanceIndex).toVar();
      const r = rest.xyz;
      const t = four(this.traits).element(instanceIndex);
      const h = muscles(r, female).mul(t.y).mul(0.001).toVar();
      // Fat lobules press through where the layer is thick.
      const thick = smoothstep(14, 45, t.x);
      const lower = smoothstep(1.02, 0.86, r.y).mul(smoothstep(0.42, 0.55, r.y));
      const belly = smoothstep(1.15, 1.02, r.y).mul(0.35);
      const lumps = mx_noise_float(r.mul(vec3(46, 38, 46)))
        .mul(0.6)
        .add(mx_noise_float(r.mul(vec3(88, 70, 88)).add(7)).mul(0.4));
      h.addAssign(
        lumps
          .mul(thick)
          .mul(lower.max(belly))
          .mul(mix(0.35, 1, female))
          .mul(mix(0.4, 1.25, age))
          .mul(0.0017),
      );
      // The navel sits deeper where there is more fat around it.
      const nx = r.x.div(0.0062);
      const ny = r.y.sub(1.0165).div(0.0078);
      const nd = nx.mul(nx).add(ny.mul(ny));
      const ahead = smoothstep(0.1, 0.13, r.z);
      const bowl = exp(nd.negate()).mul(ahead);
      h.subAssign(bowl.mul(smoothstep(4, 45, t.x).mul(0.0085).add(0.0055)));
      h.addAssign(exp(nd.sqrt().sub(1.75).div(0.7).pow(2).negate()).mul(ahead).mul(0.0006));
      // Cloth bridges fine relief, and its elastic sinks into soft tissue.
      const worn = garment(rest, topped);
      h.assign(mix(h, h.mul(0.3), worn.cover));
      h.addAssign(worn.cover.mul(0.0011));
      h.subAssign(worn.band.mul(smoothstep(6, 40, t.x).mul(0.0036).add(0.0005)));
      const tip = four(weave.finger).element(instanceIndex);
      h.addAssign(smoothstep(1.08, 0.95, max(abs(tip.x), abs(tip.y))).mul(0.00025));
      four(this.position)
        .element(instanceIndex)
        .assign(vec4(p.xyz.add(normal.mul(h)), 1));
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
