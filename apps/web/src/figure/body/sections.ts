import type {
  BreastShape,
  ButtShape,
  FigureIntimate,
  NippleShape,
  VulvaShape,
} from "@ephemera/core";
import type { OutlineRow } from "./fit.ts";
import { clamp, smooth } from "./model.ts";

/**
 * Monotone cubic Hermite interpolation on equal intervals. Zero slope at the
 * ends joins the peak and the surrounding skin without a crease. Each knot
 * shares its derivative with both neighbours, including across a plateau.
 */
export function section(values: readonly number[], t: number): number {
  const end = values.length - 1;
  const u = clamp(t, 0, 1) * end;
  const i = Math.min(end - 1, Math.floor(u));
  const s = u - i;
  const a = values[i]!;
  const b = values[i + 1]!;
  const slope = (x: number, y: number) => (x * y <= 0 ? 0 : (2 * x * y) / (x + y));
  const m0 = i === 0 ? 0 : slope(a - values[i - 1]!, b - a);
  const m1 = i + 1 === end ? 0 : slope(b - a, values[i + 2]! - b);
  return a + s * (m0 + s * (3 * (b - a) - 2 * m0 - m1 + s * (m0 + m1 - 2 * (b - a))));
}

interface LabialSection {
  /** Relative reach on either side of the individual's peak, anterior to posterior. */
  margin: readonly [0, number, number, number, 1, number, number, number, 0];
  /** Reach in mm and lateral sweep over the five stations of the free edge. */
  reach: number;
  sweep: readonly [0, number, number, number, 0];
  /** Transverse gap between the outer folds, sampled along the entire cleft. */
  parting: readonly [0, number, number, number, 0];
}

/** Outer half-width in mm before fitting and taper. The middle section
 * also sets the minimum clearance for roots planted on the surrounding skin. */
export function majoraHalfWidth(fullness: number, spread: number, s = 0.45): number {
  const bulge = smooth(1.05, 1.42, fullness) * Math.exp(-(((s - 0.45) / 0.26) ** 2));
  return 14.2 + 1.35 * spread + 3.2 * (fullness - 0.94) + 2.45 * bulge;
}

/** Rest-space support of the outer cushions, mirrored by the body compute pass. */
export function majoraZone(y: number, z: number, length: number): number {
  const lo = 0.041 - (length - 1) * 0.008;
  const hi = 0.118 + (length - 1) * 0.012;
  return (
    smooth(lo, lo + 0.032, z) *
    smooth(hi, hi - 0.018, z) *
    smooth(0.764, 0.786, y) *
    smooth(0.816, 0.788, y)
  );
}

/** Sculpting profiles informed by adult outlines (doi:10.3389/fsurg.2022.961247,
 * figures 1 to 3). The published folds lie flat. Resting projection and
 * the way the outer folds cover them are artistic estimates. */
