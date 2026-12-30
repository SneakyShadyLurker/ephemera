import type { FigureSpec, FigureState } from "@ephemera/core";
import { PALM, palmSupport } from "../body/hand.ts";
import { clamp, long, mix, smooth } from "../body/model.ts";
import { PAPILLA } from "../body/sections.ts";
import { nippleSideDimensions } from "../render/nipples.ts";
import { SKIN_FRICTION } from "./contact.ts";
import { GRAVITY } from "./tissue.ts";

/*
 * Viscoelastic nipple-areola tissue dynamics: firmness-driven cantilever
 * bending, subareolar cushion compliance, axial compression with
 * volume-preserving Poisson radial bulge, and Coulomb sliding friction
 * against palms, arm/thigh capsules, opposing breast cleavage, and floor.
 *
 * Shared 1:1 between this CPU reference solver (unit-tested directly) and the
 * GPU compute pass in `render/dynamics.ts`.
 */

/** Maximum axial compression fraction before tissue locks against breast wall. */
export const NIPPLE_MAX_COMPRESS = 0.54;
/** Envelope of the local areolar motion. The volume solver carries the
 * breast's mass. Only the raised layer adds differential inertia here.
 * At the reference 20 rad/s, one g deflects a fully mobile patch by an
 * estimated tenth of its relief. Contact loads the whole patch directly. */
export const CUSHION = {
  travel: 0.22,
  extraSink: 0.5,
  baseGive: 0.00032,
  minRate: 12,
  inertiaPerMetre: (0.1 * 20 ** 2) / GRAVITY,
};
/** Maximum lateral tip deflection as a fraction of cantilever height. */
export const NIPPLE_MAX_BEND_RATIO = 0.56;
/** Maximum Poisson radial expansion multiplier under full compression. */
export const NIPPLE_MAX_BULGE = 1.48;
/** Internal substeps per physics batch for crisp contact & spring stability. */
export const NIPPLE_SUBSTEPS = 2;

/** Physical parameters for one side's nipple-areola tissue at a given state. */
export interface NipplePhysicsParams {
  /** Effective projecting cantilever height in metres (tiny when inverted at rest). */
  height: number;
  /** Effective papilla radius in metres (matching rendered mesh cap & seeded asymmetry). */
  radius: number;
  /** Flexural natural frequency in rad/s (higher = firmer, stiffer against bending). */
  omegaFlex: number;
  /** Axial compression natural frequency in rad/s (higher = firmer against indentation). */
  omegaAxial: number;
  /** Natural frequency of the surrounding areolar patch in rad/s. */
  omegaCushion: number;
  /** Exposed areolar relief in metres, excluding the projecting papilla. */
  cushionHeight: number;
  /** Viscoelastic damping ratio (0.50 soft supple to 0.90 firm contracted). */
  zeta: number;
  /** Inertial coupling scale (taller projecting nipples flex more under breast acceleration). */
  inertiaGain: number;
  /** Subareolar cushion normal compliance scale (highest on puffy/soft relaxed areolae). */
  cushionGain: number;
  /** Combined resting and physiological firmness in [0.1, 1.0] for diagnostics. */
  effectiveFirmness: number;
}

/**
 * Derives physical nipple-areola cantilever stiffness, damping, dimensions and
 * cushion compliance from the character's phenotype, firmness property, and
 * live physiological state (`relaxed`, `cold`, `semi`, `aroused`), using the
 * exact per-side fitted mesh dimensions from `nippleSideDimensions`.
 */
export function nipplePhysicsParams(
  spec: FigureSpec,
  bust: number,
  state: FigureState,
  side: 1 | -1 = 1,
  areolaRadius = 0.021,
): NipplePhysicsParams {
  const nip = spec.intimate.nipples;
  const profile = PAPILLA[nip.shape];
  const dims = nippleSideDimensions(spec, bust, areolaRadius, state, side);
  const { erect, cold, arousal, isInvertedRest, puffRelax } = dims.metrics;
  const height = dims.height;
  const radius = Math.max(0.0022, dims.radius);

  // Smooth-muscle turgor: resting firmness + shape baseline, stiffening markedly in Cold & Aroused.
  const firmBase = clamp(nip.firmness, 0.1, 1.0) * profile.stiffness;
  const turgor = 1 + 1.4 * smooth(0.1, 0.55, erect) + 2.4 * arousal + 3.6 * cold;
  const eRel = (0.36 + 2.1 * firmBase) * turgor;
  // The fibrous papilla bends over its projection. The softer areola
  // carries load over a wider patch (PMCID PMC4115772). Scale the two
  // responses separately. Dimensions come from the fitted side. Rates
  // and effective support lengths are estimates for these short elements.
  const aspectFactor = clamp(radius / Math.max(0.0028, height), 0.4, 2.2) ** 0.35;
  const size = 0.008 / Math.max(0.004, Math.hypot(radius, height));
  const response = Math.sqrt((eRel * size) / (1 + 1.4 * puffRelax));
  const omegaFlex = clamp(32 * aspectFactor * response, 22, 128);
  const omegaAxial = clamp(42 * response, 26, 145);
  // Use the area-equivalent radius of the ellipse. At equal firmness
  // a broader patch takes longer to recoil, especially when raised.
  const span = dims.effAreolaR * dims.breadth * Math.sqrt(dims.aspect);
  // Parallel support from the underlying breast gives very broad patches
  // a finite return rate without clipping their size response at a cutoff.
  const radialRate = 26 * (0.02 / span) * Math.sqrt(eRel / (1 + puffRelax));
  const omegaCushion = Math.min(110, Math.hypot(CUSHION.minRate, radialRate));
  const zeta = clamp(0.56 + 0.18 * nip.firmness + 0.16 * erect - 0.08 * puffRelax, 0.5, 0.9);
  const inertiaGain = isInvertedRest ? 0 : clamp(height / 0.0085, 0.1, 1.65) * 0.55;
  const cushionGain = isInvertedRest
    ? 0
    : mix(0.05 * (1 - erect), 1, puffRelax) * (1 - 0.48 * nip.firmness) * (1 - spec.male * 0.65);
  const effectiveFirmness = clamp(
    nip.firmness * 0.5 + 0.32 * erect + 0.18 * cold - 0.14 * puffRelax,
    0.1,
    1.0,
  );

  return {
    height,
    radius,
    omegaFlex,
    omegaAxial,
    omegaCushion,
    cushionHeight: Math.max(0, dims.metrics.areolaDomeLift - dims.metrics.invertDip),
    zeta,
    inertiaGain,
    cushionGain,
    effectiveFirmness,
  };
}

