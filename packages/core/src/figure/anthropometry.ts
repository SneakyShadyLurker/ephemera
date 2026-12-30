import { FIGURE_RANGE, type FigureSpec } from "./spec.ts";
import type { Build } from "./words.ts";

const clamp = (x: number, [lo, hi]: readonly [number, number]) => Math.max(lo, Math.min(hi, x));

/** Clamps weight to an integer kilogram whose BMI stays strictly within `FIGURE_RANGE.bmi`. */
export function boundWeightForHeight(
  rawWeight: number,
  heightCm: number,
): { weight: number; bmi: number; clamped: boolean } {
  const squared = (heightCm / 100) ** 2;
  const minW = Math.ceil(FIGURE_RANGE.bmi[0] * squared);
  const maxW = Math.floor(FIGURE_RANGE.bmi[1] * squared);
  const weight = clamp(Math.round(rawWeight), [minW, maxW]);
  return {
    weight,
    bmi: weight / squared,
    clamped: Math.abs(weight - rawWeight) >= 1,
  };
}

/**
 * Average natural torso girths in centimetres calibrated against the
 * ANSUR II anthropometric survey (height allometry at fixed BMI
 * prevents short people from getting over-wide hips and tall people narrow waists).
 */
export const typicalGirths = (
  bmi: number,
  male: number,
  heightCm?: number,
): { waist: number; hips: number; chest: number } => {
  const refH = 163 + 12 * male;
  const dH = (heightCm ?? refH) - refH;
  const femaleChest = 47.2 + 1.87 * bmi;
  const maleChest = 53.6 + 1.88 * bmi;
  return {
    chest: femaleChest + (maleChest - femaleChest) * male + (0.28 + (0.315 - 0.28) * male) * dH,
    waist: (2.36 + 0.01 * male) * bmi + (22.4 + 4.4 * male) + (0.285 + 0.055 * male) * dH,
    hips: (1.83 - 0.13 * male) * bmi + (55.5 - 0.7 * male) + (0.39 - 0.01 * male) * dH,
  };
};

/** Uncompressed standing dimensions in cm for the body fit. Linear
 * regressions of bideltoid breadth and crotch height from ANSUR II,
 * relaxed limb tapes from NHANES 2003-04. See docs/FIGURE.md. */
export function typicalFrame(height: number, bmi: number, male: number, hips: number) {
  const mix = (f: number, m: number) => f + (m - f) * male;
  const breadth = mix(
    -0.339 + 0.3265 * hips + 0.0146 * height,
    0.78 + 0.2854 * hips + 0.0268 * height,
  );
  const depth = mix(
    -0.137 + 0.2922 * hips - 0.0394 * height,
    -1.367 + 0.3237 * hips - 0.0401 * height,
  );
  return {
    shoulders: mix(5.367 + 0.1411 * height + 0.6542 * bmi, 6.543 + 0.1476 * height + 0.6713 * bmi),
    inseam: mix(-16.1 + 0.5929 * height - 0.0874 * bmi, -14.3 + 0.5822 * height - 0.1213 * bmi),
    arm: mix(-4.071 + 0.0839 * height + 0.8059 * bmi, -4.159 + 0.1004 * height + 0.7395 * bmi),
    thigh: mix(-11.141 + 0.218 * height + 1.0479 * bmi, -6.33 + 0.1878 * height + 0.9887 * bmi),
    calf: mix(-5.391 + 0.1713 * height + 0.5586 * bmi, -5.083 + 0.1514 * height + 0.637 * bmi),
    // Breadth and depth are caliper measurements. Use their ratio to
    // partition a tape, without treating either one as a circumference.
    hipShare: breadth / (breadth + depth),
  };
}

// NHANES 2021–23, table 7. Interpolate between adult age groups, with
// the end groups held at their medians. These are cross-sectional priors.
const HEIGHTS = [
  [163.3, 176.1],
  [162.8, 176.4],
  [162, 176.2],
  [160.8, 174.5],
  [160.4, 175],
  [157.9, 172.7],
  [156.9, 169.9],
] as const;

