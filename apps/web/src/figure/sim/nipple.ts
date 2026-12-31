import { type FigureSpec, type FigureState, sideOf } from "@ephemera/core";
import { clamp, mix, smooth } from "../body/model.ts";
import { PAPILLA } from "../body/sections.ts";
import { nippleSideDimensions } from "../render/nipples.ts";
import { GRAVITY } from "./tissue.ts";

/*
 * Viscoelastic nipple-areola tissue dynamics: firmness-driven cantilever
 * bending, subareolar cushion compliance, axial compression with
 * volume-preserving Poisson radial bulge, and Coulomb sliding friction
 * against palms, arm/thigh capsules, opposing breast cleavage, and floor.
 *
 * These parameters drive the GPU compute pass in `render/dynamics.ts`.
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
  const nip = sideOf(spec.intimate.nipples, side);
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
  };
}