/** Live world-space contact primitives mirroring `GpuDynamics` `frameBuf`. */
export interface NippleContactEnv {
  /** Two moving palms `[prevL, prevR, currL, currR]` (each 16 floats: center+hw, along+hl, normal+thick, across+0). */
  palms?: Float32Array;
  /** Limb capsule endpoints `[lArm, lElb, rArm, rElb, lLeg, lKnee, lFoot, rLeg, rKnee, rFoot]` (curr & prev, 3 floats each). */
  capsules?: Float32Array;
  prevCapsules?: Float32Array;
  armRadius?: number;
  thighRadius?: number;
  /** Standing-spine3 inverse transform (16 floats col-major) for medial cleavage lever & torso velocity. */
  spine3ToStand?: Float32Array;
  /** Previous batch standing-spine3 inverse transform (16 floats col-major) matching `OFF_PREV_CONTACT`. */
  prevSpine3ToStand?: Float32Array;
  /** Current stand-to-spine3 transform (16 floats col-major) matching `OFF_STAND_TO_SPINE3`. */
  standToSpine3?: Float32Array;
  /** Previous batch stand-to-spine3 transform (16 floats col-major) for torso contact-point velocity. */
  prevStandToSpine3?: Float32Array;
  /** Optional explicit world medial plane `vec4(nx, ny, nz, d)` matching GPU `targetSkinRO[skinCount]`. */
  medialPlane?: readonly [number, number, number, number];
  /** Optional medial cleavage slope (and previous batch slope) from breast contact plane when `medialPlane` is omitted. */
  cleavageSlope?: number;
  prevCleavageSlope?: number;
  sternumZ?: number;
  /** Optional live skin stretch/shear factors `(sx, sy, shear, sz)` matching GPU `nippleFramePass` (default `1, 1, 0, 1`). */
  axialStretch?: number;
  strainU?: number;
  strainV?: number;
  strainShear?: number;
  /** Optional extra rigid spherical press probe for direct contact & friction tests. */
  probe?: {
    center: readonly [number, number, number];
    velocity: readonly [number, number, number];
    radius: number;
  };
}

export interface NippleState {
  prevRoot: [number, number, number];
  prevVelRoot: [number, number, number];
  prevU: [number, number, number];
  prevV: [number, number, number];
  prevN: [number, number, number];
  prevSlope: number;
  prevStrainU: number;
  prevStrainV: number;
  prevStrainShear: number;
  prevAxialStretch: number;
  valid: boolean;
  /** Lateral tip bending in live tangent plane (metres along U and V). */
  bendU: number;
  bendV: number;
  /** Axial normal compression fraction in [0, NIPPLE_MAX_COMPRESS]. */
  compressN: number;
  /** Subareolar cushion normal displacement in metres (bounded to guarantee monotone deformation). */
  cushionN: number;
  velBendU: number;
  velBendV: number;
  velCompressN: number;
  velCushionN: number;
  /** Volume-preserving radial Poisson expansion factor `>= 1.0`. */
  bulgeR: number;
  /** Diagnostics from most recent step: peak contact depth (m) and tangential friction slip impulse (m). */
  contactDepth: number;
  frictionSlide: number;
}

export function createNippleState(): NippleState {
  return {
    prevRoot: [0, 0, 0],
    prevVelRoot: [0, 0, 0],
    prevU: [1, 0, 0],
    prevV: [0, 1, 0],
    prevN: [0, 0, 1],
    prevSlope: 0,
    prevStrainU: 1,
    prevStrainV: 1,
    prevStrainShear: 0,
    prevAxialStretch: 1,
    valid: false,
    bendU: 0,
    bendV: 0,
    compressN: 0,
    cushionN: 0,
    velBendU: 0,
    velBendV: 0,
    velCompressN: 0,
    velCushionN: 0,
    bulgeR: 1,
    contactDepth: 0,
    frictionSlide: 0,
  };
}

/**
 * Exact CPU mirror of `visible.ts` monotone cantilever deformation and its
 * exact upper-triangular Jacobian `J` (used by unit tests to verify strict
 * axial monotonicity under pressure and exact normal/tangent derivatives).
 */