export const LABIA: Readonly<Record<VulvaShape, LabialSection>> = {
  closed: {
    margin: [0, 0.21, 0.61, 0.89, 1, 0.92, 0.64, 0.26, 0],
    reach: 8.8,
    sweep: [0, 0.04, 0.1, 0.08, 0],
    parting: [0, 0.04, 0.06, 0.03, 0],
  },
  tulip: {
    margin: [0, 0.31, 0.73, 0.97, 1, 0.83, 0.51, 0.14, 0],
    reach: 11.6,
    sweep: [0, 0.53, 0.72, 0.28, 0],
    parting: [0, 0.3, 0.65, 0.24, 0],
  },
  horseshoe: {
    margin: [0, 0.17, 0.63, 0.94, 1, 0.77, 0.49, 0.25, 0],
    reach: 11.4,
    sweep: [0, 1, 0.5, 0.24, 0],
    parting: [0, 0.99, 0.7, 0.24, 0],
  },
  curtain: {
    margin: [0, 0.38, 0.65, 0.86, 1, 0.98, 0.82, 0.37, 0],
    reach: 14.1,
    sweep: [0, 0.21, 0.38, 0.58, 0],
    parting: [0, 0.22, 0.56, 0.6, 0],
  },
  butterfly: {
    margin: [0, 0.42, 0.81, 0.95, 1, 0.93, 0.74, 0.34, 0],
    reach: 12.26,
    sweep: [0, 0.78, 1, 0.74, 0],
    parting: [0, 0.64, 0.81, 0.49, 0],
  },
  asymmetric: {
    margin: [0, 0.19, 0.56, 0.93, 1, 0.91, 0.78, 0.35, 0],
    reach: 12.4,
    sweep: [0, 0.32, 0.76, 0.46, 0],
    parting: [0, 0.5, 0.67, 0.47, 0],
  },
  puffy: {
    margin: [0, 0.34, 0.79, 0.96, 1, 0.97, 0.77, 0.4, 0],
    reach: 9.4,
    sweep: [0, 0.12, 0.2, 0.1, 0],
    parting: [0, 0.07, 0.15, 0.06, 0],
  },
  open: {
    margin: [0, 0.54, 0.82, 0.95, 1, 0.93, 0.78, 0.44, 0],
    reach: 11.2,
    sweep: [0, 0.73, 0.94, 0.62, 0],
    parting: [0, 0.76, 1, 0.86, 0],
  },
};

type Pole = readonly [1, number, number, number, 0];

interface ChestSection {
  /** Fraction of projection at 0, 25, 50, 75 and 100% of each pole's span. */
  upper: Pole;
  lower: Pole;
  across: Pole;
  /** Breadth, length and narrowing toward the axilla. */
  width: number;
  length: number;
  taper: number;
  /** Superior shift of the peak, as a fraction of the root radius. */
  offset: number;
  /** Neutral pitch of the areolar surface in radians, positive up. */
  pitch: number;
}

/**
 * Adult reference pairs. The front view sets footprint, convergence and the
 * landmark relative to the fold. The nearer side contour sets the two pole
 * curves, excluding the papilla. These are smoothed, unloaded approximations:
 * the plates have different crops, rotations and sizes, not a common scale.
 */
