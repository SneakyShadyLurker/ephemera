import { type FigureSpec, faceValues } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { BROW, type Lashes, type Lid, UPPER_LASH } from "../body/brows.ts";
import { sampleIdentity } from "../body/face.ts";
import { type BodyModel, clamp, inRegion, smooth } from "../body/model.ts";
import { SUN } from "./daylight.ts";
import { BrowLighting, StudioLighting } from "./light.ts";
import { motionOutput, type N, tsl, type Uniform } from "./nodes.ts";
import { triangles } from "./subdivide.ts";
import { reflection } from "./sunlight.ts";
import { mountedMotion } from "./visible.ts";

const {
  abs,
  attribute,
  cameraPosition,
  float,
  mix,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  mx_fractal_noise_float,
  mx_noise_float,
  positionLocal,
  smoothstep,
  texture,
  varying,
  vec2,
  vec3,
  vec4,
} = tsl;

const RINGS = 6;
const SIDES = 3;

/** Something on the face: there before the body is, and in its place once it is given the skin. */
export interface Feature {
  mesh: THREE.Mesh;
  /** `skin` holds four numbers per vertex, eyes included. */
  wear(skin: Float32Array, closure: Float32Array): void;
}

function facialPosition(
  blink: Uniform<number>,
  expression: Uniform<THREE.Vector3>,
  sides: Uniform<THREE.Vector2>,
): N {
  const rest = attribute("position", "vec3");
  const side = rest.x.mul(80).clamp(-1, 1);
  return rest
    .add(attribute("closedDelta", "vec3").mul(blink.sub(0.13)))
    .add(attribute("smileDelta", "vec3").mul(expression.x.add(side.mul(sides.x))))
    .add(attribute("browDelta", "vec3").mul(expression.y.add(side.mul(sides.y))))
    .add(attribute("jawDelta", "vec3").mul(expression.z));
}

const jawPosition = (expression: Uniform<THREE.Vector3>) =>
  attribute("position", "vec3").add(attribute("mandible", "vec3").mul(expression.z));

/** Reapply the same local deformations at the last displayed expression, before the mount moves. */
export function trackFeature(
  mesh: THREE.Mesh,
  blink: Uniform<number>,
  expression: Uniform<THREE.Vector3>,
  sides: Uniform<THREE.Vector2>,
): void {
  const { geometry } = mesh;
  const lids = geometry.hasAttribute("closedDelta");
  const jaw = geometry.hasAttribute("mandible");
  const priorBlink = lids ? tsl.uniform(blink.value) : null;
  const priorExpression = lids || jaw ? tsl.uniform(expression.value.clone()) : null;
  const priorSides = lids ? tsl.uniform(sides.value.clone()) : null;
  const previous = priorBlink
    ? facialPosition(priorBlink, priorExpression!, priorSides!)
    : jaw
      ? jawPosition(priorExpression!)
      : positionLocal;
  const motion = mountedMotion(() => {
    if (priorBlink) priorBlink.value = blink.value;
    priorSides?.value.copy(sides.value);
    priorExpression?.value.copy(expression.value);
  });
  (mesh.material as THREE.NodeMaterial).mrtNode = motionOutput(
    motion.drawn(previous),
    "historyOnly",
  );
  motion.track(mesh);
}

