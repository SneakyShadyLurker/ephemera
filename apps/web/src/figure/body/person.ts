import { type FigureSpec, typicalGirths } from "@ephemera/core";
import { clamp, mix, smooth } from "./model.ts";

/*
 * What follows from a height, a weight, an age and how someone moves: how the
 * weight splits into fat and lean mass, and the girths that go with it.
 */

/** What a body is built from. */
export type Person = Pick<
  FigureSpec,
  | "male"
  | "age"
  | "height"
  | "weight"
  | "activity"
  | "waist"
  | "hips"
  | "girths"
  | "pregnancyWeeks"
  | "measuredPregnancyWeeks"
  | "breast"
  | "groups"
  | "face"
  | "faceLocks"
  | "seed"
> & {
  proportions?: FigureSpec["proportions"];
  intimate?: Pick<FigureSpec["intimate"], "breasts"> &
    Partial<Pick<FigureSpec["intimate"], "butt">>;
};

export interface Composition {
  bmi: number;
  /** Percent of the body's weight. */
  fatPercent: number;
  fatKg: number;
  leanKg: number;
  /** Fat behind the abdominal wall. */
  visceralKg: number;
  /** 0 untrained to 1 athlete, from the lean mass for the sex. */
  muscle: number;
  /** Centimetres. */
  waist: number;
  hips: number;
  chest: number;
}

/** Percentage points of fat a level of activity adds or takes, from sedentary to athlete. */
const TRAINING = [2, 0, -2.5, -5.5, -9];

export function compose(person: Person): Composition {
  const { male, activity, weight } = person;
  // Hold the composition estimate at the upper end of the measured sample.
  const age = Math.min(83, person.age);
  const squared = (person.height / 100) ** 2;
  const bmi = weight / squared;
  // Deurenberg 1991 (BMI, age, sex); regular training then trades fat for lean mass.
  const typical = 1.2 * bmi + 0.23 * age - mix(5.4, 16.2, male);
  const low = Math.min(3, Math.floor(activity));
  const shift = mix(TRAINING[low]!, TRAINING[low + 1]!, activity - low);
  const fatPercent = clamp(typical + shift, mix(13, 6, male), 62);
  const fatKg = (weight * fatPercent) / 100;
  const leanKg = weight - fatKg;
  // Men and older adults store a larger share behind the wall.
  const woman = 0.045 + 0.0015 * (age - 20) + 0.025 * smooth(46, 58, age);
  const share = clamp(mix(woman, 0.09 + 0.0024 * (age - 20), male), 0.03, 0.3);
  const extra = fatPercent - typical;
  const girths = typicalGirths(bmi, male, person.height);
  return {
    bmi,
    fatPercent,
    fatKg,
    leanKg,
    visceralKg: fatKg * share,
    muscle: clamp((leanKg / squared - mix(14, 17.5, male)) / mix(5.5, 7, male), 0, 1),
    // A stated girth is one; only a typical one moves with age and fatness.
    waist:
      person.girths?.waist ??
      girths.waist +
        0.55 * extra +
        mix(0.11, 0.18, male) * (age - 30) +
        24 * (share - mix(0.08, 0.14, male)) +
        person.waist,
    hips: person.girths?.hips ?? girths.hips + 0.12 * extra + person.hips,
    chest: girths.chest + mix(-0.15, -0.35, male) * extra,
  };
}

/** Body volume in cubic metres from weight and fatness (Siri), with air in the lungs. */
export const bodyVolume = (weight: number, fatPercent: number): number =>
  (weight / (495 / (fatPercent + 450)) + 1.3) / 1000;
