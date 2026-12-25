import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";

const {
  BRDF_Lambert,
  asin,
  cos,
  diffuseContribution,
  exp,
  float,
  max,
  normalView,
  positionViewDirection,
  property,
  smoothstep,
  sqrt,
  uniform,
  vec3,
  vec4,
} = tsl;

/** Diffuse light leaving the skin, kept apart so it can scatter in screen space. */
export const scattered = property("vec4", "scattered");
export const pigment = property("vec4", "pigment");
/** How much of the smooth sky light is used directly instead of being sampled with shadows. */
export const skyShare = uniform(1);
/** Unshadowed strength of each sky sample, to tell how much of it arrived. */
export const skyFull = [uniform(1), uniform(1)] as const;
const open = property("float", "openSky");

/** The parts of three's lighting context that these models touch. */
interface Lit {
  lightNode?: { light?: THREE.Light };
  lightDirection: N;
  lightColor: N;
  reflectedLight: { directDiffuse: N; directSpecular: N };
}
interface Builder {
  context: { radiance: N; reflectedLight: { directDiffuse: N; indirectDiffuse: N } };
}
/** The base class with the hooks its own types leave out. */
const Physical = THREE.PhysicalLightingModel as unknown as new (
  clearcoat?: boolean,
  sheen?: boolean,
) => {
  clearcoat: boolean;
  sheen: boolean;
  clearcoatRadiance: N;
  sheenSpecularIndirect: N;
  start(builder: Builder): void;
  direct(data: Lit, builder: Builder): void;
  indirectDiffuse(builder: Builder): void;
  indirectSpecular(builder: Builder): void;
  finish(builder: Builder): void;
};

const skyOf = (data: Lit): number | undefined =>
  data.lightNode?.light?.userData.sky as number | undefined;

/** Physical shading where sky samples light only the diffuse layer. */
export class StudioLighting extends Physical {
  private readonly tint: N | null;
  private readonly spread: N;
  private readonly cavity: N;

  /** `tint` is the root of the surface's colour, for skin alone: its light scatters by `spread`. */
  constructor(
    tint: N | null,
    clearcoat: boolean,
    spread: N = float(1),
    cavity: N = float(1),
    sheen = false,
  ) {
    super(clearcoat, sheen);
    this.tint = tint;
    this.spread = spread;
    this.cavity = cavity;
  }

  override direct(data: Lit, builder: Builder): void {
    const sky = skyOf(data);
    if (sky === undefined) {
      super.direct(data, builder);
      return;
    }
    const facing = normalView.dot(data.lightDirection);
    const light = facing.clamp().mul(data.lightColor);
    data.reflectedLight.directDiffuse.addAssign(
      light.mul(BRDF_Lambert({ diffuseColor: diffuseContribution })),
    );
    const arrived = data.lightColor.y.div(skyFull[sky - 1]!).clamp();
    open.addAssign(arrived.mul(smoothstep(-0.1, 0.25, facing)).mul(0.5));
  }

  override start(builder: Builder): void {
    open.assign(0.1);
    super.start(builder);
  }

  override indirectSpecular(builder: Builder): void {
    open.assign(open.sub(0.2).div(0.8).max(0).mul(this.cavity));
    builder.context.radiance.mulAssign(open.clamp());
    if (this.clearcoat) this.clearcoatRadiance.mulAssign(open.clamp());
    super.indirectSpecular(builder);
  }

  override indirectDiffuse(builder: Builder): void {
    super.indirectDiffuse(builder);
    builder.context.reflectedLight.indirectDiffuse.mulAssign(skyShare);
    if (this.sheen) this.sheenSpecularIndirect.mulAssign(skyShare);
  }

  override finish(builder: Builder): void {
    super.finish(builder);
    const { directDiffuse, indirectDiffuse } = builder.context.reflectedLight;
    if (this.tint === null) {
      scattered.assign(vec4(0));
      pigment.assign(vec4(0));
      return;
    }
    scattered.assign(vec4(directDiffuse.add(indirectDiffuse).div(this.tint.max(0.02)), 1));
    pigment.assign(vec4(this.tint, this.spread));
  }
}

/**
 * Light on a hair, after Marschner: a pale highlight off the surface, tilted
 * to the root, a coloured one that went through the fibre and back, tilted to
 * the tip, and light that shines through from behind.
 */
export class HairLighting extends StudioLighting {
  private readonly tangent: N;
  private readonly colour: N;
  private readonly shade: N;

  /** `tangent` in view space; `shade` is how much of the light passes the hair around it. */
  constructor(tangent: N, colour: N, shade: N) {
    super(null, false);
    this.tangent = tangent;
    this.colour = colour;
    this.shade = shade;
  }

