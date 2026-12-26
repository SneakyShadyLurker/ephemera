import * as THREE from "three/webgpu";
import { BROW, type Lashes, UPPER_LASH } from "../body/brows.ts";
import { type BodyModel, inRegion } from "../body/model.ts";
import { StudioLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { triangles } from "./subdivide.ts";

const {
  abs,
  attribute,
  cameraPosition,
  float,
  mix,
  modelWorldMatrixInverse,
  mx_fractal_noise_float,
  mx_noise_float,
  positionLocal,
  smoothstep,
  texture,
  transformNormalToView,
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
  wear(skin: Float32Array): void;
}

/** Brows and lashes as fine tapered tubes that follow the skin they grow from. */
export function browMesh(lashes: Lashes, hair: Uniform<THREE.Vector3>): Feature {
  const { count, root, weight, shape, kind } = lashes;
  const points = count * RINGS * SIDES;
  const position = new Float32Array(3 * points);
  const normal = new Float32Array(3 * points);
  const shade = new Float32Array(points);
  const lash = new Float32Array(points);
  const index: number[] = [];
  const grow = (skin: Float32Array, i: number) => {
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
      }
      const step = length / (RINGS - 1);
      p[0] += ux * step;
      p[1] += uy * step;
      p[2] += uz * step;
      if (type === BROW) d[2] -= bend * 0.13;
      else d[1] += bend * 0.2;
    }
  };
  for (let at = 0; at < points; at++) {
    const i = Math.floor(at / (RINGS * SIDES));
    const r = Math.floor(at / SIDES) % RINGS;
    shade[at] = ((i * 0.618) % 1) * 0.6 + (r / RINGS) * 0.4;
    lash[at] = kind[i] === BROW ? 0 : 1;
    if (r + 1 === RINGS) continue;
    const b = at - (at % SIDES) + ((at + 1) % SIDES);
    index.push(at, b, at + SIDES, b, b + SIDES, at + SIDES);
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
  const wear = (skin: Float32Array) => {
    for (let i = 0; i < count; i++) grow(skin, i);
    for (const name of ["position", "normal"]) geometry.getAttribute(name).needsUpdate = true;
  };
  return { mesh, wear };
}

export interface Iris {
  inner: Uniform<THREE.Vector3>;
  outer: Uniform<THREE.Vector3>;
}

