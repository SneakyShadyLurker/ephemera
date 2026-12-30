import type { FigureHair } from "@ephemera/core";
import type { Vec } from "./vec.ts";

/*
 * Where hair is gathered, and the lines braids follow over the skull. Measured
 * on the template, in metres. Whatever hangs from them falls by itself.
 */

export interface Tie {
  /** From the middle of the skull towards the tie. */
  towards: Vec;
  /** How much its tail rises before it falls. */
  rise: number;
}

export function tieOf({ style, tie }: FigureHair, side: number): Tie {
  if (tie === "twintails") return { towards: [0.074 * side, 0.03, -0.036], rise: 0.35 };
  if (style === "High ponytail" || style === "Messy bun")
    return { towards: [0, 0.058, -0.075], rise: 0.55 };
  if (style === "Top knot") return { towards: [0, 0.1, -0.03], rise: 0 };
  if (style === "Low ponytail" || style === "Chignon")
    return { towards: [0, -0.047, -0.072], rise: 0 };
  if (style === "Half-up") return { towards: [0, 0.04, -0.084], rise: 0.12 };
  return { towards: [0, 0.02, -0.088], rise: 0.25 };
}

/** One braid down the middle, from the forehead to the nape. */
export const PLAIT: readonly Vec[] = [
  [0, 1.694, 0.101],
  [0, 1.712, 0.068],
  [0, 1.716, 0.024],
  [0, 1.703, -0.022],
  [0, 1.669, -0.052],
  [0, 1.625, -0.062],
  [0, 1.575, -0.052],
  [0, 1.54, -0.04],
];
/** One of two braids, on the left. */
export const PLAITS: readonly Vec[] = [
  [0.036, 1.682, 0.103],
  [0.042, 1.7, 0.064],
  [0.046, 1.698, 0.022],
  [0.049, 1.684, -0.01],
  [0.052, 1.655, -0.034],
  [0.053, 1.62, -0.042],
  [0.05, 1.575, -0.034],
  [0.046, 1.54, -0.026],
];
/** Cornrows from the middle outwards, on the left. The next lane starts 19 mm further. */
export const ROWS: readonly (readonly Vec[])[] = [
  [
    [0.01, 1.676, 0.119],
    [0.01, 1.696, 0.096],
    [0.01, 1.709, 0.059],
    [0.01, 1.708, 0.014],
    [0.01, 1.692, -0.022],
    [0.01, 1.66, -0.046],
    [0.009, 1.625, -0.055],
    [0.009, 1.59, -0.05],
    [0.009, 1.545, -0.036],
  ],
  [
    [0.03, 1.674, 0.115],
    [0.03, 1.691, 0.093],
    [0.03, 1.703, 0.057],
    [0.03, 1.703, 0.015],
    [0.03, 1.688, -0.02],
    [0.03, 1.657, -0.043],
    [0.029, 1.622, -0.051],
    [0.028, 1.59, -0.046],
    [0.027, 1.545, -0.032],
  ],
  [
    [0.051, 1.666, 0.104],
    [0.051, 1.681, 0.085],
    [0.051, 1.692, 0.055],
    [0.051, 1.692, 0.017],
    [0.051, 1.678, -0.014],
    [0.05, 1.65, -0.033],
    [0.048, 1.619, -0.041],
    [0.047, 1.592, -0.037],
    [0.044, 1.548, -0.026],
  ],
  [
    [0.071, 1.646, 0.084],
    [0.071, 1.658, 0.072],
    [0.071, 1.668, 0.05],
    [0.071, 1.671, 0.021],
    [0.071, 1.66, -0.002],
    [0.071, 1.638, -0.014],
    [0.069, 1.617, -0.02],
    [0.064, 1.592, -0.02],
    [0.055, 1.556, -0.016],
  ],
];
export const LANE = 0.019;