export const CHEST: Readonly<Record<BreastShape, ChestSection>> = {
  round: {
    upper: [1, 0.92, 0.68, 0.3, 0],
    lower: [1, 0.94, 0.74, 0.41, 0],
    across: [1, 0.92, 0.66, 0.29, 0],
    width: 1.02,
    length: 1.01,
    taper: 0.025,
    offset: 0.015,
    pitch: 0.055,
  },
  perky: {
    upper: [1, 0.89, 0.57, 0.21, 0],
    lower: [1, 0.96, 0.79, 0.44, 0],
    across: [1, 0.91, 0.63, 0.28, 0],
    width: 1.03,
    length: 0.99,
    taper: 0.09,
    offset: 0.095,
    pitch: 0.165,
  },
  augmented: {
    upper: [1, 0.96, 0.8, 0.45, 0],
    lower: [1, 0.96, 0.8, 0.46, 0],
    across: [1, 0.945, 0.75, 0.39, 0],
    width: 0.985,
    length: 1.005,
    taper: 0,
    offset: 0.015,
    pitch: 0.035,
  },
  full: {
    upper: [1, 0.92, 0.67, 0.27, 0],
    lower: [1, 0.97, 0.82, 0.5, 0],
    across: [1, 0.94, 0.72, 0.36, 0],
    width: 1.075,
    length: 1.025,
    taper: 0.105,
    offset: -0.075,
    pitch: -0.045,
  },
  teardrop: {
    upper: [1, 0.84, 0.48, 0.16, 0],
    lower: [1, 0.95, 0.76, 0.415, 0],
    across: [1, 0.91, 0.64, 0.29, 0],
    width: 1.055,
    length: 1.06,
    taper: 0.19,
    offset: -0.09,
    pitch: 0.005,
  },
  bell: {
    upper: [1, 0.78, 0.36, 0.105, 0],
    lower: [1, 0.96, 0.81, 0.48, 0],
    across: [1, 0.935, 0.7, 0.33, 0],
    width: 1.055,
    length: 1.13,
    taper: 0.36,
    offset: -0.175,
    pitch: -0.115,
  },
  athletic: {
    upper: [1, 0.875, 0.57, 0.22, 0],
    lower: [1, 0.91, 0.64, 0.29, 0],
    across: [1, 0.91, 0.64, 0.245, 0],
    width: 1.15,
    length: 0.945,
    taper: 0.02,
    offset: 0.02,
    pitch: 0.065,
  },
  eastWest: {
    upper: [1, 0.85, 0.5, 0.17, 0],
    lower: [1, 0.92, 0.67, 0.335, 0],
    across: [1, 0.86, 0.54, 0.215, 0],
    width: 1.03,
    length: 1.01,
    taper: 0.1,
    offset: -0.035,
    pitch: 0.015,
  },
  sideSet: {
    upper: [1, 0.89, 0.595, 0.23, 0],
    lower: [1, 0.935, 0.715, 0.38, 0],
    across: [1, 0.905, 0.63, 0.29, 0],
    width: 1.02,
    length: 1.02,
    taper: 0.105,
    offset: -0.025,
    pitch: 0.035,
  },
  closeSet: {
    upper: [1, 0.915, 0.655, 0.28, 0],
    lower: [1, 0.95, 0.745, 0.39, 0],
    across: [1, 0.935, 0.71, 0.35, 0],
    width: 1.075,
    length: 1.03,
    taper: 0.045,
    offset: 0.015,
    pitch: 0.045,
  },
  slender: {
    upper: [1, 0.82, 0.45, 0.135, 0],
    lower: [1, 0.91, 0.65, 0.29, 0],
    across: [1, 0.88, 0.575, 0.22, 0],
    width: 0.925,
    length: 1.25,
    taper: 0.16,
    offset: -0.11,
    pitch: -0.05,
  },
  conical: {
    upper: [1, 0.805, 0.48, 0.185, 0],
    lower: [1, 0.855, 0.595, 0.28, 0],
    across: [1, 0.824, 0.51, 0.21, 0],
    width: 1.09,
    length: 1.025,
    taper: 0.035,
    offset: 0.015,
    pitch: 0.07,
  },
  relaxed: {
    upper: [1, 0.725, 0.315, 0.085, 0],
    lower: [1, 0.945, 0.78, 0.445, 0],
    across: [1, 0.915, 0.675, 0.31, 0],
    width: 1.01,
    length: 1.225,
    taper: 0.295,
    offset: -0.24,
    pitch: -0.285,
  },
  asymmetric: {
    upper: [1, 0.875, 0.545, 0.19, 0],
    lower: [1, 0.94, 0.725, 0.375, 0],
    across: [1, 0.91, 0.635, 0.28, 0],
    width: 1.035,
    length: 1.055,
    taper: 0.135,
    offset: -0.075,
    pitch: -0.01,
  },
};

/** Fade the intergluteal recess into the pelvic floor before the surface
 * turns under the pelvis. Both the bulk displacement and fine relief use
 * the same support in template coordinates (metres). */
export const CLEFT = { low: 0.765, high: 0.818, shallow: 0.033, deep: 0.085 } as const;

/** Same material line on the cage and the refined surface. */
export function foldLevel(butt: FigureIntimate["butt"], male: number): number {
  const offset =
    butt.shape === "saggy" ? -0.012 : butt.shape === "heart" || butt.shape === "pear" ? -0.005 : 0;
  return 0.75 + butt.lift * 0.024 + (1 - male) * offset;
}

type HipTrace = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/**
 * Ten equal intervals from the waist to the lower fold. Rear half-width
 * divided by its maximum, and side relief above the line joining the two
 * endpoints divided by peak relief. Interpolate through occluded arms.
 * Keep negative lumbar offsets. Only the proportions travel into the fit.
 */
