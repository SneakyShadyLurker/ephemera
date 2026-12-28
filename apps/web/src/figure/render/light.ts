import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";
import { type Emitter, illuminate } from "./softbox.ts";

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
  vec3,
  vec4,
} = tsl;

/** Diffuse light leaving the skin, kept apart so it can scatter in screen space. */
export const scattered = property("vec4", "scattered");
export const pigment = property("vec4", "pigment");
/** The environment provides smooth fill. Two directional lights cast sky shadows. */
export const SKY_SHARE = 0.42;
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

const skyStrength = (data: Lit): number | undefined =>
  data.lightNode?.light?.userData.skyStrength as number | undefined;

/** Physical shading where sky lights affect only the diffuse layer. */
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
    const sky = skyStrength(data);
    const facing = normalView.dot(data.lightDirection).toVar();
    if (sky === undefined) {
      const emitter = data.lightNode?.light?.userData.emitter as Emitter | undefined;
      if (!emitter || this.tint === null) {
        super.direct(data, builder);
        return;
      }
      // The centre shadow lookup also measures the light path through thin tissue.
      const lit = facing.greaterThan(-0.35);
      const transmits = this.spread.greaterThan(0.25).and(facing.lessThan(0));
      const received = vec3(0).toVar();
      emitter.transmissionOnly.assign(lit.equal(false));
      If(lit.or(transmits), () => {
        received.assign(data.lightColor);
      });
      If(lit, () => {
        illuminate(emitter, received, (lightDirection, lightColor) =>
          super.direct({ ...data, lightDirection, lightColor }, builder),
        );
      });
      const distance = emitter.thickness;
      If(transmits.and(distance.greaterThan(0)).and(distance.lessThan(0.035)), () => {
        // Beer-Lambert falloff in metres. Blue attenuates fastest. Garments and nails block the lobe.
        const transmitted = exp(vec3(-125, -310, -530).mul(distance));
        const weight = facing
          .negate()
          .mul(smoothstep(0.25, 0.55, this.spread))
          .mul(0.38 / Math.PI);
        data.reflectedLight.directDiffuse.addAssign(
          diffuseContribution
            .mul(vec3(...emitter.box.colour))
            .mul(transmitted)
            .mul(weight),
        );
      });
      return;
    }
    If(facing.greaterThan(-0.1), () => {
      const light = facing.clamp().mul(data.lightColor);
      data.reflectedLight.directDiffuse.addAssign(
        light.mul(BRDF_Lambert({ diffuseColor: diffuseContribution })),
      );
      const arrived = data.lightColor.y.div(sky).clamp();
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
    builder.context.reflectedLight.indirectDiffuse.mulAssign(SKY_SHARE);
    if (this.sheen) this.sheenSpecularIndirect.mulAssign(SKY_SHARE);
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
  private readonly absorption: N;
  private readonly rough: N;
  private readonly tilt: N;
  private readonly seenAsin: N;
  private readonly vPerp: N;
  private readonly depth: (direction: N) => N;

  constructor(tangent: N, colour: N, shade: N, seed: N, roughness: N, depth: (direction: N) => N) {
    super(null, false);
    this.tangent = tangent;
    this.colour = colour;
    this.shade = shade;
    this.depth = depth;
    // Effective RGB absorption from the supplied reflectance. This retains
    // pigment variation and works for dyed lengths as well as natural hair.
    this.absorption = tsl.log(colour).negate().mul(0.48).toVar();
    this.rough = roughness.mul(seed.mul(0.32).add(0.84)).toVar();
    this.tilt = seed.sub(0.5).mul(0.045).toVar();
    const seen = tangent.dot(positionViewDirection).clamp(-1, 1).toVar();
    this.seenAsin = asin(seen).toVar();
    this.vPerp = positionViewDirection.sub(tangent.mul(seen)).normalize().toVar();
  }

  override direct({ lightDirection: L, lightColor, reflectedLight }: Lit): void {
    const T = this.tangent;
    const along = T.dot(L).clamp(-1, 1).toVar();
    const facing = sqrt(max(along.mul(along).oneMinus(), 0)).toVar();
    const polar = asin(along).toVar();
    const tilt = polar.add(this.seenAsin).mul(0.5).add(this.tilt).toVar();
    const azimuth = L.sub(T.mul(along)).normalize().dot(this.vPerp).clamp(-1, 1).toVar();
    const half = sqrt(azimuth.mul(0.5).add(0.5)).toVar();
    const incidence = cos(polar.sub(this.seenAsin).mul(0.5)).clamp(0.15, 1).toVar();
    const fresnel = incidence.mul(half).oneMinus().pow(5).mul(0.954).add(0.046).toVar();
    const lobe = (shift: number, width: number) => {
      const sigma = this.rough.mul(width).toVar();
      const v = tilt.sub(shift).div(sigma);
      return exp(v.mul(v).mul(-0.5)).div(sigma.mul(2.50663));
    };
    const through = exp(this.absorption.negate().div(incidence)).toVar();
    // R, TT and TRT. The longer, twice refracted path tints the secondary highlight.
    const surface = lobe(-0.078, 0.097).mul(half).mul(fresnel).mul(0.25);
    const transmission = through
      .mul(lobe(0.035, 0.145))
      .mul(azimuth.negate().max(0).pow(3))
      .mul(0.18);
    const inner = through.mul(through).mul(lobe(0.126, 0.185)).mul(half.pow(3)).mul(0.15);
    const unblocked = exp(this.depth(L).mul(-0.68)).toVar();
    const light = lightColor.mul(this.shade).mul(facing).toVar();
    // Broad, coloured scatter fills the shadows as the direct paths attenuate.
    const scattered = through.mul(unblocked.oneMinus()).mul(0.12);
    const body = this.colour.mul(unblocked.mul(0.25).add(0.055)).add(scattered);
    reflectedLight.directDiffuse.addAssign(light.mul(body));
    reflectedLight.directSpecular.addAssign(
      light.mul(surface.add(inner).add(transmission)).mul(unblocked),
    );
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

/** Also integrate the light reaching an unobstructed floor for backdrop normalization. */
export function skyTexture(w = 256, h = 128): { map: THREE.DataTexture; floor: number } {
  let floor = 0;
  const data = new Float32Array(4 * w * h);
  for (let j = 0; j < h; j++) {
    const theta = ((j + 0.5) / h - 0.5) * Math.PI;
    const y = Math.sin(theta);
    const c = Math.cos(theta);
    const solidAngle = (2 * Math.PI ** 2 * c) / (w * h);
    for (let i = 0; i < w; i++) {
      const phi = ((i + 0.5) / w - 0.5) * 2 * Math.PI;
      const colour = sky(Math.cos(phi) * c, y, Math.sin(phi) * c);
      floor += colour[1] * Math.max(0, y) * solidAngle;
      data.set([...colour, 1], 4 * (j * w + i));
    }
  }
  const map = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  map.mapping = THREE.EquirectangularReflectionMapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return { map, floor };
}