  override direct({ lightDirection: L, lightColor, reflectedLight }: Lit): void {
    const T = this.tangent;
    const V = positionViewDirection;
    const along = T.dot(L).clamp(-1, 1).toVar();
    const seen = T.dot(V).clamp(-1, 1).toVar();
    const facing = sqrt(max(along.mul(along).oneMinus(), 0)).toVar();
    const tilt = asin(along).add(asin(seen)).mul(0.5).toVar();
    // The angle around the fibre between where light comes from and where it goes.
    const across = L.sub(T.mul(along))
      .normalize()
      .dot(V.sub(T.mul(seen)).normalize())
      .clamp(-1, 1)
      .toVar();
    const lobe = (shift: number, width: number) =>
      exp(tilt.sub(shift).div(width).pow(2).mul(-0.5)).div(width * 2.507);
    const half = sqrt(across.mul(0.5).add(0.5));
    const surface = lobe(-0.07, 0.11).mul(half).mul(0.0065);
    const inner = this.colour.pow(vec3(0.55)).mul(lobe(0.12, 0.2)).mul(half.pow(3)).mul(0.07);
    const through = this.colour
      .pow(vec3(0.42))
      .mul(lobe(0.03, 0.16))
      .mul(across.negate().max(0).pow(3))
      .mul(0.13);
    const light = lightColor.mul(this.shade).toVar();
    const body = this.colour
      .mul(facing.mul(0.34))
      .mul(cos(across.oneMinus().mul(0.6)).mul(0.35).add(0.65));
    reflectedLight.directDiffuse.addAssign(light.mul(body));
    reflectedLight.directSpecular.addAssign(light.mul(facing).mul(surface.add(inner).add(through)));
  }

  override indirectSpecular(): void {}

  override indirectDiffuse(builder: Builder): void {
    super.indirectDiffuse(builder);
    builder.context.reflectedLight.indirectDiffuse.mulAssign(this.shade);
  }
}

type Vec = [number, number, number];

/** A quiet daylight studio: a bright ceiling, soft walls, a little bounce. Radiance by direction. */
export function sky(x: number, y: number, z: number): Vec {
  const up = Math.max(0, y);
  const lobe = (dx: number, dy: number, dz: number, k: number) =>
    Math.exp(k * (x * dx + y * dy + z * dz - 1));
  const base = 0.16 + 0.34 * up ** 0.8 + 0.05 * Math.max(0, -y);
  const window = 0.9 * lobe(-0.62, 0.45, 0.643, 9);
  const back = 0.55 * lobe(0.7, 0.35, -0.622, 7);
  const top = 0.7 * lobe(0, 0.98, 0.2, 6);
  return [
    base + window * 1.02 + back * 0.9 + top,
    base + window + back * 0.97 + top,
    base * 1.04 + window * 0.96 + back * 1.08 + top,
  ];
}

export function skyTexture(w = 256, h = 128): THREE.DataTexture {
  const data = new Float32Array(4 * w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const phi = ((i + 0.5) / w - 0.5) * 2 * Math.PI;
      const theta = ((j + 0.5) / h - 0.5) * Math.PI;
      const c = Math.cos(theta);
      data.set([...sky(Math.cos(phi) * c, Math.sin(theta), Math.sin(phi) * c), 1], 4 * (j * w + i));
    }
  }
  const map = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  map.mapping = THREE.EquirectangularReflectionMapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

/** Picks sky directions in proportion to brightness, evenly spread over time. */
export class SkySampler {
  /** Irradiance on an open, level floor. */
  readonly floor: number;
  private readonly rows = 48;
  private readonly columns = 96;
  private readonly sums: Float64Array;
  private readonly directions: Vec[] = [];

  constructor() {
    const cells = this.rows * this.columns;
    this.sums = new Float64Array(cells);
    let total = 0;
    let floor = 0;
    for (let c = 0; c < cells; c++) {
      const phi = (((c % this.columns) + 0.5) / this.columns) * 2 * Math.PI;
      const y = 1 - (2 * (Math.floor(c / this.columns) + 0.5)) / this.rows;
      const flat = Math.sqrt(1 - y * y);
      const d: Vec = [Math.cos(phi) * flat, y, Math.sin(phi) * flat];
      const s = sky(...d);
      this.directions.push(d);
      total += (s[0] + s[1] + s[2]) / 3;
      this.sums[c] = total;
      floor += (Math.max(0, y) * s[1] * 4 * Math.PI) / cells;
    }
    this.floor = floor;
  }

  sample(u: number, jitter: readonly [number, number]) {
    const cells = this.sums.length;
    const total = this.sums[cells - 1]!;
    let a = 0;
    let b = cells - 1;
    while (a < b) {
      const middle = (a + b) >> 1;
      if (this.sums[middle]! < u * total) a = middle + 1;
      else b = middle;
    }
    const phi = (((a % this.columns) + jitter[0]) / this.columns) * 2 * Math.PI;
    const y = 1 - (2 * (Math.floor(a / this.columns) + jitter[1])) / this.rows;
    const flat = Math.sqrt(Math.max(0, 1 - y * y));
    const s = sky(...this.directions[a]!);
    // Radiance over probability density.
    const k = ((4 * Math.PI) / cells) * (total / ((s[0] + s[1] + s[2]) / 3));
    return {
      direction: new THREE.Vector3(Math.cos(phi) * flat, y, Math.sin(phi) * flat),
      colour: [s[0] * k, s[1] * k, s[2] * k] as Vec,
    };
  }
}
