import * as THREE from "three/webgpu";
import { BROW, type Lashes, UPPER_LASH } from "../body/brows.ts";
import { type BodyModel, inRegion } from "../body/model.ts";
import { StudioLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { triangles } from "./subdivide.ts";

const {
  abs,
  atan,
  attribute,
  cameraPosition,
  float,
  mix,
  modelWorldMatrixInverse,
  mx_fractal_noise_float,
  mx_noise_float,
  positionLocal,
  smoothstep,
  transformNormalToView,
  varying,
  vec2,
  vec3,
  vec4,
} = tsl;

const RINGS = 6;
const SIDES = 3;

/** Brows and lashes as fine tapered tubes that follow the skin they grow from. */
export function browMesh(
  lashes: Lashes,
  skin: Float32Array,
  hair: Uniform<THREE.Vector3>,
): THREE.Mesh {
  const { count, root, weight, shape, kind } = lashes;
  const points = count * RINGS * SIDES;
  const position = new Float32Array(3 * points);
  const normal = new Float32Array(3 * points);
  const shade = new Float32Array(points);
  const lash = new Float32Array(points);
  const index: number[] = [];
  for (let i = 0; i < count; i++) {
    const base = i * RINGS * SIDES;
    const type = kind[i]!;
    const [length, bend, radius] = [shape[6 * i + 3]!, shape[6 * i + 4]!, shape[6 * i + 5]!];
    const p: [number, number, number] = [0, 0, type === BROW ? 0.0003 : 0];
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) p[k]! += weight[3 * i + j]! * skin[4 * root[3 * i + j]! + k]!;
    }
    const d: [number, number, number] = [shape[6 * i]!, shape[6 * i + 1]!, shape[6 * i + 2]!];
    if (type === UPPER_LASH) d[1] -= 0.07;
    for (let r = 0; r < RINGS; r++) {
      const f = r / (RINGS - 1);
      const l = Math.hypot(...d);
      const [ux, uy, uz] = [d[0] / l, d[1] / l, d[2] / l];
      // Any two directions across the strand.
      const flat = Math.hypot(uz, ux) || 1;
      const [sx, sz] = [uz / flat, -ux / flat];
      const [tx, ty, tz] = [uy * sz, uz * sx - ux * sz, -uy * sx];
      const wide = radius * (1 - f) ** 0.6 * (1 - 0.35 * (1 - f)) + 0.000004;
      for (let q = 0; q < SIDES; q++) {
        const c = Math.cos((2 * Math.PI * q) / SIDES);
        const e = Math.sin((2 * Math.PI * q) / SIDES);
        const at = base + r * SIDES + q;
        const n = [c * sx + e * tx, e * ty, c * sz + e * tz];
        for (let k = 0; k < 3; k++) {
          position[3 * at + k] = p[k]! + wide * n[k]!;
          normal[3 * at + k] = n[k]!;
        }
        shade[at] = ((i * 0.618) % 1) * 0.6 + (r / RINGS) * 0.4;
        lash[at] = type === BROW ? 0 : 1;
        if (r + 1 < RINGS) {
          const b = base + r * SIDES + ((q + 1) % SIDES);
          index.push(at, b, at + SIDES, b, b + SIDES, at + SIDES);
        }
      }
      const step = length / (RINGS - 1);
      p[0] += ux * step;
      p[1] += uy * step;
      p[2] += uz * step;
      if (type === BROW) d[2] -= bend * 0.13;
      else d[1] += bend * 0.2;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute("shade", new THREE.BufferAttribute(shade, 1));
  geometry.setAttribute("lash", new THREE.BufferAttribute(lash, 1));
  geometry.setIndex(index);
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.42, side: THREE.DoubleSide });
  // Brows run darker than the hair of the head, and lashes darker still.
  const brow = hair.mul(0.62).add(vec3(0.004, 0.003, 0.0025));
  const dark = hair.mul(0.16).add(vec3(0.005, 0.004, 0.0035));
  const set = material as unknown as Record<string, N>;
  set.colorNode = mix(brow, dark, varying(attribute("lash", "float"), "vLash")).mul(
    varying(attribute("shade", "float"), "vShade").mul(0.7).add(0.65),
  );
  set.specularIntensityNode = float(0.5);
  material.setupLightingModel = () => new StudioLighting(null, false) as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

export interface Iris {
  inner: Uniform<THREE.Vector3>;
  outer: Uniform<THREE.Vector3>;
}