/** Brows and lashes as fine tapered tubes that follow exact weighted `model.closed` lid margins on blink. */
export function browMesh(
  lashes: Lashes,
  hair: Uniform<THREE.Vector3>,
  pixel: Uniform<number>,
  blink: Uniform<number>,
  model: BodyModel,
  expression: Uniform<THREE.Vector3>,
  sides: Uniform<THREE.Vector2>,
): Feature {
  const { count, root, weight, shape, kind } = lashes;
  const points = count * RINGS * SIDES;
  const position = new Float32Array(3 * points);
  const normal = new Float32Array(3 * points);
  const fibre = new Float32Array(3 * points); // radius, shade and lash flag
  const index: number[] = [];
  // Every root follows the same barycentric mixture of actions as the underlying skin.
  const delta = (
    values: Float32Array | Int16Array,
    scale = 1,
    closure?: Float32Array,
    out = new THREE.BufferAttribute(new Float32Array(3 * points), 3),
  ) => {
    const data = out.array;
    for (let i = 0; i < count; i++) {
      for (let axis = 0; axis < 3; axis++) {
        let shift = 0;
        for (let j = 3 * i; j < 3 * i + 3; j++) {
          shift +=
            weight[j]! *
            (values[3 * root[j]! + axis]! * scale +
              (axis === 1 && closure ? closure[root[j]!]! : 0));
        }
        for (let k = 0; k < RINGS * SIDES; k++) {
          data[3 * (i * RINGS * SIDES + k) + axis] = shift;
        }
      }
    }
    out.needsUpdate = true;
    return out;
  };
  const u = new THREE.Vector3(),
    v = new THREE.Vector3(),
    outward = new THREE.Vector3();
  const grow = (skin: Float32Array, i: number) => {
    const base = i * RINGS * SIDES;
    const type = kind[i]!;
    const [length, bend] = [shape[6 * i + 3]!, shape[6 * i + 4]!];
    const p: [number, number, number] = [0, 0, 0];
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) p[k]! += weight[3 * i + j]! * skin[4 * root[3 * i + j]! + k]!;
    }
    const d: [number, number, number] = [shape[6 * i]!, shape[6 * i + 1]!, shape[6 * i + 2]!];
    if (type === BROW) {
      // Grow sideways in this person's tangent plane, including at the
      // temple where a comb parallel to the image would leave the skin.
      const a = 4 * root[3 * i]!,
        b = 4 * root[3 * i + 1]!,
        c = 4 * root[3 * i + 2]!;
      const edge = (axis: THREE.Vector3, to: number) =>
        axis.set(skin[to]! - skin[a]!, skin[to + 1]! - skin[a + 1]!, skin[to + 2]! - skin[a + 2]!);
      outward.crossVectors(edge(u, b), edge(v, c)).normalize();
      if (outward.z < 0) outward.negate();
      if (outward.z < 1e-5) outward.set(0, 0, 1);
      u.set(outward.z, 0, -outward.x).normalize();
      v.crossVectors(outward, u);
      u.multiplyScalar(d[0])
        .addScaledVector(v, d[1])
        .addScaledVector(outward, d[2] * 0.74);
      u.toArray(d);
      p[0] += outward.x * 0.00019;
      p[1] += outward.y * 0.00019;
      p[2] += outward.z * 0.00019;
    } else if (type === UPPER_LASH) d[1] -= 0.05;
    for (let r = 0; r < RINGS; r++) {
      const l = Math.hypot(...d);
      const [ux, uy, uz] = [d[0] / l, d[1] / l, d[2] / l];
      // Any two directions across the strand.
      const flat = Math.hypot(uz, ux) || 1;
      const [sx, sz] = [uz / flat, -ux / flat];
      const [tx, ty, tz] = [uy * sz, uz * sx - ux * sz, -uy * sx];
      const wide = fibre[3 * (base + r * SIDES)]!;
      for (let q = 0; q < SIDES; q++) {
        const c = Math.cos((2 * Math.PI * q) / SIDES);
        const e = Math.sin((2 * Math.PI * q) / SIDES);
        const at = base + r * SIDES + q;
        const n = [c * sx + e * tx, e * ty, c * sz + e * tz];
        for (let k = 0; k < 3; k++) {
          position[3 * at + k] = p[k]! + wide * n[k]!;
          normal[3 * at + k] = n[k]!;
        }
      }
      const step = length / (RINGS - 1);
      p[0] += ux * step;
      p[1] += uy * step;
      p[2] += uz * step;
      if (type === BROW) {
        d[0] -= bend * 0.19 * outward.x;
        d[1] -= bend * 0.19 * outward.y;
        d[2] -= bend * 0.19 * outward.z;
      } else d[1] += bend * 0.22;
    }
  };
  for (let at = 0; at < points; at++) {
    const i = Math.floor(at / (RINGS * SIDES));
    const r = Math.floor(at / SIDES) % RINGS;
    const taper = 1 - r / (RINGS - 1);
    fibre[3 * at] = shape[6 * i + 5]! * taper ** 0.62 * (1 - 0.25 * taper) + 0.000004;
    fibre[3 * at + 1] = ((i * 0.618) % 1) * 0.6 + (r / RINGS) * 0.4;
    fibre[3 * at + 2] = kind[i] === BROW ? 0 : 1;
    if (r + 1 === RINGS) continue;
    const b = at - (at % SIDES) + ((at + 1) % SIDES);
    index.push(at, b, at + SIDES, b, b + SIDES, at + SIDES);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  const closed = new THREE.BufferAttribute(new Float32Array(3 * points), 3);
  geometry.setAttribute("closedDelta", closed);
  geometry.setAttribute("smileDelta", delta(model.facial.actions[0]));
  geometry.setAttribute("browDelta", delta(model.facial.actions[1]));
  geometry.setAttribute("jawDelta", delta(model.facial.actions[2]));
  geometry.setAttribute("fibre", new THREE.BufferAttribute(fibre, 3));
  geometry.setIndex(index);
  const material = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.4,
    transparent: true,
    depthWrite: false,
  });
  // Brows run darker than scalp hair, and lashes rich dark keratin for crisp eye framing.
  const brow = hair.mul(0.46).add(vec3(0.0035, 0.0026, 0.0022));
  const dark = hair.mul(0.044).add(vec3(0.003, 0.0024, 0.002));
  const set = material as unknown as Record<string, N>;
  // Displace every upper & lower lash by its exact weighted `model.closed` root delta (`blink - 0.13` relative to relaxed rest).
  const here = facialPosition(blink, expression, sides).toVar();
  // Spread subpixel tubes over one pixel while preserving their projected coverage.
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const extra = eye.sub(here).length().mul(pixel).mul(0.65).min(0.001).toVar();
  const strand = attribute("fibre", "vec3");
  const width = strand.x;
  set.positionNode = here.add(attribute("normal", "vec3").mul(extra));
  set.opacityNode = varying(width.div(width.add(extra)), "vCoverage");
  const tint = varying(strand.yz, "vTint");
  set.colorNode = mix(brow, dark, tint.y).mul(tint.x.mul(0.65).add(0.62));
  set.specularIntensityNode = float(0.55);
  material.userData.shadowMode = "browVeil";
  material.setupLightingModel = () => new BrowLighting() as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  const wear = (skin: Float32Array, closure: Float32Array) => {
    delta(model.closed.values, model.closed.step, closure, closed);
    for (let i = 0; i < count; i++) grow(skin, i);
    for (const name of ["position", "normal"]) geometry.getAttribute(name).needsUpdate = true;
  };
  return { mesh, wear };
}