export const HIP: Readonly<Record<ButtShape, { rear: HipTrace; side: HipTrace }>> = {
  round: {
    rear: [0.63, 0.68, 0.78, 0.83, 0.9, 0.93, 0.95, 0.97, 0.99, 1, 0.98],
    side: [0, 0.03, 0.19, 0.48, 0.72, 0.93, 1, 0.95, 0.79, 0.47, 0],
  },
  bubble: {
    rear: [0.62, 0.67, 0.76, 0.84, 0.88, 0.91, 0.95, 0.975, 1, 1, 0.98],
    side: [0, -0.01, 0.12, 0.41, 0.75, 0.94, 1, 0.95, 0.78, 0.49, 0],
  },
  heart: {
    rear: [0.61, 0.65, 0.74, 0.8, 0.87, 0.91, 0.94, 0.97, 0.99, 1, 0.98],
    side: [0, -0.02, 0.16, 0.42, 0.74, 0.94, 1, 0.97, 0.82, 0.52, 0],
  },
  pear: {
    rear: [0.57, 0.6, 0.71, 0.79, 0.86, 0.89, 0.93, 0.97, 1, 1, 0.97],
    side: [0, 0.06, 0.24, 0.49, 0.76, 0.91, 1, 0.97, 0.84, 0.53, 0],
  },
  square: {
    rear: [0.62, 0.67, 0.76, 0.82, 0.88, 0.92, 0.95, 0.98, 1, 1, 0.98],
    side: [0, -0.06, 0.02, 0.29, 0.6, 0.85, 0.99, 1, 0.87, 0.58, 0],
  },
  vShape: {
    rear: [0.67, 0.74, 0.81, 0.86, 0.9, 0.92, 0.95, 0.97, 1, 1, 0.98],
    side: [0, -0.11, -0.03, 0.26, 0.6, 0.87, 1, 1, 0.86, 0.55, 0],
  },
  athletic: {
    rear: [0.65, 0.72, 0.78, 0.85, 0.89, 0.92, 0.95, 0.97, 0.99, 1, 0.99],
    side: [0, -0.07, 0.04, 0.34, 0.69, 0.91, 1, 0.97, 0.8, 0.47, 0],
  },
  saggy: {
    rear: [0.63, 0.71, 0.8, 0.83, 0.89, 0.91, 0.94, 0.96, 1, 1, 0.97],
    side: [0, -0.12, -0.02, 0.27, 0.58, 0.85, 0.97, 1, 0.88, 0.6, 0],
  },
  flat: {
    rear: [0.65, 0.71, 0.77, 0.84, 0.89, 0.91, 0.95, 0.97, 1, 1, 0.98],
    side: [0, 0.02, 0.13, 0.43, 0.74, 0.94, 1, 0.96, 0.78, 0.5, 0],
  },
};

/** Rear and side widths from the training rows of scripts/figure/outlines.ts.
 * Each view has its own pixel scale. The centre entry is the hip datum,
 * the first is the waist, and the last is one waist-to-hip span below it.
 * An arm obscures the missing row. Intervening rows stay out of the fit. */
type Widths = readonly [number, number | null, number, number, number];
const WIDTHS: Record<ButtShape, readonly [Widths, Widths]> = {
  round: [
    [645, 826, 952, 1005, 969],
    [429, 553, 596, 518, 455],
  ],
  bubble: [
    [521, null, 818, 874, 806],
    [457, 605, 699, 616, 522],
  ],
  heart: [
    [699, 900, 1048, 1134, 1074],
    [435, 590, 610, 534, 466],
  ],
  pear: [
    [572, 773, 906, 994, 887],
    [478, 620, 695, 579, 474],
  ],
  square: [
    [588, 749, 876, 946, 885],
    [462, 574, 594, 532, 472],
  ],
  vShape: [
    [595, 747, 827, 889, 825],
    [407, 527, 558, 490, 427],
  ],
  athletic: [
    [647, 802, 881, 926, 925],
    [421, 535, 612, 541, 485],
  ],
  saggy: [
    [609, 816, 925, 1007, 930],
    [502, 645, 673, 579, 514],
  ],
  flat: [
    [658, 803, 863, 913, 901],
    [436, 552, 586, 541, 483],
  ],
};

