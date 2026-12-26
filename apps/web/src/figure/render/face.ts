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

/** Brows and lashes as fine tapered tubes that follow exact weighted `model.closed` lid margins on blink. */
export function browMesh(
  lashes: Lashes,
  hair: Uniform<THREE.Vector3>,
  blink: Uniform<number> = tsl.uniform(0.13),
  closed?: BodyModel["closed"],
): Feature {
  const { count, root, weight, shape, kind } = lashes;
  const points = count * RINGS * SIDES;
  const position = new Float32Array(3 * points);
  const normal = new Float32Array(3 * points);
  const closedDelta = new Float32Array(3 * points);
  const shade = new Float32Array(points);
  const lash = new Float32Array(points);
  const index: number[] = [];
  // Precompute exact per-root weighted `model.closed` displacement so upper & lower lash roots stay locked to lid margins.
  const cStep = closed?.step ?? 0;
  const cVals = closed?.values;
  for (let i = 0; i < count; i++) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (cVals !== undefined && kind[i] !== BROW) {
      for (let j = 0; j < 3; j++) {
        const v3 = 3 * root[3 * i + j]!;
        const w = weight[3 * i + j]!;
        cx += w * cVals[v3]! * cStep;
        cy += w * cVals[v3 + 1]! * cStep;
        cz += w * cVals[v3 + 2]! * cStep;
      }
    }
    const base = i * RINGS * SIDES;
    for (let k = 0; k < RINGS * SIDES; k++) {
      const o = 3 * (base + k);
      closedDelta[o] = cx;
      closedDelta[o + 1] = cy;
      closedDelta[o + 2] = cz;
    }
  }
  const grow = (skin: Float32Array, i: number) => {
    const base = i * RINGS * SIDES;
    const type = kind[i]!;
    const [length, bend, radius] = [shape[6 * i + 3]!, shape[6 * i + 4]!, shape[6 * i + 5]!];
    const p: [number, number, number] = [0, 0, type === BROW ? 0.0003 : 0];
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) p[k]! += weight[3 * i + j]! * skin[4 * root[3 * i + j]! + k]!;
    }
    const d: [number, number, number] = [shape[6 * i]!, shape[6 * i + 1]!, shape[6 * i + 2]!];
    if (type === UPPER_LASH) d[1] -= 0.05;
    for (let r = 0; r < RINGS; r++) {
      const f = r / (RINGS - 1);
      const l = Math.hypot(...d);
      const [ux, uy, uz] = [d[0] / l, d[1] / l, d[2] / l];
      // Any two directions across the strand.
      const flat = Math.hypot(uz, ux) || 1;
      const [sx, sz] = [uz / flat, -ux / flat];
      const [tx, ty, tz] = [uy * sz, uz * sx - ux * sz, -uy * sx];
      const wide = radius * (1 - f) ** 0.62 * (1 - 0.25 * (1 - f)) + 0.000004;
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
      else d[1] += bend * 0.22;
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
  geometry.setAttribute("closedDelta", new THREE.BufferAttribute(closedDelta, 3));
  geometry.setAttribute("shade", new THREE.BufferAttribute(shade, 1));
  geometry.setAttribute("lash", new THREE.BufferAttribute(lash, 1));
  geometry.setIndex(index);
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.34, side: THREE.DoubleSide });
  // Brows run darker than scalp hair, and lashes rich dark keratin for crisp eye framing.
  const brow = hair.mul(0.56).add(vec3(0.0035, 0.0026, 0.0022));
  const dark = hair.mul(0.08).add(vec3(0.003, 0.0024, 0.002));
  const set = material as unknown as Record<string, N>;
  // Displace every upper & lower lash by its exact weighted `model.closed` root delta (`blink - 0.13` relative to relaxed rest).
  set.positionNode = positionLocal.add(attribute("closedDelta", "vec3").mul(blink.sub(0.13)));
  set.colorNode = mix(brow, dark, varying(attribute("lash", "float"), "vLash")).mul(
    varying(attribute("shade", "float"), "vShade").mul(0.65).add(0.62),
  );
  set.specularIntensityNode = float(0.55);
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