/** A curved wet rim along each lid and the fleshy inner canthus. Blending
 * between actual lid vertices lets both ribbons flatten as the eye closes. */
export function tearMesh(
  model: BodyModel,
  paths: readonly Lid[],
  blink: Uniform<number>,
  expression: Uniform<THREE.Vector3>,
  tone: Uniform<number>,
  sides: Uniform<THREE.Vector2>,
): Feature {
  const samples = 64,
    rows = 5;
  const n = paths.length * 2 * (samples + 1) * rows;
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(3 * n), 3);
  const zone = new THREE.BufferAttribute(new Float32Array(3 * n), 3);
  const indices: number[] = [];
  const x = (v: number) => Math.abs(model.template[3 * v]!);
  // The paths have different edge lengths. Pair the upper and lower margins
  // by distance from the bridge so the inner corner cannot slide on a blink.
  const along = (path: number[], s: number) => {
    const u = x(path[0]!) + s * (x(path.at(-1)!) - x(path[0]!));
    let i = 1;
    while (i < path.length - 1 && x(path[i]!) < u) i++;
    const a = path[i - 1]!,
      b = path[i]!;
    const w = clamp((u - x(a)) / Math.max(1e-8, x(b) - x(a)), 0, 1);
    return [
      [a, 1 - w],
      [b, w],
    ] as const;
  };
  const blend: [number, number][][] = [];
  const bulge = new Float32Array(n);
  for (const { upper, lower } of paths) {
    for (const high of [true, false]) {
      for (let j = 0; j <= samples; j++) {
        const s = j / samples;
        const corner = smooth(0.137, 0.055, s);
        const a = along(high ? upper : lower, s);
        const b = along(high ? lower : upper, s);
        for (let r = 0; r < rows; r++) {
          const v = blend.length,
            t = r / (rows - 1);
          const fraction = high ? 0.045 : 0.085;
          const f = t * (fraction + corner * (0.518 - fraction)) - 0.016;
          blend.push([
            ...a.map(([i, w]): [number, number] => [i, w * (1 - f)]),
            ...b.map(([i, w]): [number, number] => [i, w * f]),
          ]);
          const round = Math.sin(t * Math.PI);
          bulge[v] = 0.00055 + 0.0004 * round + 0.00032 * t + corner * (0.00015 + 0.00028 * t);
          zone.setXYZ(v, high ? 1 : 0, round, corner);
          if (r + 1 < rows && j < samples)
            indices.push(v, v + 1, v + rows, v + 1, v + rows + 1, v + rows);
        }
      }
    }
  }
  const fill = (
    out: THREE.BufferAttribute,
    data: Float32Array | Int16Array,
    stride: number,
    scale: number,
    closure?: Float32Array,
  ) => {
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        let value = 0;
        for (const [vertex, w] of blend[i]!)
          value +=
            w * (data[stride * vertex + k]! * scale + (k === 1 && closure ? closure[vertex]! : 0));
        out.array[3 * i + k] = value + (stride === 4 && k === 2 ? bulge[i]! : 0);
      }
    }
    out.needsUpdate = true;
    return out;
  };
  const delta = (data: Float32Array | Int16Array, scale = 1) =>
    fill(new THREE.BufferAttribute(new Float32Array(3 * n), 3), data, 3, scale);
  geometry.setAttribute("position", position);
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geometry.setAttribute("rim", zone);
  const closed = new THREE.BufferAttribute(new Float32Array(3 * n), 3);
  geometry.setAttribute("closedDelta", closed);
  geometry.setAttribute("smileDelta", delta(model.facial.actions[0]));
  geometry.setAttribute("browDelta", delta(model.facial.actions[1]));
  geometry.setAttribute("jawDelta", delta(model.facial.actions[2]));
  geometry.setIndex(indices);
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.27, side: THREE.DoubleSide });
  const set = material as unknown as Record<string, N>;
  const rim = varying(attribute("rim", "vec3"), "vRim");
  set.positionNode = facialPosition(blink, expression, sides);
  set.colorNode = mix(
    mix(vec3(0.45, 0.228, 0.2), vec3(0.13, 0.058, 0.046), rim.x),
    vec3(0.48, 0.195, 0.16),
    rim.z,
  ).mul(tone.mul(0.5).oneMinus());
  set.clearcoatNode = rim.y.mul(0.57).add(0.24);
  set.clearcoatRoughnessNode = float(0.14);
  set.specularIntensityNode = float(0.55);
  material.setupLightingModel = () =>
    new StudioLighting(null, true, float(1), float(0.14)) as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return {
    mesh,
    wear(skin, closure) {
      fill(position, skin, 4, 1);
      fill(closed, model.closed.values, 3, model.closed.step, closure);
      geometry.computeVertexNormals();
    },
  };
}