/** A weak prior for compatible builds. The two independent views can
 * disagree. Fade both away as the card's waist/hip ratio leaves the
 * range suggested by the two projections. A tape always has priority. */
export function referenceRows(
  shape: ButtShape,
  male: number,
  waistHip: number,
  measured: boolean,
): OutlineRow[] {
  const views = WIDTHS[shape];
  const ratio = 0.5 * (views[0][0] / views[0][2] + views[1][0] / views[1][2]);
  const confidence = (1 - male) * smooth(0.19, 0.055, Math.abs(waistHip - ratio));
  if (confidence < 0.01) return [];
  const rows: OutlineRow[] = [];
  for (const [view, widths] of views.entries()) {
    const hipWidth = widths[2];
    for (const [i, width] of widths.entries()) {
      if (width === null || i === 2) continue;
      rows.push({
        level: i / 2,
        ratio: width / hipWidth,
        hipWidth,
        cos: view - 1,
        sin: view,
        invD: 0,
        // A ratio from two estimates needs more latitude. A preset
        // should not straighten an hourglass or impose its own waist.
        sigma: (measured ? 0.022 : 0.06) / confidence,
      });
    }
  }
  return rows;
}

interface PapillaSection {
  /** Areola scale relative to classic, and height / width in its tangent plane. */
  scale: number;
  aspect: number;
  /** Dome height, papilla radius, relaxed and contracted projections, in mm. */
  dome: number;
  radius: number;
  rest: number;
  contracted: number;
  /** Basal collar sculpting (-1 deep pinched sulcus on broad/prominent, +1 flared cone skirt on conical/puffy). */
  collar: number;
  /** Crown cobblestone lobulation & ductal fissure amplitude multiplier. */
  lobule: number;
  /** Resting mechanical bending/axial stiffness baseline multiplier (physics). */
  stiffness: number;
  /** Fractions along the meridian, from the buried root to the crown. */
  radial: readonly [number, number, number, number, number, number, number, number, number];
  axial: readonly [0, 0, number, number, number, number, number, number, 1];
}

/**
 * Distinct meridian & areolar dome sections for the 10 human female nipple/areola
 * phenotypes. Keeps areolar relief separate from papilla projection while encoding
 * basal collar sculpting, crown lobulation, and mechanical firmness baselines.
 */
