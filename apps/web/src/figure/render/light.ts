import * as THREE from "three/webgpu";
import { shade } from "./daylight.ts";
import { type N, tsl } from "./nodes.ts";
import type { RayScene } from "./rays.ts";
import type { Transmission } from "./sunlight.ts";

const {
  asin,
  cameraWorldMatrix,
  cos,
  diffuseContribution,
  exp,
  float,
  If,
  max,
  normalView,
  positionViewDirection,
  positionWorld,
  property,
  roughness,
  smoothstep,
  sqrt,
  vec3,
  vec4,
} = tsl;

/** Diffuse light leaving the skin, kept apart so it can scatter in screen space. */
export const scattered = property("vec4", "scattered");
export const pigment = property("vec4", "pigment");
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
    irradiance: N;
    reflectedLight: { directDiffuse: N; directSpecular: N; indirectDiffuse: N };
  };
}
/** The base class with the hooks its own types leave out. */
const Physical = THREE.PhysicalLightingModel as unknown as new (
  clearcoat?: boolean,
  sheen?: boolean,
) => {
  clearcoat: boolean;
  clearcoatRadiance: N;
  direct(data: Lit, builder: Builder): void;
  indirect(builder: Builder): void;
  indirectDiffuse(builder: Builder): void;
  indirectSpecular(builder: Builder): void;
  finish(builder: Builder): void;
};

/** Direct sunlight, with a separate diffuse layer for skin scattering. */
export class StudioLighting extends Physical {
  private readonly tint: N | null;
  private readonly spread: N;
  private readonly cavity: N;
  private people: RayScene | undefined;
  /** Whether the people hide some of the window from here that is worth asking about. */
  protected readonly hidden: boolean = true;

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
    this.people = data.lightNode?.light?.userData.people as RayScene | undefined;
    const transmission = data.lightNode?.light?.userData.transmission as Transmission | undefined;
    const facing = normalView.dot(data.lightDirection).toVar();
    const lit = facing.greaterThan(0);
    if (!transmission || this.tint === null) {
      // What faces away from the sun needs no look at its shadows.
      const received = vec3(0).toVar();
      If(lit, () => {
        received.assign(data.lightColor);
      });
      super.direct({ ...data, lightColor: received }, builder);
      return;
    }
    const transmits = this.spread.greaterThan(0.25).and(facing.lessThan(0));
    // Reading lightColor runs the shadow filter. From behind it measures the light path
    // through thin tissue instead, and answers only whether the room lets the sun in.
    const received = vec3(0).toVar();
    transmission.transmissionOnly.assign(lit.equal(false));
    If(lit.or(transmits), () => {
      received.assign(data.lightColor);
    });
    // The scattering pass needs the sums outside the conditional shadow lookup.
    super.direct({ ...data, lightColor: received }, builder);
    const distance = transmission.thickness;
    If(transmits.and(distance.greaterThan(0)).and(distance.lessThan(0.035)), () => {
      // Beer-Lambert falloff in metres. Blue attenuates fastest. Garments and nails block the lobe.
      const transmitted = exp(vec3(-125, -310, -530).mul(distance));
      const weight = facing
        .negate()
        .mul(smoothstep(0.25, 0.55, this.spread))
        .mul(0.38 / Math.PI);
      data.reflectedLight.directDiffuse.addAssign(
        diffuseContribution.mul(received).mul(transmitted).mul(weight),
      );
    });
  }

  /** The picture of the room knows nothing of the people in it. Take away what they hide of the window. */
  override indirect(builder: Builder): void {
    const { people } = this;
    if (people && this.hidden) {
      const n = normalView.transformDirection(cameraWorldMatrix).toVar();
      const from = positionWorld.add(n.mul(0.012)).toVar();
      const window = shade((towards, half) => people.open(from, n, towards, half));
      window.irradiance(builder.context.irradiance, n);
      const r = positionViewDirection
        .negate()
        .reflect(normalView)
        .transformDirection(cameraWorldMatrix)
        .toVar();
      const { radiance } = builder.context;
      const before = radiance.toVar();
      window.radiance(radiance, r, roughness);
      if (this.clearcoat)
        this.clearcoatRadiance.assign(this.clearcoatRadiance.sub(before.sub(radiance)).max(0));
    }
    super.indirect(builder);
  }

  override indirectSpecular(builder: Builder): void {
    builder.context.radiance.mulAssign(this.cavity);
    if (this.clearcoat) this.clearcoatRadiance.mulAssign(this.cavity);
    super.indirectSpecular(builder);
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

/** Light on the room, where the people hide too little of the window to be worth asking. */
export class RoomLighting extends StudioLighting {
  protected override readonly hidden = false;

  constructor() {
    super(null, false);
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
      // The directional beam resolves individual glints. Integrate over
      // the variation of tangents within a lock, preserving the lobe area.
      const sigma = sqrt(
        this.rough
          .mul(width)
          .pow(2)
          .add(0.095 ** 2),
      ).toVar();
      const v = tilt.sub(shift).div(sigma);
      return exp(v.mul(v).mul(-0.5)).div(sigma.mul(2.50663));
    };
    const through = exp(this.absorption.negate().div(incidence)).toVar();
    // R, TT and TRT. Weight the glints for a partly covered pixel, so
    // a single fibre crossing the sun cannot flash at full intensity.
    const surface = lobe(-0.078, 0.097).mul(half).mul(fresnel).mul(0.08);
    const transmission = through
      .mul(lobe(0.035, 0.145))
      .mul(azimuth.negate().max(0).pow(3))
      .mul(0.058);
    const inner = through.mul(through).mul(lobe(0.126, 0.185)).mul(half.pow(3)).mul(0.048);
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

  protected override readonly hidden = false;

  override indirectSpecular(): void {}

  override indirectDiffuse(builder: Builder): void {
    super.indirectDiffuse(builder);
    builder.context.reflectedLight.indirectDiffuse.mulAssign(this.shade);
  }
}