/** Conditional dental arches with a common hinge. Keep the centre line
 * continuous through the gums while varying incisor size and separation. */
function oralShape(model: BodyModel, spec: FigureSpec) {
  const { oral, dental, dentalScale } = model.facial;
  const { teeth } = sampleIdentity(model, spec);
  const { toothGap, toothSize } = faceValues(spec);
  const drift = new Float32Array(oral.length / 2);
  for (let d = 0; d < teeth.length; d++) {
    const scale = teeth[d]! * dentalScale[d]!;
    for (let i = 0; i < drift.length; i++) drift[i]! += scale * dental[drift.length * d + i]!;
  }
  const fitted = oral.slice();
  for (let v = 0; v < oral.length; v += 6) {
    const x = oral[v]!,
      y = oral[v + 1]!,
      z = oral[v + 2]!;
    const front = smooth(0.107, 0.135, z) * (1 - oral[v + 5]!);
    const gap = smooth(0.02, 0.005, Math.abs(x)) * front * clamp(x / 0.00075, -1, 1);
    const size = front * toothSize;
    fitted[v]! +=
      0.0026 * Math.tanh(drift[v / 2]! / 0.0036) + gap * toothGap * 0.00029 + size * x * 0.022;
    fitted[v + 1]! +=
      0.0012 * Math.tanh(drift[v / 2 + 1]! / 0.00155) +
      size * (y - (oral[v + 4] ? 1.522 : 1.541)) * 0.041;
    fitted[v + 2]! += 0.0013 * Math.tanh(drift[v / 2 + 2]! / 0.0019) + size * 0.00021;
  }
  return fitted;
}