export function evalNippleDeform(
  du: number,
  dv: number,
  dn: number,
  height: number,
  bendU: number,
  bendV: number,
  compressN: number,
  bulgeR: number,
  cushionN: number,
): {
  u: number;
  v: number;
  n: number;
  rScale: number;
  ju: number;
  jv: number;
  jn: number;
} {
  // Mirror GPU `dynamics.ts` disabled path (`height <= 0.0005` -> `invH = 0`) and `visible.ts` identity Jacobian.
  const enabled = height > 0.0005;
  const H = enabled ? height : 0;
  const invH = enabled ? 1 / H : 0;
  const h = clamp(dn * invH, 0, 1);
  const h2 = h * h;
  const active = enabled && dn > 0 && dn < H ? 1 : 0;
  const dhDdn = active * invH;

  // Radial Poisson bulge transitions C1 smoothly over h in [0, 0.35].
  const sr = clamp(h / 0.35, 0, 1);
  const rEnv = sr * sr * (3 - 2 * sr);
  const drEnvDh = sr > 0 && sr < 1 ? (6 * sr * (1 - sr)) / 0.35 : 0;
  const rScale = 1 + (bulgeR - 1) * rEnv;
  const drDdn = (bulgeR - 1) * drEnvDh * dhDdn;

  // Translate the entire collar with the cushion under it. Only the
  // papilla's own compression and bending shorten the projecting part.
  const sAx = Math.max(0.45, 1 - compressN);
  const cShift = enabled ? cushionN : 0;
  const bend2 = bendU * bendU + bendV * bendV;
  const foreshort = -0.22 * bend2 * invH * h2 * h;
  const dForeshortDdn = -0.66 * bend2 * invH * invH * h2 * active;
  const dnAct = clamp(dn, 0, H);

  const u = du * rScale + bendU * h2;
  const v = dv * rScale + bendV * h2;
  const n = dn + dnAct * (sAx - 1) + cShift + foreshort;

  const ju = du * drDdn + 2 * bendU * h * dhDdn;
  const jv = dv * drDdn + 2 * bendV * h * dhDdn;
  const jn = 1 + active * (sAx - 1) + dForeshortDdn;
  return { u, v, n, rScale, ju, jv, jn };
}

