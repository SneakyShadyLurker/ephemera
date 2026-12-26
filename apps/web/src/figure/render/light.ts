import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";

const {
  BRDF_Lambert,
  asin,
  cos,
  diffuseContribution,
  exp,
  float,
  If,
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
  context: {
    radiance: N;
    reflectedLight: { directDiffuse: N; directSpecular: N; indirectDiffuse: N };
  };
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
    if (sky === undefined && this.tint === null) {
      super.direct(data, builder);
      return;
    }
    const facing = normalView.dot(data.lightDirection).toVar();
    // Looking a light up in its shadows is dear, and skin that faces away has nothing of it.
    if (sky === undefined) {
      If(facing.greaterThan(0), () => super.direct(data, builder));
      return;
    }
    If(facing.greaterThan(-0.1), () => {
      const light = facing.clamp().mul(data.lightColor);
      data.reflectedLight.directDiffuse.addAssign(
        light.mul(BRDF_Lambert({ diffuseColor: diffuseContribution })),
      );
      const arrived = data.lightColor.y.div(skyFull[sky - 1]!).clamp();
      open.addAssign(arrived.mul(smoothstep(-0.1, 0.25, facing)).mul(0.5));
    });
  }

  override start(builder: Builder): void {
    open.assign(0.1);
    // Named before the first light: a sum that began inside one light's branch would begin anew in the next.
    const { directDiffuse, directSpecular } = builder.context.reflectedLight;
    for (const sum of [directDiffuse, directSpecular]) sum.assign(vec3(0));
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
  private readonly colourInner: N;
  private readonly colourThrough: N;
  private readonly seenAsin: N;
  private readonly vPerp: N;

  /** `tangent` in view space; `shade` is how much of the light passes the hair around it. */
  constructor(tangent: N, colour: N, shade: N) {
    super(null, false);
    this.tangent = tangent;
    this.colour = colour;
    this.shade = shade;
    // Light-invariant per-pixel Marschner terms hoisted once across all five directional lights.
    this.colourInner = colour.pow(vec3(0.55)).toVar();
    this.colourThrough = colour.pow(vec3(0.42)).toVar();
    const seen = tangent.dot(positionViewDirection).clamp(-1, 1).toVar();
    this.seenAsin = asin(seen).toVar();
    this.vPerp = positionViewDirection.sub(tangent.mul(seen)).normalize().toVar();
  }

  override direct({ lightDirection: L, lightColor, reflectedLight }: Lit): void {
    const T = this.tangent;
    const along = T.dot(L).clamp(-1, 1).toVar();
    const facing = sqrt(max(along.mul(along).oneMinus(), 0)).toVar();
    const tilt = asin(along).add(this.seenAsin).mul(0.5).toVar();
    // The angle around the fibre between where light comes from and where it goes.
    const across = L.sub(T.mul(along)).normalize().dot(this.vPerp).clamp(-1, 1).toVar();
    const lobe = (shift: number, width: number) => {
      const z = tilt.sub(shift).mul(1 / width);
      return exp(z.mul(z).mul(-0.5)).mul(1 / (width * 2.507));
    };
    const half = sqrt(across.mul(0.5).add(0.5)).toVar();
    const half3 = half.mul(half).mul(half);
    const back = across.negate().max(0).toVar();
    const back3 = back.mul(back).mul(back);
    const surface = lobe(-0.07, 0.11).mul(half).mul(0.0065);
    const inner = this.colourInner.mul(lobe(0.12, 0.2)).mul(half3).mul(0.07);
    const through = this.colourThrough.mul(lobe(0.03, 0.16)).mul(back3).mul(0.13);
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

/** Running sums of `values`, and what they come to. */
function sums(values: readonly number[]): Float64Array {
  let total = 0;
  return Float64Array.from(values, (value) => (total += value));
}

/** Where `share` of the way through some running sums lies: which entry, and how far into it. */
function through(sum: Float64Array, share: number): readonly [index: number, within: number] {
  const want = share * sum[sum.length - 1]!;
  let a = 0;
  let b = sum.length - 1;
  while (a < b) {
    const middle = (a + b) >> 1;
    if (sum[middle]! <= want) a = middle + 1;
    else b = middle;
  }
  const from = a === 0 ? 0 : sum[a - 1]!;
  return [a, Math.min(1, Math.max(0, (want - from) / (sum[a]! - from)))];
}

const ROWS = 48;
const COLUMNS = 96;

/**
 * Picks sky directions in proportion to brightness: first how high, then which
 * way around, so that points spread evenly over a square come out spread as
 * evenly over the sky.
 */
export class SkySampler {
  /** Irradiance on an open, level floor. */
  readonly floor: number;
  private readonly colours: readonly Vec[];
  private readonly heights: Float64Array;
  private readonly around: readonly Float64Array[];

  constructor() {
    const colour = (row: number, column: number): Vec => {
      const phi = ((column + 0.5) / COLUMNS) * 2 * Math.PI;
      const y = 1 - (2 * (row + 0.5)) / ROWS;
      const flat = Math.sqrt(1 - y * y);
      return sky(Math.cos(phi) * flat, y, Math.sin(phi) * flat);
    };
    this.colours = Array.from({ length: ROWS * COLUMNS }, (_, c) =>
      colour(Math.floor(c / COLUMNS), c % COLUMNS),
    );
    const rows = Array.from({ length: ROWS }, (_, row) =>
      this.colours.slice(row * COLUMNS, (row + 1) * COLUMNS),
    );
    this.around = rows.map((row) => sums(row.map(brightness)));
    this.heights = sums(this.around.map((row) => row[COLUMNS - 1]!));
    this.floor = rows.reduce((floor, row, j) => {
      const y = Math.max(0, 1 - (2 * (j + 0.5)) / ROWS);
      return floor + row.reduce((sum, c) => sum + c[1], 0) * y * CELL;
    }, 0);
  }

  sample([u, v]: readonly [number, number]): { direction: THREE.Vector3; colour: Vec } {
    const [row, down] = through(this.heights, u);
    const [column, on] = through(this.around[row]!, v);
    const phi = ((column + on) / COLUMNS) * 2 * Math.PI;
    const y = 1 - (2 * (row + down)) / ROWS;
    const flat = Math.sqrt(Math.max(0, 1 - y * y));
    const c = this.colours[row * COLUMNS + column]!;
    // Radiance over probability density.
    const k = (CELL * this.heights[ROWS - 1]!) / brightness(c);
    return {
      direction: new THREE.Vector3(Math.cos(phi) * flat, y, Math.sin(phi) * flat),
      colour: [c[0] * k, c[1] * k, c[2] * k],
    };
  }
}

const brightness = ([r, g, b]: Vec): number => (r + g + b) / 3;
/** The part of the sphere one cell of the sampler covers, in steradians. */
const CELL = (4 * Math.PI) / (ROWS * COLUMNS);