/** Eyeballs: a photographic inner iris globe under a clear, wet cornea. */
export function eyeMesh(model: BodyModel, iris: Iris, irisMap: THREE.Texture): Feature {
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
  const quads: number[] = [];
  for (let q = 0; q < eyeQuads.length; q += 4) {
    if (!outside(eyeQuads[q]!)) for (let k = 0; k < 4; k++) quads.push(eyeQuads[q + k]! - base);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geometry.setAttribute("iris", new THREE.BufferAttribute(local, 3));
  geometry.setIndex(new THREE.BufferAttribute(triangles(Uint32Array.from(quads)), 1));
  const wear = (skin: Float32Array) => {
    const position = geometry.getAttribute("position");
    position.array.set(
      Float32Array.from(position.array, (_, i) => skin[4 * (base + Math.floor(i / 3)) + (i % 3)]!),
    );
    position.needsUpdate = true;
    geometry.computeVertexNormals();
  };
  geometry.computeVertexNormals();

  const R = 0.00585;
  const p = varying(attribute("iris", "vec3"), "vIris");
  const r = p.xy.length();
  // Sample photorealistic macro iris texture (outer limbal edge mapped at radius 0.48 in UV).
  const irisUv = vec2(p.x.div(R * 2.083).add(0.5), float(0.5).sub(p.y.div(R * 2.083))).clamp(0, 1);
  const irisTex = texture(irisMap, irisUv);
  const stroma = irisTex.x;
  const collarette = irisTex.y;
  const fiberRelief = irisTex.z.sub(0.5);

  // Recolour photographic stroma fibers and starburst collarette to the person's eye colours.
  const baseHue = mix(iris.outer, iris.inner, collarette);
  // Subtle concave iris bowl caustic: key light from upper-left illuminates opposite lower-right bowl.
  const bowlCaustic = p.x
    .mul(0.55)
    .sub(p.y.mul(0.72))
    .div(R)
    .clamp(-1, 1)
    .mul(0.24)
    .add(1.0)
    .mul(smoothstep(0.002, 0.0052, r).mul(0.85).add(0.15));
  // Subtle dark pupillary ruff rim right around the pupil edge.
  const ruff = smoothstep(0.0019, 0.00235, r).mul(0.32).add(0.68);
  const irisColour = baseHue
    .mul(stroma.mul(1.18).add(0.14))
    .mul(bowlCaustic)
    .mul(ruff)
    .add(iris.inner.mul(fiberRelief.max(0)).mul(0.16));

  // Delicate conjunctival micro-capillaries and warm vascular pinkness near the sclera corners.
  const v1 = smoothstep(0.022, 0, abs(mx_noise_float(p.mul(360))));
  const v2 = smoothstep(0.018, 0, abs(mx_noise_float(p.mul(620).add(7.3))));
  const vessel = v1
    .mul(0.55)
    .add(v2.mul(0.45))
    .mul(smoothstep(0.0074, 0.0125, r));
  const cornerWarm = smoothstep(0.0072, 0.0135, r);
  const white = mix(
    vec3(0.76, 0.725, 0.675),
    vec3(0.64, 0.3, 0.25),
    vessel.mul(0.26).add(cornerWarm.mul(0.2)),
  ).mul(mx_fractal_noise_float(p.mul(110), 2).mul(0.045).add(1));

  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.42 });
  const limbus = smoothstep(R * 1.07, R * 0.9, r);
  // Subtle dark blue-grey scleral transition right at the limbal border.
  const limbalRim = smoothstep(R * 1.08, R * 0.98, r)
    .mul(smoothstep(R * 0.8, R * 0.94, r))
    .mul(0.22);
  // Soft upper eyelid & lash shadow across the top of the iris and sclera, plus corner AO.
  const lidShadow = smoothstep(0.0058, -0.0006, p.y).mul(0.52).add(0.42);
  const sideShadow = smoothstep(0.0145, 0.0065, abs(p.x)).mul(0.42).add(0.58);
  const shaded = lidShadow.mul(sideShadow);
  const set = material as unknown as Record<string, N>;
  const globe = mix(white, irisColour, limbus).mul(limbalRim.oneMinus());
  set.colorNode = mix(globe, vec3(0.003), smoothstep(0.00208, 0.00184, r)).mul(shaded);

  // The wet surface: a steep glassy cornea over the iris, the round globe elsewhere.
  const curve = mix(float(0.0078), float(0.0118), smoothstep(0.0052, 0.0068, r));
  const wet = vec3(p.x, p.y, curve.mul(curve).sub(r.mul(r)).max(1e-8).sqrt());
  set.clearcoatNode = float(0.88);
  set.clearcoatRoughnessNode = float(0.052);
  const surface = wet.normalize().toVar();
  set.clearcoatNormalNode = transformNormalToView(surface);
  set.specularIntensityNode = float(0.14);

  // Studio softbox reflections in the wet cornea: primary key softbox (left-above) + subtle fill glint.
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const toEye = varying(eye.sub(positionLocal), "vToEye").normalize().toVar();
  const mirrored = surface.mul(surface.dot(toEye).mul(2)).sub(toEye).toVar();
  const pane = (axis: N, half: number) => smoothstep(half, half * 0.72, abs(mirrored.dot(axis)));
  const keyBox = pane(vec3(0.891, 0, 0.456), 0.135)
    .mul(pane(vec3(0.17, 0.925, -0.34), 0.205))
    .mul(smoothstep(0.2, 0.4, mirrored.dot(vec3(-0.42, 0.38, 0.82))));
  const fillBox = pane(vec3(-0.84, 0, 0.54), 0.11)
    .mul(pane(vec3(0.1, 0.96, 0.25), 0.14))
    .mul(smoothstep(0.25, 0.45, mirrored.dot(vec3(0.55, 0.18, 0.81))))
    .mul(0.28);
  const corneaMask = smoothstep(0.008, 0.0062, r);
  set.emissiveNode = vec3(0.98, 0.97, 0.95).mul(keyBox.add(fillBox)).mul(corneaMask).mul(0.92);
  // Lids and brows hide the sky from the eye; what it mirrors are the studio softboxes above.
  material.setupLightingModel = () =>
    new StudioLighting(null, true, float(1), float(0.06)) as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  return { mesh, wear };
}
