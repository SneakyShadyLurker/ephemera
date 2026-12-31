import type { BreastShape, ButtShape, NippleShape, VulvaShape } from "@ephemera/core";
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

/** Control ordinates at tenths of a meridian, from apex to insertion. */
type Pole = readonly [1, number, number, number, number, number, number, number, number, 0, 0];

/**
 * Uniform cubic B-spline. Mirror the first span at the peak and normalize
 * there. Two flat spans leave zero height, slope and curvature at the ribs.
 * Every interior span shares both slope and curvature with its neighbours.
 */
export function poleHeight(p: Pole, r: number): number {
  const x = 10 * clamp(r, 0, 1);
  const i = Math.floor(x);
  const t = x - i;
  const u = 1 - t;
  const a = i === 0 ? p[1] : p[i - 1]!;
  const b = p[i]!;
  const c = p[i + 1] ?? 0;
  const d = p[i + 2] ?? 0;
  return (
    (a * u ** 3 +
      b * (4 - 6 * t * t + 3 * t ** 3) +
      c * (4 - 6 * u * u + 3 * u ** 3) +
      d * t ** 3) /
    (4 + 2 * p[1])
  );
}

interface ChestSection {
  upper: Pole;
  lower: Pole;
  medial: Pole;
  lateral: Pole;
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
    upper: [1, 0.99, 0.951, 0.889, 0.802, 0.685, 0.54, 0.355, 0.155, 0, 0],
    lower: [1, 0.991, 0.966, 0.918, 0.845, 0.749, 0.623, 0.451, 0.215, 0, 0],
    medial: [1, 0.987, 0.948, 0.879, 0.777, 0.634, 0.477, 0.284, 0.105, 0, 0],
    lateral: [1, 0.991, 0.963, 0.906, 0.831, 0.729, 0.582, 0.39, 0.172, 0, 0],
    width: 1.02,
    length: 1.01,
    taper: 0.025,
    offset: 0.015,
    pitch: 0.055,
  },
  perky: {
    upper: [1, 0.98, 0.923, 0.831, 0.705, 0.566, 0.411, 0.27, 0.12, 0, 0],
    lower: [1, 0.995, 0.976, 0.946, 0.893, 0.803, 0.668, 0.471, 0.205, 0, 0],
    medial: [1, 0.983, 0.936, 0.852, 0.73, 0.583, 0.436, 0.267, 0.102, 0, 0],
    lateral: [1, 0.99, 0.955, 0.893, 0.807, 0.688, 0.532, 0.35, 0.152, 0, 0],
    width: 1.03,
    length: 0.99,
    taper: 0.09,
    offset: 0.095,
    pitch: 0.165,
  },
  augmented: {
    // Dual-plane cohesive augmentation: plush, full mid-upper contour tapering
    // smoothly and tangentially into the infraclavicular chest wall (no shelf),
    // paired with a rounded, cohesive lower pole and gentle superior taper.
    upper: [1, 0.989, 0.954, 0.892, 0.798, 0.668, 0.504, 0.324, 0.142, 0, 0],
    lower: [1, 0.993, 0.971, 0.931, 0.864, 0.766, 0.634, 0.456, 0.228, 0, 0],
    medial: [1, 0.985, 0.946, 0.88, 0.785, 0.654, 0.495, 0.312, 0.132, 0, 0],
    lateral: [1, 0.991, 0.962, 0.912, 0.836, 0.722, 0.57, 0.386, 0.178, 0, 0],
    width: 1.03,
    length: 1.06,
    taper: 0.08,
    offset: -0.01,
    pitch: 0.075,
  },
  full: {
    upper: [1, 0.988, 0.95, 0.886, 0.793, 0.664, 0.495, 0.313, 0.123, 0, 0],
    lower: [1, 0.995, 0.984, 0.959, 0.912, 0.832, 0.718, 0.547, 0.284, 0, 0],
    medial: [1, 0.988, 0.951, 0.892, 0.804, 0.694, 0.539, 0.354, 0.151, 0, 0],
    lateral: [1, 0.994, 0.97, 0.935, 0.87, 0.772, 0.626, 0.436, 0.213, 0, 0],
    width: 1.075,
    length: 1.025,
    taper: 0.105,
    offset: -0.075,
    pitch: -0.045,
  },
  teardrop: {
    upper: [1, 0.969, 0.886, 0.751, 0.602, 0.453, 0.313, 0.203, 0.097, 0, 0],
    lower: [1, 0.993, 0.969, 0.93, 0.869, 0.771, 0.629, 0.435, 0.194, 0, 0],
    medial: [1, 0.982, 0.924, 0.837, 0.721, 0.587, 0.439, 0.27, 0.101, 0, 0],
    lateral: [1, 0.988, 0.956, 0.897, 0.809, 0.701, 0.565, 0.385, 0.17, 0, 0],
    width: 1.055,
    length: 1.06,
    taper: 0.19,
    offset: -0.09,
    pitch: 0.005,
  },
  bell: {
    upper: [1, 0.956, 0.831, 0.662, 0.487, 0.339, 0.219, 0.124, 0.057, 0, 0],
    lower: [1, 0.995, 0.977, 0.945, 0.897, 0.822, 0.71, 0.542, 0.263, 0, 0],
    medial: [1, 0.984, 0.94, 0.865, 0.764, 0.648, 0.501, 0.319, 0.126, 0, 0],
    lateral: [1, 0.992, 0.97, 0.927, 0.853, 0.757, 0.627, 0.44, 0.207, 0, 0],
    width: 1.055,
    length: 1.13,
    taper: 0.36,
    offset: -0.175,
    pitch: -0.115,
  },
  athletic: {
    upper: [1, 0.978, 0.92, 0.82, 0.692, 0.563, 0.433, 0.289, 0.136, 0, 0],
    lower: [1, 0.985, 0.942, 0.87, 0.769, 0.638, 0.489, 0.326, 0.146, 0, 0],
    medial: [1, 0.98, 0.925, 0.84, 0.729, 0.598, 0.441, 0.254, 0.09, 0, 0],
    lateral: [1, 0.989, 0.954, 0.895, 0.807, 0.694, 0.538, 0.331, 0.137, 0, 0],
    width: 1.15,
    length: 0.945,
    taper: 0.02,
    offset: 0.02,
    pitch: 0.065,
  },
  eastWest: {
    upper: [1, 0.974, 0.896, 0.772, 0.63, 0.495, 0.367, 0.225, 0.093, 0, 0],
    lower: [1, 0.989, 0.951, 0.886, 0.794, 0.677, 0.538, 0.369, 0.174, 0, 0],
    medial: [1, 0.969, 0.875, 0.738, 0.591, 0.454, 0.325, 0.189, 0.069, 0, 0],
    lateral: [1, 0.991, 0.962, 0.911, 0.827, 0.698, 0.527, 0.318, 0.126, 0, 0],
    width: 1.03,
    length: 1.01,
    taper: 0.1,
    offset: -0.035,
    pitch: 0.015,
  },
  sideSet: {
    upper: [1, 0.98, 0.925, 0.834, 0.718, 0.592, 0.456, 0.297, 0.129, 0, 0],
    lower: [1, 0.991, 0.959, 0.904, 0.827, 0.723, 0.591, 0.418, 0.206, 0, 0],
    medial: [1, 0.978, 0.915, 0.824, 0.705, 0.568, 0.424, 0.273, 0.111, 0, 0],
    lateral: [1, 0.993, 0.965, 0.919, 0.838, 0.718, 0.562, 0.378, 0.155, 0, 0],
    width: 1.02,
    length: 1.02,
    taper: 0.105,
    offset: -0.025,
    pitch: 0.035,
  },
  closeSet: {
    upper: [1, 0.986, 0.946, 0.875, 0.773, 0.646, 0.5, 0.326, 0.135, 0, 0],
    lower: [1, 0.992, 0.969, 0.921, 0.847, 0.751, 0.618, 0.43, 0.207, 0, 0],
    medial: [1, 0.993, 0.972, 0.923, 0.852, 0.761, 0.628, 0.44, 0.212, 0, 0],
    lateral: [1, 0.99, 0.953, 0.886, 0.793, 0.668, 0.519, 0.331, 0.137, 0, 0],
    width: 1.075,
    length: 1.03,
    taper: 0.045,
    offset: 0.015,
    pitch: 0.045,
  },
  slender: {
    upper: [1, 0.964, 0.863, 0.72, 0.572, 0.431, 0.304, 0.177, 0.075, 0, 0],
    lower: [1, 0.985, 0.942, 0.87, 0.77, 0.654, 0.51, 0.334, 0.14, 0, 0],
    medial: [1, 0.974, 0.901, 0.802, 0.679, 0.533, 0.379, 0.223, 0.084, 0, 0],
    lateral: [1, 0.984, 0.937, 0.865, 0.763, 0.636, 0.474, 0.286, 0.116, 0, 0],
    width: 0.925,
    length: 1.25,
    taper: 0.16,
    offset: -0.11,
    pitch: -0.05,
  },
  conical: {
    upper: [1, 0.952, 0.835, 0.704, 0.581, 0.467, 0.36, 0.236, 0.107, 0, 0],
    lower: [1, 0.969, 0.88, 0.772, 0.668, 0.57, 0.461, 0.325, 0.147, 0, 0],
    medial: [1, 0.951, 0.839, 0.713, 0.591, 0.475, 0.363, 0.235, 0.097, 0, 0],
    lateral: [1, 0.962, 0.863, 0.75, 0.641, 0.535, 0.417, 0.287, 0.126, 0, 0],
    width: 1.09,
    length: 1.025,
    taper: 0.035,
    offset: 0.015,
    pitch: 0.07,
  },
  relaxed: {
    upper: [1, 0.939, 0.786, 0.605, 0.431, 0.285, 0.18, 0.103, 0.048, 0, 0],
    lower: [1, 0.991, 0.969, 0.936, 0.882, 0.798, 0.663, 0.477, 0.213, 0, 0],
    medial: [1, 0.979, 0.918, 0.835, 0.735, 0.613, 0.473, 0.299, 0.119, 0, 0],
    lateral: [1, 0.99, 0.963, 0.913, 0.842, 0.744, 0.612, 0.423, 0.188, 0, 0],
    width: 1.01,
    length: 1.225,
    taper: 0.295,
    offset: -0.24,
    pitch: -0.285,
  },
  asymmetric: {
    upper: [1, 0.977, 0.907, 0.796, 0.668, 0.533, 0.39, 0.242, 0.106, 0, 0],
    lower: [1, 0.991, 0.964, 0.916, 0.835, 0.729, 0.588, 0.403, 0.18, 0, 0],
    medial: [1, 0.981, 0.925, 0.835, 0.726, 0.59, 0.435, 0.26, 0.092, 0, 0],
    lateral: [1, 0.991, 0.961, 0.91, 0.826, 0.708, 0.556, 0.358, 0.148, 0, 0],
    width: 1.035,
    length: 1.055,
    taper: 0.135,
    offset: -0.075,
    pitch: -0.01,
  },
};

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
    radial: [1.54, 1.235, 0.988, 0.875, 0.847, 0.776, 0.605, 0.342, 0.035],
    axial: [0, 0, 0.07, 0.258, 0.486, 0.665, 0.825, 0.953, 1],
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
    radial: [1.46, 1.185, 0.945, 0.848, 0.81, 0.729, 0.542, 0.298, 0.031],
    axial: [0, 0, 0.09, 0.28, 0.514, 0.7, 0.854, 0.961, 1],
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
    radial: [1.61, 1.31, 1.044, 0.87, 0.724, 0.586, 0.425, 0.232, 0.025],
    axial: [0, 0, 0.082, 0.247, 0.437, 0.642, 0.829, 0.951, 1],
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
    radial: [1.53, 1.219, 0.975, 0.834, 0.812, 0.817, 0.675, 0.395, 0.035],
    axial: [0, 0, 0.075, 0.242, 0.465, 0.658, 0.83, 0.956, 1],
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
    radial: [1.48, 1.18, 0.955, 0.895, 0.941, 0.897, 0.753, 0.438, 0.044],
    axial: [0, 0, 0.073, 0.251, 0.458, 0.667, 0.852, 0.962, 1],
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
    radial: [1.56, 1.22, 0.966, 0.773, 0.615, 0.455, 0.315, 0.169, 0.022],
    axial: [0, 0, 0.081, 0.271, 0.468, 0.665, 0.847, 0.963, 1],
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
    radial: [1.48, 1.178, 0.947, 0.796, 0.636, 0.47, 0.314, 0.17, 0.023],
    axial: [0, 0, 0.079, 0.256, 0.471, 0.68, 0.856, 0.962, 1],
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
    radial: [1.55, 1.214, 0.969, 0.82, 0.681, 0.54, 0.394, 0.218, 0.027],
    axial: [0, 0, 0.089, 0.283, 0.501, 0.697, 0.861, 0.963, 1],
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
    radial: [1.53, 1.226, 0.983, 0.88, 0.851, 0.77, 0.602, 0.341, 0.036],
    axial: [0, 0, 0.074, 0.27, 0.492, 0.68, 0.84, 0.954, 1],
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
    radial: [1.55, 1.238, 0.985, 0.866, 0.811, 0.724, 0.561, 0.316, 0.033],
    axial: [0, 0, 0.083, 0.269, 0.49, 0.681, 0.84, 0.951, 1],
  },
};