export function mouthMesh(
  model: BodyModel,
  expression: Uniform<THREE.Vector3>,
  spec: FigureSpec,
): Feature {
  const { oralQuads } = model.facial;
  const oral = oralShape(model, spec);
  const geometry = new THREE.BufferGeometry();
  const n = oral.length / 6;
  const position = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  const tissue = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  const open = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  const aperture = new THREE.BufferAttribute(new Float32Array(n * 4), 4);
  for (let i = 0; i < n; i++) {
    const v = 6 * i;
    tissue.setXYZ(i, oral[v + 3]!, oral[v + 4]!, oral[v + 5]!);
    // Same hinge and opening angle as the lower-face action in facial.py.
    const angle =
      0.045 * oral[v + 4]! * (1 - 0.18 * oral[v + 5]! * smooth(0.086, 0.126, oral[v + 2]!));
    open.setXYZ(i, 0, (0.045 - oral[v + 2]!) * angle, (oral[v + 1]! - 1.584) * angle);
  }
  geometry.setAttribute("position", position);
  geometry.setAttribute("tissue", tissue);
  geometry.setAttribute("mandible", open);
  geometry.setAttribute("aperture", aperture);
  geometry.setIndex(new THREE.BufferAttribute(triangles(oralQuads), 1));
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.34 });
  const nodes = material as unknown as Record<string, N>;
  const mask = varying(attribute("tissue", "vec3"), "vTissue");
  nodes.positionNode = jawPosition(expression);
  const flesh = mix(vec3(0.13, 0.023, 0.022), vec3(0.19, 0.04, 0.045), mask.z);
  const gap = varying(attribute("aperture", "vec4"), "vAperture").dot(vec4(1, expression));
  const light = smoothstep(0.0001, 0.004, gap);
  const warmth = clamp((spec.age - 32) / 52 + 0.21 * Math.cos(spec.seed), -0.36, 1);
  const enamel = tsl.uniform(
    new THREE.Vector3(0.53 - 0.08 * warmth, 0.46 - 0.11 * warmth, 0.38 - 0.13 * warmth),
  );
  nodes.colorNode = mix(flesh, enamel, mask.x).mul(light.mul(0.64).add(0.025));
  nodes.specularIntensityNode = light.mul(0.22);
  material.setupLightingModel = () => new BrowLighting() as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const lip = inRegion(model, "upper_lip", "lower_lip");
  // Measure the seal in nine places. The two sides of the arch can open
  // differently on an asymmetric face. Use the same actions as the skin.
  const seam = (x: number, name: string) => {
    const region = inRegion(model, name);
    let best = Infinity,
      index = 0;
    for (const v of model.facial.vertices) {
      if (!region(v)) continue;
      const { template: t } = model;
      const d =
        (t[3 * v]! - x) ** 2 +
        (t[3 * v + 1]! - (1.5337 - 2.7 * x * x)) ** 2 +
        (t[3 * v + 2]! - (0.1448 - 23 * x * x)) ** 2;
      if (d < best) {
        best = d;
        index = v;
      }
    }
    return index;
  };
  const pairs = Array.from({ length: 9 }, (_, i) => {
    const x = (i - 4) * 0.005;
    return [seam(x, "upper_lip"), seam(x, "lower_lip")] as const;
  });
  const wear = (skin: Float32Array) => {
    const offset = new THREE.Vector3();
    let m = 0;
    let width = 0;
    let base = 0;
    for (const v of model.facial.vertices) {
      if (!lip(v)) continue;
      const x = model.template[3 * v]!;
      width += Math.abs(skin[4 * v]!);
      base += Math.abs(x);
      if (Math.abs(x) > 0.009) continue;
      offset.x += skin[4 * v]! - x;
      offset.y += skin[4 * v + 1]! - model.template[3 * v + 1]!;
      offset.z += skin[4 * v + 2]! - model.template[3 * v + 2]!;
      m++;
    }
    offset.divideScalar(m);
    const scale = clamp(width / base, 0.86, 1.12);
    const gaps = pairs.map(([a, b]) => [
      skin[4 * a + 1]! - skin[4 * b + 1]!,
      ...model.facial.actions.map((d) => d[3 * a + 1]! - d[3 * b + 1]!),
    ]);
    for (let i = 0; i < n; i++) {
      const x = oral[6 * i]!,
        z = oral[6 * i + 2]!;
      position.setXYZ(i, x * scale + offset.x, oral[6 * i + 1]! + offset.y, z + offset.z - 0.002);
      const u = clamp(x / 0.005 + 4, 0, 8),
        j = Math.min(7, Math.floor(u));
      const reach = smooth(0.105, 0.138, z) * smooth(0.025, 0.013, Math.abs(x));
      for (let k = 0; k < 4; k++)
        aperture.array[4 * i + k] =
          reach * ((1 - u + j) * gaps[j]![k]! + (u - j) * gaps[j + 1]![k]!);
    }
    aperture.needsUpdate = true;
    position.needsUpdate = true;
    geometry.computeVertexNormals();
  };
  // The asynchronous shader rehearsal precedes wear().
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  return { mesh, wear };
}

export interface Iris {
  inner: Uniform<THREE.Vector3>;
  outer: Uniform<THREE.Vector3>;
  seed: Uniform<THREE.Vector3>;
  scale: Uniform<THREE.Vector2>;
}

interface Socket {
  eyeToHead: Uniform<THREE.Matrix4>;
  blink: Uniform<number>;
  expression: Uniform<THREE.Vector3>;
  sides: Uniform<THREE.Vector2>;
}

/** Project the moving eye onto the fitted opening in head coordinates. Five
 * samples per margin track the arc, even when the eye turns under a blink.
 * The jaw action has zero displacement here. */