/** Closest point on segment AB to point P, returning `(cx, cy, cz, t)`. */
function closestOnSegment(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): [number, number, number, number] {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const len2 = abx * abx + aby * aby + abz * abz;
  const t =
    len2 > 1e-10 ? clamp(((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / len2, 0, 1) : 0;
  return [ax + t * abx, ay + t * aby, az + t * abz, t];
}

function mulMat4Pt(
  m: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/**
 * Pure CPU reference implementation of one nipple-areola viscoelastic tissue step
 * (mirrors `render/dynamics.ts` `nippleFramePass` 1:1).
 */
export function stepNippleTissue(
  state: NippleState,
  params: NipplePhysicsParams,
  root: readonly [number, number, number],
  uAxis: readonly [number, number, number],
  vAxis: readonly [number, number, number],
  nAxis: readonly [number, number, number],
  standGravityUVN: readonly [number, number, number],
  side: 1 | -1,
  dtFrame: number,
  rebase: boolean,
  env?: NippleContactEnv,
): void {
  const dt = clamp(dtFrame, 1 / 240, 1 / 30);
  const invDt = 1 / dt;
  const { omegaFlex, omegaAxial, zeta } = params;
  const kFlex = omegaFlex * omegaFlex;
  const cFlex = 2 * zeta * omegaFlex;
  const kAxial = omegaAxial * omegaAxial;
  const cAxial = 2 * Math.min(0.95, zeta + 0.08) * omegaAxial;
  const omegaCush = params.omegaCushion;
  const kCush = omegaCush * omegaCush;
  const cCush = 2 * 0.68 * omegaCush;
  // The raised layer has its own travel, plus a small allowance for the
  // bed beneath it. Shortening the tip cannot shrink that space.
  const maxSink =
    CUSHION.baseGive +
    params.cushionHeight * (CUSHION.travel + CUSHION.extraSink * params.cushionGain);
  const rise = (length: number) => CUSHION.travel * (params.cushionHeight + length);
  // Two springs in series share a prescribed indentation in proportion
  // to their compliances. Only the mobile portion takes up base travel.
  const cushFrac = (params.cushionGain * kAxial) / (kAxial + kCush);

  const isReset = rebase || !state.valid;
  const strainU = clamp(env?.strainU ?? 1, 0.8, 1.25);
  const strainV = clamp(env?.strainV ?? 1, 0.8, 1.25);
  const strainShear = clamp(env?.strainShear ?? 0, -0.22, 0.22);
  const axialStretch = env?.axialStretch ?? 1;
  const prevStrainU = isReset ? strainU : state.prevStrainU;
  const prevStrainV = isReset ? strainV : state.prevStrainV;
  const prevStrainShear = isReset ? strainShear : state.prevStrainShear;
  const prevAxialStretch = isReset ? axialStretch : state.prevAxialStretch;
  let currSlope = env?.cleavageSlope ?? 0;
  if (env?.medialPlane && env.spine3ToStand) {
    const mFrom = env.standToSpine3;
    const mTo = env.spine3ToStand;
    const cFx = mFrom ? mFrom[8]! : mTo[2]!;
    const cFy = mFrom ? mFrom[9]! : mTo[6]!;
    const cFz = mFrom ? mFrom[10]! : mTo[10]!;
    currSlope = -(env.medialPlane[0] * cFx + env.medialPlane[1] * cFy + env.medialPlane[2] * cFz);
  }
  const prevSlope = isReset ? currSlope : (env?.prevCleavageSlope ?? state.prevSlope);
  const prevRootX = isReset ? root[0] : state.prevRoot[0];
  const prevRootY = isReset ? root[1] : state.prevRoot[1];
  const prevRootZ = isReset ? root[2] : state.prevRoot[2];
  const prevUx = isReset ? uAxis[0] : state.prevU[0];
  const prevUy = isReset ? uAxis[1] : state.prevU[1];
  const prevUz = isReset ? uAxis[2] : state.prevU[2];
  const prevVx = isReset ? vAxis[0] : state.prevV[0];
  const prevVy = isReset ? vAxis[1] : state.prevV[1];
  const prevVz = isReset ? vAxis[2] : state.prevV[2];
  const prevNx = isReset ? nAxis[0] : state.prevN[0];
  const prevNy = isReset ? nAxis[1] : state.prevN[1];
  const prevNz = isReset ? nAxis[2] : state.prevN[2];
  let vrx = 0;
  let vry = 0;
  let vrz = 0;
  let arx = 0;
  let ary = 0;
  let arz = 0;

  if (isReset) {
    state.prevRoot = [root[0], root[1], root[2]];
    state.prevVelRoot = [0, 0, 0];
    state.prevU = [uAxis[0], uAxis[1], uAxis[2]];
    state.prevV = [vAxis[0], vAxis[1], vAxis[2]];
    state.prevN = [nAxis[0], nAxis[1], nAxis[2]];
    state.prevSlope = currSlope;
    state.prevStrainU = strainU;
    state.prevStrainV = strainV;
    state.prevStrainShear = strainShear;
    state.prevAxialStretch = axialStretch;
    state.valid = true;
    state.bendU = 0;
    state.bendV = 0;
    state.compressN = 0;
    state.cushionN = 0;
    state.velBendU = 0;
    state.velBendV = 0;
    state.velCompressN = 0;
    state.velCushionN = 0;
  } else {
    vrx = clamp((root[0] - prevRootX) * invDt, -4, 4);
    vry = clamp((root[1] - prevRootY) * invDt, -4, 4);
    vrz = clamp((root[2] - prevRootZ) * invDt, -4, 4);
    arx = clamp((vrx - state.prevVelRoot[0]) * invDt, -45, 45);
    ary = clamp((vry - state.prevVelRoot[1]) * invDt, -45, 45);
    arz = clamp((vrz - state.prevVelRoot[2]) * invDt, -45, 45);
    state.prevRoot = [root[0], root[1], root[2]];
    state.prevVelRoot = [vrx, vry, vrz];
    state.prevU = [uAxis[0], uAxis[1], uAxis[2]];
    state.prevV = [vAxis[0], vAxis[1], vAxis[2]];
    state.prevN = [nAxis[0], nAxis[1], nAxis[2]];
    state.prevSlope = currSlope;
    state.prevStrainU = strainU;
    state.prevStrainV = strainV;
    state.prevStrainShear = strainShear;
    state.prevAxialStretch = axialStretch;
  }

  // Gravity delta relative to standing equilibrium + live root inertial acceleration.
  const dgU = -GRAVITY * uAxis[1] - standGravityUVN[0];
  const dgV = -GRAVITY * vAxis[1] - standGravityUVN[1];
  const dgN = -GRAVITY * nAxis[1] - standGravityUVN[2];
  const fU = isReset
    ? 0
    : (dgU - (arx * uAxis[0] + ary * uAxis[1] + arz * uAxis[2])) * params.inertiaGain;
  const fV = isReset
    ? 0
    : (dgV - (arx * vAxis[0] + ary * vAxis[1] + arz * vAxis[2])) * params.inertiaGain;
  const fN = isReset
    ? 0
    : (dgN - (arx * nAxis[0] + ary * nAxis[1] + arz * nAxis[2])) *
      params.cushionGain *
      params.cushionHeight *
      CUSHION.inertiaPerMetre;

  const substeps = isReset ? 1 : NIPPLE_SUBSTEPS;
  const subDt = dt / NIPPLE_SUBSTEPS;
  const denomAxial = 1 + cAxial * subDt + kAxial * subDt * subDt;
  const denomCush = 1 + cCush * subDt + kCush * subDt * subDt;

  let maxContactDepth = 0;
  let totalFrictionSlide = 0;

  // Apply one contact push `(cNx, cNy, cNz)` of `depth` metres from an obstacle moving at `(ovx, ovy, ovz)`.
  const applyContact = (
    cNx: number,
    cNy: number,
    cNz: number,
    depth: number,
    ovx: number,
    ovy: number,
    ovz: number,
    sUx: number,
    sUy: number,
    sUz: number,
    sVx: number,
    sVy: number,
    sVz: number,
    sNx: number,
    sNy: number,
    sNz: number,
    vTipFx: number,
    vTipFy: number,
    vTipFz: number,
    subL: number,
  ) => {
    if (depth <= 0) return;
    if (depth > maxContactDepth) maxContactDepth = depth;

    const compliance = clamp(2600 / (kAxial + 2600), 0.12, 0.88);
    const flexCompliance = clamp(2200 / (kFlex + 2200), 0.14, 0.88);
    const clampedD = Math.min(depth, 0.012);
    const push = clampedD * compliance;

    const cnU = cNx * sUx + cNy * sUy + cNz * sUz;
    const cnV = cNx * sVx + cNy * sVy + cNz * sVz;
    const cnN = cNx * sNx + cNy * sNy + cNz * sNz;

    if (cnN < -0.05) {
      const effL = Math.max(0.0005, subL);
      const axialPen = -cnN * clampedD;
      // Share the load until one spring reaches its stop, then let
      // the other take any remaining indentation it can accommodate.
      const tipRoom = (NIPPLE_MAX_COMPRESS - state.compressN) * effL;
      const baseStep =
        params.cushionGain > 0.02
          ? Math.min(
              Math.max(0, maxSink + state.cushionN),
              Math.max(axialPen * cushFrac, axialPen - tipRoom),
            )
          : 0;
      state.cushionN -= baseStep;
      state.compressN = clamp(
        state.compressN + (axialPen - baseStep) / effL,
        0,
        NIPPLE_MAX_COMPRESS,
      );
      state.velCompressN = Math.max(0, state.velCompressN);
      state.velCushionN = Math.min(0, state.velCushionN);
    }

    const latPush = clampedD * flexCompliance;
    state.bendU += cnU * latPush;
    state.bendV += cnV * latPush;
    // Remove inward cantilever velocity into the contact surface (matching normal non-penetration).
    const cnLat2 = cnU * cnU + cnV * cnV;
    if (cnLat2 > 1e-6) {
      const vnBend = state.velBendU * cnU + state.velBendV * cnV;
      if (vnBend < 0) {
        const s = vnBend / cnLat2;
        state.velBendU -= s * cnU;
        state.velBendV -= s * cnV;
      }
    }

    // Coulomb tangential friction (`SKIN_FRICTION = 0.42`): skipped on zero-velocity reset.
    if (!isReset) {
      const tipVx = vTipFx + state.velBendU * sUx + state.velBendV * sVx;
      const tipVy = vTipFy + state.velBendU * sUy + state.velBendV * sVy;
      const tipVz = vTipFz + state.velBendU * sUz + state.velBendV * sVz;
      const relVx = ovx - tipVx;
      const relVy = ovy - tipVy;
      const relVz = ovz - tipVz;
      const relVn = relVx * cNx + relVy * cNy + relVz * cNz;
      const tanDx = (relVx - relVn * cNx) * subDt;
      const tanDy = (relVy - relVn * cNy) * subDt;
      const tanDz = (relVz - relVn * cNz) * subDt;
      const tanLen = long(tanDx, tanDy, tanDz);
      if (tanLen > 1e-7) {
        const maxDrag = SKIN_FRICTION * push * (0.65 + 0.55 * compliance);
        const dragScale = Math.min(1, maxDrag / tanLen);
        const dx = tanDx * dragScale;
        const dy = tanDy * dragScale;
        const dz = tanDz * dragScale;
        const dU = dx * sUx + dy * sUy + dz * sUz;
        const dV = dx * sVx + dy * sVy + dz * sVz;
        state.bendU += dU;
        state.bendV += dV;
        state.velBendU = mix(state.velBendU, dU / subDt, 0.35);
        state.velBendV = mix(state.velBendV, dV / subDt, 0.35);
        totalFrictionSlide += Math.hypot(dU, dV);
      }
    }
  };

  for (let sub = 0; sub < substeps; sub++) {
    const alpha = isReset ? 1 : (sub + 1) / NIPPLE_SUBSTEPS;
    const sxA = mix(prevStrainU, strainU, alpha);
    const syA = mix(prevStrainV, strainV, alpha);
    const shearA = mix(prevStrainShear, strainShear, alpha);
    const szA = mix(prevAxialStretch, axialStretch, alpha);
    const subL = Math.max(0.0005, params.height * szA);
    const subMaxBend = NIPPLE_MAX_BEND_RATIO * subL;

    if (!isReset) {
      // 1. Implicit Kelvin-Voigt integration with progressive hyperelastic stiffening
      // (time-integrated so steady equilibrium velocity is strictly 0 across all frame rates).
      const bendMag0 = Math.hypot(state.bendU, state.bendV);
      const strainR = subMaxBend > 1e-6 ? bendMag0 / subMaxBend : 0;
      const kEff = kFlex * (1 + 2.5 * strainR * strainR);
      const denomFlex = 1 + cFlex * subDt + kEff * subDt * subDt;

      state.velBendU = clamp(
        (state.velBendU + (fU - kEff * state.bendU) * subDt) / denomFlex,
        -1.2,
        1.2,
      );
      state.velBendV = clamp(
        (state.velBendV + (fV - kEff * state.bendV) * subDt) / denomFlex,
        -1.2,
        1.2,
      );
      state.bendU += state.velBendU * subDt;
      state.bendV += state.velBendV * subDt;

      state.velCompressN = clamp(
        (state.velCompressN - kAxial * state.compressN * subDt) / denomAxial,
        -24,
        24,
      );
      state.compressN = clamp(state.compressN + state.velCompressN * subDt, 0, NIPPLE_MAX_COMPRESS);

      state.velCushionN = clamp(
        (state.velCushionN + (fN - kCush * state.cushionN) * subDt) / denomCush,
        -0.8,
        0.8,
      );
      state.cushionN = clamp(state.cushionN + state.velCushionN * subDt, -maxSink, rise(subL));
    }

    // Measure the tip from the moving collar. The probe can follow
    // the base inward past the unloaded root without losing its radius.
    const subRootX = mix(prevRootX, root[0], alpha);
    const subRootY = mix(prevRootY, root[1], alpha);
    const subRootZ = mix(prevRootZ, root[2], alpha);
    const rawSNx = mix(prevNx, nAxis[0], alpha);
    const rawSNy = mix(prevNy, nAxis[1], alpha);
    const rawSNz = mix(prevNz, nAxis[2], alpha);
    const sNLen = long(rawSNx, rawSNy, rawSNz) || 1;
    const sNx = rawSNx / sNLen;
    const sNy = rawSNy / sNLen;
    const sNz = rawSNz / sNLen;
    const rawSUx = mix(prevUx, uAxis[0], alpha);
    const rawSUy = mix(prevUy, uAxis[1], alpha);
    const rawSUz = mix(prevUz, uAxis[2], alpha);
    const uDotN = rawSUx * sNx + rawSUy * sNy + rawSUz * sNz;
    const oUx = rawSUx - uDotN * sNx;
    const oUy = rawSUy - uDotN * sNy;
    const oUz = rawSUz - uDotN * sNz;
    const sULen = long(oUx, oUy, oUz) || 1;
    const sUx = oUx / sULen;
    const sUy = oUy / sULen;
    const sUz = oUz / sULen;
    const sVx = sNy * sUz - sNz * sUy;
    const sVy = sNz * sUx - sNx * sUz;
    const sVz = sNx * sUy - sNy * sUx;

    const sAx = Math.max(0.45, 1 - state.compressN);
    const bulgeLive = clamp(
      1 / Math.sqrt(Math.max(0.42, 1 - state.compressN)),
      1,
      NIPPLE_MAX_BULGE,
    );
    const cShift = clamp(state.cushionN, -maxSink, rise(subL));
    const bend2 = state.bendU * state.bendU + state.bendV * state.bendV;
    const foreshort = -0.22 * (bend2 / subL);
    const tipApexH = Math.max(0.0002, subL * sAx + foreshort);
    const rLat = params.radius * 0.65 * bulgeLive;
    const rAx = Math.min(rLat, tipApexH);
    const probeOffN = cShift + (tipApexH - rAx);
    const tipX = subRootX + sNx * probeOffN + sUx * state.bendU + sVx * state.bendV;
    const tipY = subRootY + sNy * probeOffN + sUy * state.bendU + sVy * state.bendV;
    const tipZ = subRootZ + sNz * probeOffN + sUz * state.bendU + sVz * state.bendV;

    // Include rigid attachment-frame rotation sweep of the offset probe so rigid torso rotation yields 0 slip.
    const vTipFx =
      vrx +
      ((uAxis[0] - prevUx) * state.bendU +
        (vAxis[0] - prevVx) * state.bendV +
        (nAxis[0] - prevNx) * probeOffN) *
        invDt;
    const vTipFy =
      vry +
      ((uAxis[1] - prevUy) * state.bendU +
        (vAxis[1] - prevVy) * state.bendV +
        (nAxis[1] - prevNy) * probeOffN) *
        invDt;
    const vTipFz =
      vrz +
      ((uAxis[2] - prevUz) * state.bendU +
        (vAxis[2] - prevVz) * state.bendV +
        (nAxis[2] - prevNz) * probeOffN) *
        invDt;

    // Directional ellipsoidal support matching interpolated attachment stretch/shear `(sxA, syA, shearA)`.
    const rLatMax = rLat * (Math.max(sxA, syA) + Math.abs(shearA));
    const maxSupp = Math.max(rAx, rLatMax);
    const supportR = (nx: number, ny: number, nz: number): number => {
      const cU = (nx * sUx + ny * sUy + nz * sUz) * sxA;
      const cV =
        nx * (sVx * syA + sUx * shearA) +
        ny * (sVy * syA + sUy * shearA) +
        nz * (sVz * syA + sUz * shearA);
      const cN = nx * sNx + ny * sNy + nz * sNz;
      return Math.sqrt(rAx * rAx * cN * cN + rLat * rLat * (cU * cU + cV * cV));
    };

    const pushContact = (
      cNx: number,
      cNy: number,
      cNz: number,
      depth: number,
      ovx: number,
      ovy: number,
      ovz: number,
    ) =>
      applyContact(
        cNx,
        cNy,
        cNz,
        depth,
        ovx,
        ovy,
        ovz,
        sUx,
        sUy,
        sUz,
        sVx,
        sVy,
        sVz,
        sNx,
        sNy,
        sNz,
        vTipFx,
        vTipFy,
        vTipFz,
        subL,
      );

    // A. Moving palms (exact rounded pad geometry + normalized interpolated normal matching GPU).
    if (env?.palms) {
      const a = env.palms;
      for (let hand = 0; hand < 2; hand++) {
        const o = hand * 16;
        const k = 32 + o;
        const cx = mix(a[o]!, a[k]!, alpha);
        const cy = mix(a[o + 1]!, a[k + 1]!, alpha);
        const cz = mix(a[o + 2]!, a[k + 2]!, alpha);
        const dx = tipX - cx;
        const dy = tipY - cy;
        const dz = tipZ - cz;
        if (dx * dx + dy * dy + dz * dz > 0.14 * 0.14) continue;
        const rawNx = mix(a[o + 8]!, a[k + 8]!, alpha);
        const rawNy = mix(a[o + 9]!, a[k + 9]!, alpha);
        const rawNz = mix(a[o + 10]!, a[k + 10]!, alpha);
        const pLen = long(rawNx, rawNy, rawNz) || 1;
        const pnx = rawNx / pLen;
        const pny = rawNy / pLen;
        const pnz = rawNz / pLen;
        const rSupp = supportR(pnx, pny, pnz);
        const gap = pnx * dx + pny * dy + pnz * dz;
        const hw = a[k + 3]!;
        const thick = a[k + 11]!;
        if (gap < -hw || gap > 1.4 * thick + rSupp) continue;
        const ux = mix(a[o + 4]!, a[k + 4]!, alpha);
        const uy = mix(a[o + 5]!, a[k + 5]!, alpha);
        const uz = mix(a[o + 6]!, a[k + 6]!, alpha);
        const along = ux * dx + uy * dy + uz * dz;
        const u = along / Math.max(1e-4, a[k + 7]!);
        const across =
          mix(a[o + 12]!, a[k + 12]!, alpha) * dx +
          mix(a[o + 13]!, a[k + 13]!, alpha) * dy +
          mix(a[o + 14]!, a[k + 14]!, alpha) * dz;
        const sup = palmSupport(u, (across / Math.max(1e-4, hw)) ** 2);
        if (sup <= 0) continue;
        const depth = thick * (1 - PALM.taper * u) * sup + rSupp - gap;
        if (depth > 0) {
          const ovx =
            (a[k]! -
              a[o]! +
              along * (a[k + 4]! - a[o + 4]!) +
              gap * (a[k + 8]! - a[o + 8]!) +
              across * (a[k + 12]! - a[o + 12]!)) *
            invDt;
          const ovy =
            (a[k + 1]! -
              a[o + 1]! +
              along * (a[k + 5]! - a[o + 5]!) +
              gap * (a[k + 9]! - a[o + 9]!) +
              across * (a[k + 13]! - a[o + 13]!)) *
            invDt;
          const ovz =
            (a[k + 2]! -
              a[o + 2]! +
              along * (a[k + 6]! - a[o + 6]!) +
              gap * (a[k + 10]! - a[o + 10]!) +
              across * (a[k + 14]! - a[o + 14]!)) *
            invDt;
          pushContact(pnx, pny, pnz, depth, ovx, ovy, ovz);
        }
      }
    }

    // B. Arm & thigh capsules (upper arms 0-1, 2-3; thighs 4-5, 7-8).
    if (env?.capsules) {
      const cur = env.capsules;
      const prev = env.prevCapsules ?? cur;
      const armBase = env.armRadius ?? 0.044;
      const thighBase = env.thighRadius ?? 0.082;
      const segs: readonly (readonly [number, number, number])[] = [
        [0, 1, armBase],
        [2, 3, armBase],
        [4, 5, thighBase],
        [7, 8, thighBase],
      ];
      for (const [ia, ib, baseRad] of segs) {
        const a3 = 3 * ia;
        const b3 = 3 * ib;
        const ax = mix(prev[a3]!, cur[a3]!, alpha);
        const ay = mix(prev[a3 + 1]!, cur[a3 + 1]!, alpha);
        const az = mix(prev[a3 + 2]!, cur[a3 + 2]!, alpha);
        const bx = mix(prev[b3]!, cur[b3]!, alpha);
        const by = mix(prev[b3 + 1]!, cur[b3 + 1]!, alpha);
        const bz = mix(prev[b3 + 2]!, cur[b3 + 2]!, alpha);
        const [cx, cy, cz, t] = closestOnSegment(tipX, tipY, tipZ, ax, ay, az, bx, by, bz);
        const dx = tipX - cx;
        const dy = tipY - cy;
        const dz = tipZ - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        const maxRad = baseRad + maxSupp;
        if (d2 < maxRad * maxRad && d2 > 1e-12) {
          const dist = Math.sqrt(d2);
          const cNx = dx / dist;
          const cNy = dy / dist;
          const cNz = dz / dist;
          const depth = baseRad + supportR(cNx, cNy, cNz) - dist;
          if (depth > 0) {
            const ovx = mix(cur[a3]! - prev[a3]!, cur[b3]! - prev[b3]!, t) * invDt;
            const ovy = mix(cur[a3 + 1]! - prev[a3 + 1]!, cur[b3 + 1]! - prev[b3 + 1]!, t) * invDt;
            const ovz = mix(cur[a3 + 2]! - prev[a3 + 2]!, cur[b3 + 2]! - prev[b3 + 2]!, t) * invDt;
            pushContact(cNx, cNy, cNz, depth, ovx, ovy, ovz);
          }
        }
      }
    }

    // C. Opposing breast medial cleavage plane evaluated in the interpolated torso frame at `alpha`:
    // endpoint torso-local coordinates (`prevSpine3ToStand * prevTip` -> `spine3ToStand * currTip`) and
    // interpolated cleavage slope eliminate fictitious contact & slip under arbitrary rigid rotation/slope changes.
    if (env?.medialPlane || env?.spine3ToStand) {
      const sternumZ = env.sternumZ ?? 0.08;
      if (env.spine3ToStand) {
        const mToCurr = env.spine3ToStand;
        const mToPrev = env.prevSpine3ToStand ?? mToCurr;
        const prevTipX =
          prevRootX + prevNx * probeOffN + prevUx * state.bendU + prevVx * state.bendV;
        const prevTipY =
          prevRootY + prevNy * probeOffN + prevUy * state.bendU + prevVy * state.bendV;
        const prevTipZ =
          prevRootZ + prevNz * probeOffN + prevUz * state.bendU + prevVz * state.bendV;
        const currTipX =
          root[0] + nAxis[0] * probeOffN + uAxis[0] * state.bendU + vAxis[0] * state.bendV;
        const currTipY =
          root[1] + nAxis[1] * probeOffN + uAxis[1] * state.bendU + vAxis[1] * state.bendV;
        const currTipZ =
          root[2] + nAxis[2] * probeOffN + uAxis[2] * state.bendU + vAxis[2] * state.bendV;
        const pPrev = mulMat4Pt(mToPrev, prevTipX, prevTipY, prevTipZ);
        const pCurr = mulMat4Pt(mToCurr, currTipX, currTipY, currTipZ);
        const locX = mix(pPrev[0], pCurr[0], alpha);
        const locY = mix(pPrev[1], pCurr[1], alpha);
        const locZ = mix(pPrev[2], pCurr[2], alpha);
        if (locZ > sternumZ) {
          const mFromCurr = env.standToSpine3;
          const mFromPrev = env.prevStandToSpine3 ?? mFromCurr;
          const cAx = mFromCurr ? mFromCurr[0]! : mToCurr[0]!;
          const cAy = mFromCurr ? mFromCurr[1]! : mToCurr[4]!;
          const cAz = mFromCurr ? mFromCurr[2]! : mToCurr[8]!;
          const cFx = mFromCurr ? mFromCurr[8]! : mToCurr[2]!;
          const cFy = mFromCurr ? mFromCurr[9]! : mToCurr[6]!;
          const cFz = mFromCurr ? mFromCurr[10]! : mToCurr[10]!;
          const slopeA = mix(prevSlope, currSlope, alpha);
          const planeLen = Math.hypot(1, slopeA);
          const signed = (locX - slopeA * (locZ - sternumZ)) / planeLen;
          const pAx = mFromPrev ? mFromPrev[0]! : mToPrev[0]!;
          const pAy = mFromPrev ? mFromPrev[1]! : mToPrev[4]!;
          const pAz = mFromPrev ? mFromPrev[2]! : mToPrev[8]!;
          const pFx = mFromPrev ? mFromPrev[8]! : mToPrev[2]!;
          const pFy = mFromPrev ? mFromPrev[9]! : mToPrev[6]!;
          const pFz = mFromPrev ? mFromPrev[10]! : mToPrev[10]!;
          const aNx = mix(pAx, cAx, alpha) - slopeA * mix(pFx, cFx, alpha);
          const aNy = mix(pAy, cAy, alpha) - slopeA * mix(pFy, cFy, alpha);
          const aNz = mix(pAz, cAz, alpha) - slopeA * mix(pFz, cFz, alpha);
          const aLen = long(aNx, aNy, aNz) || 1;
          const cNx = (aNx * side) / aLen;
          const cNy = (aNy * side) / aLen;
          const cNz = (aNz * side) / aLen;
          const depth = supportR(cNx, cNy, cNz) - side * signed;
          if (depth > 0) {
            let ovx = 0;
            let ovy = 0;
            let ovz = 0;
            if (mFromCurr && mFromPrev) {
              const curP = mulMat4Pt(mFromCurr, locX, locY, locZ);
              const prvP = mulMat4Pt(mFromPrev, locX, locY, locZ);
              ovx = (curP[0] - prvP[0]) * invDt;
              ovy = (curP[1] - prvP[1]) * invDt;
              ovz = (curP[2] - prvP[2]) * invDt;
            }
            pushContact(cNx, cNy, cNz, depth, ovx, ovy, ovz);
          }
        }
      } else if (env.medialPlane) {
        const [pnx, pny, pnz, pw] = env.medialPlane;
        const planeLen = long(pnx, pny, pnz);
        if (planeLen > 0.5) {
          const invL = side / planeLen;
          const cNx = pnx * invL;
          const cNy = pny * invL;
          const cNz = pnz * invL;
          const signed = (pnx * tipX + pny * tipY + pnz * tipZ + pw) / planeLen;
          const depth = supportR(cNx, cNy, cNz) - side * signed;
          if (depth > 0) pushContact(cNx, cNy, cNz, depth, 0, 0, 0);
        }
      }
    }

    // D. Floor plane (`y = 0`).
    const floorSupp = supportR(0, 1, 0);
    if (tipY < floorSupp) {
      pushContact(0, 1, 0, floorSupp - tipY, 0, 0, 0);
    }

    // E. Optional rigid spherical tactile probe (using the exact same directional ellipsoidal support).
    if (env?.probe) {
      const { center, velocity, radius: pr } = env.probe;
      const dx = tipX - center[0];
      const dy = tipY - center[1];
      const dz = tipZ - center[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      const maxRad = pr + maxSupp;
      if (d2 < maxRad * maxRad && d2 > 1e-12) {
        const dist = Math.sqrt(d2);
        const cNx = dx / dist;
        const cNy = dy / dist;
        const cNz = dz / dist;
        const depth = pr + supportR(cNx, cNy, cNz) - dist;
        if (depth > 0) {
          pushContact(cNx, cNy, cNz, depth, velocity[0], velocity[1], velocity[2]);
        }
      }
    }

    // Hard boundary safety clamp ONLY when deflection actually exceeds `subMaxBend` (never alters interior equilibrium!).
    const bendMag = Math.hypot(state.bendU, state.bendV);
    if (subMaxBend <= 1e-6) {
      state.bendU = 0;
      state.bendV = 0;
      state.velBendU = 0;
      state.velBendV = 0;
    } else if (bendMag > subMaxBend) {
      const rx = state.bendU / bendMag;
      const ry = state.bendV / bendMag;
      state.bendU = rx * subMaxBend;
      state.bendV = ry * subMaxBend;
      const outVel = state.velBendU * rx + state.velBendV * ry;
      if (outVel > 0) {
        state.velBendU -= outVel * rx;
        state.velBendV -= outVel * ry;
      }
    }
  }

  // Exact volume-preserving incompressible radial Poisson bulge: R' = R / sqrt(1 - compressN).
  state.bulgeR = clamp(1 / Math.sqrt(Math.max(0.42, 1 - state.compressN)), 1, NIPPLE_MAX_BULGE);
  state.contactDepth = maxContactDepth;
  state.frictionSlide = totalFrictionSlide;
}