/** Eyeballs: a painted inner globe under a clear, wet cornea. */
export function eyeMesh(model: BodyModel, skin: Float32Array, iris: Iris): THREE.Mesh {
  const { template: T, skinCount: base, eyeQuads } = model;
  const n = model.n - base;
  const left = inRegion(model, "left_eye");
  const coloured = inRegion(model, "irises", "pupils");
  const outside = inRegion(model, "eye_exteriors");
  // Coordinates around each optical axis, so the iris is painted in place.
  const local = new Float32Array(3 * n);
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
    for (const v of own) {
      const p = new THREE.Vector3(T[3 * v], T[3 * v + 1], T[3 * v + 2]).sub(front);
      local.set([p.dot(x), p.dot(y), p.dot(z)], 3 * (v - base));
    }
  }
  const position = Float32Array.from(
    { length: 3 * n },
    (_, i) => skin[4 * (base + Math.floor(i / 3)) + (i % 3)]!,
  );
  const quads: number[] = [];
  for (let q = 0; q < eyeQuads.length; q += 4) {
    if (!outside(eyeQuads[q]!)) for (let k = 0; k < 4; k++) quads.push(eyeQuads[q + k]! - base);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("iris", new THREE.BufferAttribute(local, 3));
  geometry.setIndex(new THREE.BufferAttribute(triangles(Uint32Array.from(quads)), 1));
  geometry.computeVertexNormals();

  const R = 0.0057;
  const p = varying(attribute("iris", "vec3"), "vIris");
  const r = p.xy.length();
  const angle = atan(p.y, p.x);
  const rays = mx_noise_float(vec2(angle.mul(17), r.mul(500)))
    .mul(0.5)
    .add(mx_noise_float(vec2(angle.mul(41), r.mul(900))).mul(0.5));
  const collar = smoothstep(0.0034, 0.0024, r);
  const colour = mix(iris.inner, iris.outer, smoothstep(0.0027, 0.0055, r))
    .mul(rays.mul(0.75).add(0.62))
    .add(iris.inner.mul(collar).mul(0.2));
  const vessel = smoothstep(0.03, 0, abs(mx_noise_float(p.mul(330))))
    .mul(smoothstep(0.0075, 0.012, r))
    .mul(0.5);
  const white = mix(
    vec3(0.72, 0.68, 0.63),
    vec3(0.6, 0.24, 0.2),
    vessel.mul(0.5).add(smoothstep(0.008, 0.013, r).mul(0.18)),
  ).mul(mx_fractal_noise_float(p.mul(120), 2).mul(0.06).add(1));
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.55 });
  const limbus = smoothstep(R * 1.12, R * 0.9, r);
  const ring = smoothstep(R, R * 0.82, r)
    .mul(0.82)
    .add(0.18);
  // The lids shade the globe in the paint, so the catchlight survives.
  const shaded = smoothstep(0.0056, -0.001, p.y)
    .mul(0.55)
    .add(0.3)
    .mul(smoothstep(0.014, 0.006, abs(p.x)).mul(0.5).add(0.5));
  const set = material as unknown as Record<string, N>;
  set.colorNode = mix(
    mix(white, colour.mul(ring), limbus),
    vec3(0.004),
    smoothstep(0.0021, 0.00188, r),
  ).mul(shaded);
  // The wet surface: a steep cornea over the iris, the round globe elsewhere.
  const curve = mix(float(0.0078), float(0.0118), smoothstep(0.0052, 0.0068, r));
  const wet = vec3(p.x, p.y, curve.mul(curve).sub(r.mul(r)).max(1e-8).sqrt());
  set.clearcoatNode = float(0.55);
  set.clearcoatRoughnessNode = float(0.09);
  const surface = wet.normalize().toVar();
  set.clearcoatNormalNode = transformNormalToView(surface);
  set.specularIntensityNode = float(0.1);
  // A tall window beside the camera, mirrored in the cornea: without it an eye looks dead.
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const toEye = varying(eye.sub(positionLocal), "vToEye").normalize().toVar();
  const mirrored = surface.mul(surface.dot(toEye).mul(2)).sub(toEye).toVar();
  const pane = (axis: N, half: number) => smoothstep(half, half * 0.78, abs(mirrored.dot(axis)));
  const catching = pane(vec3(0.891, 0, 0.456), 0.13)
    .mul(pane(vec3(0.17, 0.925, -0.34), 0.21))
    .mul(smoothstep(0.2, 0.4, mirrored.dot(vec3(-0.42, 0.38, 0.82))));
  set.emissiveNode = vec3(0.95, 0.97, 1)
    .mul(catching)
    .mul(smoothstep(0.0078, 0.0062, r))
    .mul(0.85);
  // Lids and brows hide the sky from the eye; what it mirrors is the window above.
  material.setupLightingModel = () =>
    new StudioLighting(null, true, float(1), float(0.04)) as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  return mesh;
}