function lidShadow(model: BodyModel, lid: Lid, { eyeToHead, blink, expression, sides }: Socket) {
  const at = varying(eyeToHead.mul(vec4(positionLocal, 1)).xy, "vSocket");
  const span = tsl.uniform(new THREE.Vector2());
  const along = at.x.sub(span.x).mul(span.y).clamp(0, 1).toVar();
  const side = Math.sign(model.template[3 * lid.upper[0]!]!);
  const weights = vec4(
    1,
    blink.sub(0.13),
    expression.x.add(sides.x.mul(side)),
    expression.y.add(sides.y.mul(side)),
  );
  const margin = (path: number[]) => {
    const samples = Array.from({ length: 5 }, () => tsl.uniform(new THREE.Vector4()));
    let height: N = samples[0]!;
    for (let i = 1; i < samples.length; i++) {
      height = mix(
        height,
        samples[i]!,
        along
          .mul(4)
          .sub(i - 1)
          .clamp(0, 1),
      );
    }
    return {
      height: height.dot(weights),
      fit(skin: Float32Array, closure: Float32Array) {
        const x = (i: number) => (skin[4 * path[i]!]! - span.value.x) * span.value.y;
        for (let j = 0; j < samples.length; j++) {
          const s = j / 4;
          let i = 1;
          while (i < path.length - 1 && x(i) < s) i++;
          const a = path[i - 1]!,
            b = path[i]!;
          const w = clamp((s - x(i - 1)) / Math.max(1e-8, x(i) - x(i - 1)), 0, 1);
          const value = (f: (v: number) => number) => (1 - w) * f(a) + w * f(b);
          samples[j]!.value.set(
            value((v) => skin[4 * v + 1]!),
            value((v) => model.closed.values[3 * v + 1]! * model.closed.step + closure[v]!),
            value((v) => model.facial.actions[0][3 * v + 1]!),
            value((v) => model.facial.actions[1][3 * v + 1]!),
          );
        }
      },
    };
  };
  const upper = margin(lid.upper),
    lower = margin(lid.lower);
  // The upper lid occludes more of the sky than the lower tear line.
  const shade = smoothstep(-0.00035, 0.0045, upper.height.sub(at.y))
    .mul(0.72)
    .add(0.28)
    .mul(smoothstep(-0.0003, 0.0022, at.y.sub(lower.height)).mul(0.35).add(0.65))
    .mul(
      smoothstep(0.5, 0.23, abs(along.sub(0.5)))
        .mul(0.5)
        .add(0.5),
    );
  return {
    shade,
    fit(skin: Float32Array, closure: Float32Array) {
      const inner = skin[4 * lid.upper[0]!]!;
      const outer = skin[4 * lid.upper.at(-1)!]!;
      span.value.set(inner, 1 / (outer - inner));
      upper.fit(skin, closure);
      lower.fit(skin, closure);
    },
  };
}

/** Measure the fitted globe under each point of the resting lid. Recess just
 * the visible shell by the depth of the worst overlap, once per build. */
function eyeInset(skin: Float32Array, lid: Lid, base: number, index: Uint32Array): number {
  let overlap = 0;
  for (const v of [...lid.upper, ...lid.lower]) {
    const x = skin[4 * v]!,
      y = skin[4 * v + 1]!;
    for (let i = 0; i < index.length; i += 3) {
      const a = 4 * (base + index[i]!),
        b = 4 * (base + index[i + 1]!),
        c = 4 * (base + index[i + 2]!);
      const dx = x - skin[a]!,
        dy = y - skin[a + 1]!;
      const bx = skin[b]! - skin[a]!,
        by = skin[b + 1]! - skin[a + 1]!;
      const cx = skin[c]! - skin[a]!,
        cy = skin[c + 1]! - skin[a + 1]!;
      const det = bx * cy - by * cx;
      if (det <= 1e-12) continue;
      const s = (dx * cy - dy * cx) / det,
        t = (dy * bx - dx * by) / det;
      if (s < 0 || t < 0 || s + t > 1) continue;
      const depth = skin[a + 2]! * (1 - s - t) + skin[b + 2]! * s + skin[c + 2]! * t;
      overlap = Math.max(overlap, depth - skin[4 * v + 2]!);
    }
  }
  return Math.min(0.0025, overlap + 0.00012);
}