export const PAPILLA: Readonly<Record<NippleShape, PapillaSection>> = {
  classic: {
    scale: 1,
    aspect: 1.055,
    dome: 1.15,
    radius: 6.15,
    rest: 5.2,
    contracted: 8.9,
    collar: 0,
    lobule: 0.9,
    stiffness: 1.0,
    radial: [1.32, 1.055, 0.948, 0.91, 0.877, 0.791, 0.633, 0.359, 0.045],
    axial: [0, 0, 0.145, 0.383, 0.615, 0.806, 0.918, 0.98, 1],
  },
  petite: {
    scale: 0.74,
    aspect: 1.03,
    dome: 0.72,
    radius: 4.35,
    rest: 3.1,
    contracted: 6.15,
    collar: -0.15,
    lobule: 0.62,
    stiffness: 1.24,
    radial: [1.28, 1.02, 0.91, 0.875, 0.84, 0.75, 0.585, 0.325, 0.042],
    axial: [0, 0, 0.16, 0.41, 0.65, 0.83, 0.935, 0.985, 1],
  },
  puffy: {
    scale: 1.18,
    aspect: 1.105,
    dome: 4.75,
    radius: 6.0,
    rest: 2.5,
    contracted: 7.75,
    collar: 0.45,
    lobule: 0.75,
    stiffness: 0.68,
    radial: [1.44, 1.16, 0.98, 0.85, 0.73, 0.6, 0.45, 0.255, 0.04],
    axial: [0, 0, 0.145, 0.355, 0.565, 0.76, 0.902, 0.976, 1],
  },
  prominent: {
    scale: 1.06,
    aspect: 1.075,
    dome: 1.35,
    radius: 6.8,
    rest: 9.65,
    contracted: 13.1,
    collar: -0.55,
    lobule: 1.15,
    stiffness: 0.96,
    radial: [1.26, 1.02, 0.915, 0.875, 0.905, 0.918, 0.79, 0.468, 0.052],
    axial: [0, 0, 0.14, 0.37, 0.625, 0.817, 0.927, 0.986, 1],
  },
  broad: {
    scale: 1.14,
    aspect: 1.06,
    dome: 1.65,
    radius: 8.35,
    rest: 6.1,
    contracted: 9.4,
    collar: -0.78,
    lobule: 1.32,
    stiffness: 0.92,
    radial: [1.22, 0.99, 0.91, 0.935, 0.965, 0.935, 0.795, 0.485, 0.055],
    axial: [0, 0, 0.135, 0.365, 0.61, 0.815, 0.935, 0.988, 1],
  },
  conical: {
    scale: 1.0,
    aspect: 1.045,
    dome: 2.3,
    radius: 7.5,
    rest: 6.45,
    contracted: 10.35,
    collar: 0.85,
    lobule: 0.82,
    stiffness: 1.12,
    radial: [1.38, 1.12, 0.94, 0.77, 0.62, 0.475, 0.335, 0.185, 0.032],
    axial: [0, 0, 0.13, 0.32, 0.525, 0.72, 0.875, 0.968, 1],
  },
  flat: {
    scale: 0.94,
    aspect: 1.035,
    dome: 0.35,
    radius: 4.75,
    rest: 0.72,
    contracted: 5.05,
    collar: 0.12,
    lobule: 0.52,
    stiffness: 0.88,
    radial: [1.27, 1.035, 0.896, 0.775, 0.644, 0.49, 0.332, 0.186, 0.034],
    axial: [0, 0, 0.095, 0.284, 0.506, 0.718, 0.88, 0.968, 1],
  },
  inverted: {
    scale: 1,
    aspect: 1.055,
    dome: 1.28,
    radius: 5.55,
    rest: 0.25,
    contracted: 6.85,
    collar: -0.35,
    lobule: 0.78,
    stiffness: 0.84,
    radial: [1.35, 1.06, 0.928, 0.804, 0.682, 0.554, 0.418, 0.24, 0.044],
    axial: [0, 0, 0.147, 0.379, 0.616, 0.786, 0.907, 0.977, 1],
  },
  bumpy: {
    scale: 1.12,
    aspect: 1.07,
    dome: 1.45,
    radius: 6.3,
    rest: 5.35,
    contracted: 9.1,
    collar: -0.1,
    lobule: 1.38,
    stiffness: 1.02,
    radial: [1.33, 1.06, 0.945, 0.905, 0.87, 0.785, 0.625, 0.355, 0.046],
    axial: [0, 0, 0.145, 0.382, 0.615, 0.806, 0.918, 0.98, 1],
  },
  saucer: {
    scale: 1.48,
    aspect: 1.06,
    dome: 0.92,
    radius: 5.45,
    rest: 4.3,
    contracted: 7.95,
    collar: 0.1,
    lobule: 0.86,
    stiffness: 0.88,
    radial: [1.34, 1.065, 0.945, 0.895, 0.85, 0.76, 0.6, 0.34, 0.044],
    axial: [0, 0, 0.142, 0.375, 0.605, 0.798, 0.915, 0.978, 1],
  },
};