function medianHeight(age: number, male: number) {
  const index = clamp((age - 25) / 10, [0, HEIGHTS.length - 1]);
  const at = (i: number) => {
    const [f, m] = HEIGHTS[i] ?? HEIGHTS[0];
    return f + male * (m - f);
  };
  const lower = Math.floor(index);
  return at(lower) + (index - lower) * (at(Math.ceil(index)) - at(lower));
}

type Frame = Pick<FigureSpec, "age" | "male" | "girths" | "waist" | "hips"> & {
  height: number | undefined;
  weight: number | undefined;
  editedWeight: number | undefined;
  build: Build;
  referenceHeight: number | undefined;
  statedBmi: number | undefined;
  inferredBmi: number | undefined;
};

/** Fill missing dimensions only. A single circumference can reflect shape
 * as much as mass. Give the build more weight and bound each tape's vote. */
export function resolveFrame(frame: Frame) {
  const { age, male, build, weight, statedBmi, inferredBmi, girths } = frame;
  const neutral = 21.6 + 1.6 * male;
  // A shape such as "curvy" can coexist with an explicit size on the
  // sheet. A width like "broad" alone is weaker evidence for mass.
  const describedBmi = build.sizeBmi ?? build.bmi ?? build.widthBmi;
  // A model BMI is an inference. Only a measurement or an explicit
  // whole-body description justifies moving beyond the default range.
  // Preserve a model's estimate of a named extreme in the same direction.
  // An unfamiliar whole-frame description can also support the model.
  const agrees =
    inferredBmi !== undefined &&
    (describedBmi === undefined
      ? build.unclassified === true
      : (describedBmi >= 25 && inferredBmi >= 25) || (describedBmi < 18.5 && inferredBmi < 18.5));
  const baseline = agrees
    ? inferredBmi
    : (describedBmi ?? clamp(inferredBmi ?? neutral, [18.5, 24.5]));
  const target = statedBmi ?? baseline;
  // Keep the age curve. Treat an explicitly named population as a weak
  // estimate, sharing its difference from the young-adult reference.
  const shift =
    frame.referenceHeight === undefined
      ? 0
      : (frame.referenceHeight - medianHeight(25, male)) * 0.6;
  let stature = medianHeight(age, male) + shift + (build.height ?? 0);
  if (frame.height === undefined && weight !== undefined) {
    const implied = 100 * Math.sqrt(weight / target);
    // Without an explicit BMI, share uncertainty between stature and build.
    // The survey's interquartile range is about 10 cm (roughly 7 cm SD).
    const limit = build.height === undefined ? 7 : 3;
    stature =
      statedBmi !== undefined ? implied : stature + clamp((implied - stature) / 3, [-limit, limit]);
  }
  const height = clamp(frame.height ?? Math.round(stature), FIGURE_RANGE.height);
  let estimate = target;
  if (weight === undefined && statedBmi === undefined && girths?.exact) {
    const base = typicalGirths(target, male, height);
    const plus = typicalGirths(target + 1, male, height);
    let delta = 0;
    let votes = describedBmi === undefined ? 1 : 3;
    for (const key of ["waist", "hips"] as const) {
      const reading = girths[key];
      if (reading === undefined) continue;
      const residual = reading - frame[key] - base[key];
      delta += clamp(residual / (plus[key] - base[key]), [-4, 4]);
      votes++;
    }
    estimate += delta / votes;
  }
  if (statedBmi === undefined && !agrees && (describedBmi === undefined || describedBmi < 25)) {
    // Leave room for whole-kilogram rounding even at the smallest stature.
    estimate = clamp(estimate, [
      describedBmi !== undefined && describedBmi < 18.5 ? 15 : 18.5,
      24.5,
    ]);
  }
  // Only a source measurement informs stature. A weight edit changes
  // mass and its dependent proportions at the already resolved height.
  const mass = frame.editedWeight ?? weight ?? estimate * (height / 100) ** 2;
  return { height, ...boundWeightForHeight(mass, height) };
}