/** Eyeballs: a photographic inner iris globe with corneal refraction parallax under a clear, wet cornea. */
export function eyeMesh(
  model: BodyModel,
  iris: Iris,
  irisMap: THREE.Texture,
  side: "left" | "right",
  lid: Lid,
  socket: Socket,
): Feature {
  const { template: T, skinCount: base, eyeQuads } = model;
  const n = model.n - base;
  const left = inRegion(model, "left_eye");
  const coloured = inRegion(model, "irises", "pupils");
  const outside = inRegion(model, "eye_exteriors");
  // Coordinates around each optical axis, so the iris is painted in place (w encodes medial side sign).
  const local = new Float32Array(4 * n);
  for (const isLeft of [true, false]) {
    const own = Array.from({ length: n }, (_, i) => base + i).filter((v) => left(v) === isLeft);
    const centre = (list: readonly number[]) =>
      list
        .reduce(
          (sum, v) => sum.add(new THREE.Vector3(T[3 * v], T[3 * v + 1], T[3 * v + 2])),
          new THREE.Vector3(),
        )
        .divideScalar(list.length);
    const front = centre(own.filter(coloured));
    const z = front.clone().sub(centre(own)).normalize();
    const x = new THREE.Vector3(0, 1, 0).cross(z).normalize();
    const y = z.clone().cross(x);
    const sideSign = isLeft ? 1 : -1;
    for (const v of own) {
      const p = new THREE.Vector3(T[3 * v], T[3 * v + 1], T[3 * v + 2]).sub(front);
      // Lower the painted optical axis within the resting palpebral opening.
      // Do not move the eye pivot, globe, or any of the person's landmarks.
      local.set([p.dot(x), p.dot(y) + 0.00132, p.dot(z), sideSign], 4 * (v - base));
    }
  }
  const quads: number[] = [];
  for (let q = 0; q < eyeQuads.length; q += 4) {
    const v0 = eyeQuads[q]!;
    if (outside(v0)) continue;
    if (side === "left" && !left(v0)) continue;
    if (side === "right" && left(v0)) continue;
    for (let k = 0; k < 4; k++) quads.push(eyeQuads[q + k]! - base);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geometry.setAttribute("iris", new THREE.BufferAttribute(local, 4));
  const index = triangles(Uint32Array.from(quads));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  const shadow = lidShadow(model, lid, socket);
  const wear = (skin: Float32Array, closure: Float32Array) => {
    shadow.fit(skin, closure);
    const position = geometry.getAttribute("position");
    const inset = eyeInset(skin, lid, base, index);
    for (let v = 0; v < n; v++) {
      const i = 4 * (base + v);
      position.setXYZ(v, skin[i]!, skin[i + 1]!, skin[i + 2]! - inset);
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
  };
  geometry.computeVertexNormals();

  const R = 0.0059;
  const pFull = varying(attribute("iris", "vec4"), "vIris");
  const p = pFull.xyz;
  const eyeSide = pFull.w;
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const toEye = varying(eye.sub(positionLocal), "vToEye").normalize().toVar();

  // Reduced eye. Trace the viewing ray through a spherical anterior
  // surface into the aqueous humour, then intersect the recessed iris.
  // Distances are in metres. This approximates the two corneal interfaces.
  const rRaw = p.xy.length().toVar();
  const radius = 0.0077;
  const eta = 1 / 1.336;
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.36 });
  const shaded = shadow.shade;
  const set = material as unknown as Record<string, N>;
  set.colorNode = tsl.Fn(() => {
    const capZ = float(radius ** 2)
      .sub(rRaw.mul(rRaw))
      .max(1e-10)
      .sqrt()
      .toVar();
    const normal = vec3(p.xy, capZ).normalize().toVar();
    const cosine = normal.dot(toEye).clamp(0, 1).toVar();
    const transmitted = cosine
      .mul(cosine)
      .mul(eta ** 2)
      .add(1 - eta ** 2)
      .sqrt();
    const direction = normal.mul(cosine.mul(eta).sub(transmitted)).sub(toEye.mul(eta)).toVar();
    const irisDepth = capZ.sub(radius - 0.0031).max(0);
    const distance = irisDepth.div(direction.z.negate().max(0.2));
    const refractedXY = p.xy.add(direction.xy.mul(distance)).div(iris.scale.x).toVar();
    const r = refractedXY.length().toVar();
    const pupilDistance = r.div(iris.scale.y).toVar();

    // Compute screen-space gradients in uniform control flow so iris sampling inside
    // the non-uniform limbus guard uses WGSL-legal textureSampleGrad.
    const dRefX = tsl.dFdx(refractedXY).toVar();
    const dRefY = tsl.dFdy(refractedXY).toVar();

    // Keep the paired colours while varying the radial fibres of each iris.
    // Skip iris texture & stroma math on outer sclera pixels.
    const limbus = smoothstep(R * 1.07, R * 0.9, r).toVar();
    const irisColour = vec3(0).toVar();
    tsl.If(limbus.greaterThan(0), () => {
      // Compress the radial fibres as the pupil opens. The limbus stays fixed.
      const radial = r
        .sub(iris.scale.y.mul(0.00186))
        .div(float(R).sub(iris.scale.y.mul(0.00186)))
        .clamp();
      const fibres = refractedXY.mul(
        radial
          .mul(R - 0.00186)
          .add(0.00186)
          .div(r.max(0.0001)),
      );
      const phase = side === "left" ? iris.seed.x : iris.seed.z;
      const c = tsl.cos(phase).toVar();
      const s = tsl.sin(phase).toVar();
      const invSpan = 1 / (R * 2.083);
      const toUv = (v: N) =>
        vec2(v.x.mul(c).sub(v.y.mul(s)).mul(eyeSide), v.y.mul(c).add(v.x.mul(s)).negate()).mul(
          invSpan,
        );
      const irisUv = toUv(fibres).add(0.5).clamp(0, 1);
      const irisTex = texture(irisMap, irisUv).grad(toUv(dRefX), toUv(dRefY));
      const stroma = irisTex.x;
      const collarette = irisTex.y;
      const fiberRelief = irisTex.z.sub(0.5);

      const baseHue = mix(iris.outer, iris.inner, collarette);
      const sun = modelWorldMatrixInverse.mul(vec4(vec3(SUN), 0)).xyz.normalize();
      const bowlCaustic = refractedXY
        .dot(sun.xy)
        .negate()
        .div(R)
        .clamp(-1, 1)
        .mul(0.32)
        .add(1.06)
        .mul(smoothstep(0.0019, 0.0052, r).mul(0.76).add(0.24));
      const ruff = smoothstep(0.00185, 0.0023, pupilDistance).mul(0.36).add(0.64);
      irisColour.assign(
        baseHue
          .mul(stroma.mul(1.65).add(0.115))
          .mul(bowlCaustic)
          .mul(ruff)
          .add(iris.inner.mul(fiberRelief.max(0)).mul(0.4)),
      );
    });

    // Skip scleral Perlin noise octaves inside the opaque iris/pupil core.
    const white = vec3(0.79, 0.769, 0.74).toVar();
    tsl.If(limbus.lessThan(1), () => {
      const v1 = smoothstep(0.047, 0, abs(mx_noise_float(p.mul(vec3(140, 400, 280)))));
      const v2 = smoothstep(0.033, 0, abs(mx_noise_float(p.mul(vec3(280, 720, 510)).add(7.3))));
      const vessel = v1
        .mul(0.55)
        .add(v2.mul(0.45))
        .mul(smoothstep(0.0072, 0.0125, rRaw));
      const cornerWarm = smoothstep(0.0058, 0.0113, rRaw);
      const medial = p.x.mul(eyeSide).negate();
      const medialCorner = smoothstep(0.0056, 0.0105, medial).mul(
        smoothstep(0.006, 0.0024, abs(p.y)),
      );
      const tearDuct = smoothstep(0.0092, 0.0115, medial.add(p.y.mul(0.24)));
      white.assign(
        mix(
          vec3(0.79, 0.769, 0.74),
          vec3(0.56, 0.135, 0.12),
          vessel
            .mul(0.46)
            .add(cornerWarm.mul(0.24))
            .add(medialCorner.mul(0.53))
            .add(tearDuct.mul(0.44))
            .clamp(0, 0.96),
        ).mul(mx_fractal_noise_float(p.mul(110), 2).mul(0.04).add(1)),
      );
    });

    // Crisp dark blue-grey scleral transition right at the limbal border for natural iris contrast.
    const limbalRim = smoothstep(R * 1.09, R * 0.97, r)
      .mul(smoothstep(R * 0.78, R * 0.93, r))
      .mul(0.46);
    const globe = mix(white, irisColour, limbus).mul(limbalRim.oneMinus());
    return mix(globe, vec3(0.002), smoothstep(0.00198, 0.00174, pupilDistance)).mul(shaded);
  })();

  // The wet surface: a steep glassy cornea over the iris, the round globe elsewhere.
  const curve = mix(float(radius), float(0.0118), smoothstep(0.0052, 0.0068, rRaw));
  const wet = vec3(p.x, p.y, curve.mul(curve).sub(rRaw.mul(rRaw)).max(1e-8).sqrt());
  const surface = wet.normalize().toVar();
  set.specularIntensityNode = float(0.22);

  // Sunlight on the cornea. Tear highlights belong to the moving lid.
  const facing = surface.dot(toEye).clamp().toVar();
  const mirrored = surface.mul(facing.mul(2)).sub(toEye).toVar();
  const ray = modelWorldMatrix.mul(vec4(mirrored, 0)).xyz.normalize().toVar();
  const corneaMask = smoothstep(0.0085, 0.006, rRaw);
  // The analytic reflection replaces the punctual clearcoat highlight.
  const fresnel = mix(0.025, 1, facing.oneMinus().pow(5));
  set.emissiveNode = reflection(ray, fresnel).mul(corneaMask).mul(shaded.sqrt());
  material.setupLightingModel = () =>
    new StudioLighting(null, false, float(1), float(0.06)) as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  return { mesh, wear };
}