/** Eyeballs: a photographic inner iris globe with corneal refraction parallax under a clear, wet cornea. */
export function eyeMesh(
  model: BodyModel,
  iris: Iris,
  irisMap: THREE.Texture,
  side?: "left" | "right",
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
      local.set([p.dot(x), p.dot(y), p.dot(z), sideSign], 4 * (v - base));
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

  const R = 0.0059;
  const pFull = varying(attribute("iris", "vec4"), "vIris");
  const p = pFull.xyz;
  const eyeSide = pFull.w;
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const toEye = varying(eye.sub(positionLocal), "vToEye").normalize().toVar();

  // Corneal refraction parallax: real iris lies ~2.2 mm behind the curved wet cornea (IOR 1.376).
  const rRaw = p.xy.length().toVar();
  const irisDepth = smoothstep(R * 1.04, R * 0.2, rRaw).mul(0.0021);
  const refractedXY = p.xy.sub(toEye.xy.mul(irisDepth)).toVar();
  const r = refractedXY.length().toVar();

  // Sample photorealistic macro iris texture (outer limbal edge mapped at radius 0.48 in UV).
  const irisUv = vec2(
    refractedXY.x.div(R * 2.083).add(0.5),
    float(0.5).sub(refractedXY.y.div(R * 2.083)),
  ).clamp(0, 1);
  const irisTex = texture(irisMap, irisUv);
  const stroma = irisTex.x;
  const collarette = irisTex.y;
  const fiberRelief = irisTex.z.sub(0.5);

  // Recolour photographic stroma fibers and starburst collarette to the person's eye colours.
  const baseHue = mix(iris.outer, iris.inner, collarette);
  // Concave iris bowl caustic: key light from upper-left illuminates opposite lower-right bowl.
  const bowlCaustic = refractedXY.x
    .mul(0.58)
    .sub(refractedXY.y.mul(0.76))
    .div(R)
    .clamp(-1, 1)
    .mul(0.32)
    .add(1.06)
    .mul(smoothstep(0.0019, 0.0052, r).mul(0.88).add(0.12));
  // Crisp dark pupillary ruff rim right around the pupil edge.
  const ruff = smoothstep(0.00185, 0.0023, r).mul(0.36).add(0.64);
  const irisColour = baseHue
    .mul(stroma.mul(1.25).add(0.16))
    .mul(bowlCaustic)
    .mul(ruff)
    .add(iris.inner.mul(fiberRelief.max(0)).mul(0.22));

  // Delicate conjunctival micro-capillaries, brighter sclera white, and warm rosy medial caruncle tint.
  const v1 = smoothstep(0.02, 0, abs(mx_noise_float(p.mul(360))));
  const v2 = smoothstep(0.016, 0, abs(mx_noise_float(p.mul(620).add(7.3))));
  const vessel = v1
    .mul(0.55)
    .add(v2.mul(0.45))
    .mul(smoothstep(0.0072, 0.0125, rRaw));
  const cornerWarm = smoothstep(0.0074, 0.0135, rRaw);
  // Medial canthus (inner corner near nose bridge) carries rich rosy vascular caruncle warmth.
  const medialCorner = smoothstep(-0.0055, -0.011, p.x.mul(eyeSide)).mul(
    smoothstep(0.0045, 0.001, abs(p.y)),
  );
  const white = mix(
    vec3(0.84, 0.81, 0.77),
    vec3(0.68, 0.3, 0.25),
    vessel.mul(0.24).add(cornerWarm.mul(0.18)).add(medialCorner.mul(0.52)).clamp(0, 0.85),
  ).mul(mx_fractal_noise_float(p.mul(110), 2).mul(0.04).add(1));

  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.36 });
  const limbus = smoothstep(R * 1.07, R * 0.9, r);
  // Crisp dark blue-grey scleral transition right at the limbal border for natural iris contrast.
  const limbalRim = smoothstep(R * 1.09, R * 0.97, r)
    .mul(smoothstep(R * 0.78, R * 0.93, r))
    .mul(0.32);
  // Soft upper eyelid & lash cast shadow across the top of the iris/sclera, lighter to avoid dead eyes.
  const lidShadow = smoothstep(0.0064, 0.0006, p.y).mul(0.42).add(0.56);
  const sideShadow = smoothstep(0.0145, 0.0065, abs(p.x)).mul(0.34).add(0.66);
  const shaded = lidShadow.mul(sideShadow);
  const set = material as unknown as Record<string, N>;
  const globe = mix(white, irisColour, limbus).mul(limbalRim.oneMinus());
  set.colorNode = mix(globe, vec3(0.002), smoothstep(0.00198, 0.00174, r)).mul(shaded);

  // The wet surface: a steep glassy cornea over the iris, the round globe elsewhere.
  const curve = mix(float(0.0077), float(0.0118), smoothstep(0.0052, 0.0068, rRaw));
  const wet = vec3(p.x, p.y, curve.mul(curve).sub(rRaw.mul(rRaw)).max(1e-8).sqrt());
  set.clearcoatNode = float(0.95);
  set.clearcoatRoughnessNode = float(0.032);
  const surface = wet.normalize().toVar();
  set.clearcoatNormalNode = transformNormalToView(surface);
  set.specularIntensityNode = float(0.22);

  // Crisp studio softbox catchlights in the wet cornea (positioned below upper lid margin) + lower tear-meniscus glint.
  const mirrored = surface.mul(surface.dot(toEye).mul(2)).sub(toEye).toVar();
  const pane = (axis: N, half: number) => smoothstep(half, half * 0.78, abs(mirrored.dot(axis)));
  const keyBox = pane(vec3(0.935, 0, 0.355), 0.16)
    .mul(pane(vec3(-0.068, 0.98, -0.185), 0.15))
    .mul(smoothstep(0.2, 0.45, mirrored.dot(vec3(-0.34, 0.19, 0.92))));
  const fillBox = pane(vec3(-0.905, 0, 0.425), 0.12)
    .mul(pane(vec3(0.05, 0.99, -0.12), 0.12))
    .mul(smoothstep(0.25, 0.48, mirrored.dot(vec3(0.42, 0.12, 0.9))))
    .mul(0.38);
  // Subtle wet tear meniscus specular gleam along the lower sclera-lid contact line.
  const tearLine = smoothstep(0.0014, 0, abs(p.y.add(0.0044)))
    .mul(smoothstep(0.0095, 0.002, abs(p.x)))
    .mul(smoothstep(0.4, 0.85, surface.dot(toEye)))
    .mul(0.36);
  const corneaMask = smoothstep(0.0085, 0.006, rRaw);
  set.emissiveNode = vec3(1.0, 0.985, 0.96).mul(
    keyBox.mul(2.15).add(fillBox).mul(corneaMask).add(tearLine),
  );
  // Lids and brows hide the sky from the eye; what it mirrors are the studio softboxes above.
  material.setupLightingModel = () =>
    new StudioLighting(null, true, float(1), float(0.06)) as never;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  return { mesh, wear };
}
