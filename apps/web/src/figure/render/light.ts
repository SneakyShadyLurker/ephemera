import * as THREE from "three/webgpu";
import { SUNLIGHT, shade } from "./daylight.ts";
import { type N, tsl } from "./nodes.ts";
import { fastAsin, type RayScene } from "./rays.ts";
import { facet, type Transmission } from "./sunlight.ts";

const {
  cameraWorldMatrix,
  cos,
  diffuseContribution,
  exp,
  exp2,
  float,
  If,
  log2,
  mix,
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

const SUNLIGHT_MEAN = (SUNLIGHT[0] + SUNLIGHT[1] + SUNLIGHT[2]) / 3;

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
    const hasFacet = facet.dot(facet).greaterThan(0.25);
    const geoFacing = hasFacet.select(facet.dot(data.lightDirection), facing).toVar();
    const lit = facing.greaterThan(0).and(geoFacing.greaterThan(-0.02));
    const horizon = smoothstep(-0.02, 0.06, geoFacing);
    if (!transmission || this.tint === null) {
      // What faces away from the sun needs no look at its shadows.
      const received = vec3(0).toVar();
      If(lit, () => {
        received.assign(data.lightColor.mul(horizon));
      });
      super.direct({ ...data, lightColor: received }, builder);
      return;
    }
    // Gate back-facing subsurface transmission on smooth geometric `geoFacing` so micro-bumped
    // skin normals near the shadow terminator never trigger grazing-edge glowing dots.
    const transmits = this.spread.greaterThan(0.25).and(geoFacing.lessThan(-0.1));
    // Reading lightColor runs the shadow filter. From behind it measures the filtered light path
    // through thin tissue instead, and answers only whether the room lets the sun in.
    const received = vec3(0).toVar();
    transmission.transmissionOnly.assign(lit.equal(false));
    If(lit.or(transmits), () => {
      received.assign(data.lightColor);
    });
    // The scattering pass needs the sums outside the conditional shadow lookup.
    super.direct({ ...data, lightColor: lit.select(received.mul(horizon), vec3(0)) }, builder);
    const distance = transmission.thickness;
    If(transmits.and(distance.greaterThan(0.0018)).and(distance.lessThan(0.035)), () => {
      // Beer-Lambert falloff in metres with a small epidermal floor so grazing silhouettes never
      // blow out while backlit ears, nostrils and fingers glow softly.
      const transmitted = exp(vec3(-125, -310, -530).mul(distance.add(0.0038)));
      const weight = geoFacing
        .negate()
        .mul(smoothstep(-0.1, -0.34, geoFacing))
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
      const window = shade((towards, half, cosHalf, sinHalf) =>
        people.open(from, n, towards, half, cosHalf, sinHalf),
      );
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

/** A broad, soft fill just above the lens keeps the return walls of
 * unpigmented folds readable even when the studio window is behind them. */
export class ClayLighting extends StudioLighting {
  constructor() {
    super(null, false);
  }

  override direct(data: Lit, builder: Builder): void {
    super.direct({ ...data, lightColor: data.lightColor.mul(0.73) }, builder);
  }

  override indirectDiffuse(builder: Builder): void {
    const fill = normalView
      .dot(vec3(-0.31, 0.21, 0.927))
      .add(0.26)
      .max(0);
    builder.context.irradiance.addAssign(vec3(fill.mul(0.52).add(0.28)));
    super.indirectDiffuse(builder);
  }

  override finish(builder: Builder): void {
    super.finish(builder);
    // Transport squares this channel to recover diffuse reflectance.
    // Leave scattering and its diffusion radius at zero for solid clay.
    pigment.assign(vec4(sqrt(diffuseContribution), 0));
  }
}

/** Light on the room, where the people hide too little of the window to be worth asking. */
export class RoomLighting extends StudioLighting {
  protected override readonly hidden = false;

  constructor() {
    super(null, false);
  }
}

/** Light on translucent brow and lash tubes: skips body-wide window ray tests. */
export class BrowLighting extends StudioLighting {
  protected override readonly hidden = false;

  constructor() {
    super(null, false);
  }
}

/** What a hair's light is worked out from, all in the camera's space. */
interface Fibre {
  /** The way it runs, towards the tip. */
  tangent: N;
  /** What a full head of it reflects. */
  colour: N;
  /** Precomputed `log2(colour)` in outer fragment scope, shared across direct and indirect lobes. */
  logColour: N;
  /** A number from 0 to 1 of its own. */
  seed: N;
  /** Its roughness beside smooth, dry hair. */
  roughness: N;
  /** How much of the light around reaches it through the hair, from 0 to 1. */
  open: N;
}

/**
 * Light on a hair, after Marschner (2003) with the lobes Karis (2016) fits to
 * it: a white highlight off the surface, tilted to the root, a coloured one
 * that went through the fibre and back, tilted to the tip, and light that
 * shines through from behind. What the hair in front lets through reaches it
 * coloured, and scatters on from fibre to fibre.
 */
export class HairLighting extends StudioLighting {
  private readonly fibre: Fibre;

  constructor(fibre: Fibre) {
    super(null, false);
    this.fibre = fibre;
  }

  /** The three single paths and the light that wandered, for light along `L` that `through` of is left. */
  private paths(L: N, through: N) {
    const { tangent, colour, logColour: logCol, seed, roughness } = this.fibre;
    const alongView = tangent.dot(positionViewDirection).clamp(-1, 1).toVar();
    const viewAcross = positionViewDirection.sub(tangent.mul(alongView)).normalize().toVar();
    // Scales lift a little differently on every fibre, which breaks a highlight up into glints.
    const tilt = seed.sub(0.5).mul(0.17).toVar();
    const wide = roughness.mul(tsl.fract(seed.mul(7.31)).mul(0.5).add(0.72)).toVar();
    const alongLight = tangent.dot(L).clamp(-1, 1).toVar();
    const across = L.sub(tangent.mul(alongLight)).normalize().toVar();
    const azimuth = across.dot(viewAcross).clamp(-1, 1).toVar();
    const half = sqrt(azimuth.mul(0.5).add(0.5)).toVar();
    const difference = cos(fastAsin(alongLight).sub(fastAsin(alongView)).mul(0.5))
      .max(0.2)
      .toVar();
    const lobe = (shift: number, width: number) => {
      const w = wide.mul(width).toVar();
      const x = alongLight.add(alongView).sub(tilt).sub(shift).div(w);
      return exp(x.mul(x).mul(-0.5)).div(w.mul(2.50663));
    };
    const fresnel = (c: N) => {
      const f1 = c.oneMinus().max(0).toVar();
      const f2 = f1.mul(f1).toVar();
      return f2.mul(f2).mul(f1).mul(0.9535).add(0.0465);
    };
    const surface = lobe(-0.075, 0.13)
      .mul(half)
      .mul(0.25)
      .mul(fresnel(difference.mul(half)));
    const invDiff = float(1).div(difference).toVar();
    const inside = exp2(logCol.mul(invDiff.mul(0.42)));
    const behind = inside
      .mul(lobe(0.035, 0.2))
      .mul(exp(azimuth.mul(-3.65).sub(3.98)))
      .mul(0.86);
    const back = exp2(logCol.mul(invDiff.mul(0.8)))
      .mul(lobe(0.15, 0.26))
      .mul(exp(azimuth.mul(17).sub(16.78)))
      .mul(0.085);
    // Light that has wandered between fibres takes on their colour as it goes deeper.
    const luma = colour
      .dot(vec3(0.2126, 0.7152, 0.0722))
      .max(0.001)
      .toVar();
    const wander = viewAcross
      .dot(L)
      .add(1)
      .mul(0.25)
      .mul(1 / Math.PI);
    const scattered = exp2(
      logCol
        .mul(mix(0.82, 0.62, luma.sqrt()))
        .add(logCol.sub(log2(luma)).mul(through.oneMinus().mul(0.3))),
    )
      .mul(wander)
      .mul(0.66);
    return { glint: surface.add(back).add(behind).toVar(), scattered };
  }

  override direct({ lightDirection: L, lightColor, reflectedLight }: Lit): void {
    const received = lightColor.toVar();
    const dd = vec3(0).toVar();
    const ds = vec3(0).toVar();
    If(received.x.add(received.y).add(received.z).greaterThan(0.0001), () => {
      const through = received
        .dot(vec3(1 / 3))
        .div(SUNLIGHT_MEAN)
        .clamp(0, 1)
        .toVar();
      const { colour } = this.fibre;
      const { glint, scattered } = this.paths(L, through);
      ds.assign(received.mul(glint));
      // Scattered light reaches further into the hair than a straight ray does.
      dd.assign(
        received.mul(scattered).div(through.max(0.0004).pow(colour.sqrt().mul(0.3).add(0.38))),
      );
    });
    // Keep accumulator addAssign at outer scope so TSL declares directDiffuse/Specular outside the branch.
    reflectedLight.directDiffuse.addAssign(dd);
    reflectedLight.directSpecular.addAssign(ds);
  }

  protected override readonly hidden = false;

  override indirectSpecular(builder: Builder): void {
    const { logColour, open } = this.fibre;
    // The room mirrored off the surfaces, and coloured where it went through them.
    const { radiance, reflectedLight } = builder.context as Builder["context"] & {
      reflectedLight: { indirectSpecular: N };
    };
    reflectedLight.indirectSpecular.addAssign(
      radiance.mul(open.mul(open)).mul(exp2(logColour.mul(0.85)).mul(0.17).add(0.009)),
    );
  }

  override indirectDiffuse(builder: Builder): void {
    const { colour, logColour, open } = this.fibre;
    const { irradiance, reflectedLight } = builder.context;
    // Pale fibres hand on most of the light they meet, so shade between them fills up again.
    const passed = open.div(colour.sqrt().mul(open.oneMinus()).mul(0.92).oneMinus());
    reflectedLight.indirectDiffuse.addAssign(
      irradiance
        .mul(exp2(logColour.mul(0.8)))
        .mul(passed)
        .mul(1 / Math.PI),
    );
  }
}
