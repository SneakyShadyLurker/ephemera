import { DEFAULT_PROPORTIONS, type FigureSpec, typicalFrame, typicalGirths } from "@ephemera/core";
import type { Fitter, ProportionMeasure, Targets } from "./fit.ts";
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
  | "faceGroups"
  | "faceModel"
  | "portraitAge"
  | "faceReference"
  | "faceCoverage"
  | "faceVariation"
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

export const pregnancyStage = (weeks: number) => clamp((weeks - 8) / 32, 0, 1);
// Extra centimetres at the waist for the editor and the initial fit.
// The fitter then measures the shaped skin to correct for frame variation.
export const waistGrowth = (weeks: number, height: number) =>
  23 * pregnancyStage(weeks) ** 1.8 * Math.sqrt(height / 168);

/** Body volume in cubic metres from weight and fatness (Siri), with air in the lungs. */
export const bodyVolume = (weight: number, fatPercent: number): number =>
  (weight / (495 / (fatPercent + 450)) + 1.3) / 1000;

// A comparatively flat front and the fitted breadth/depth split cease
// to describe the soft tissue of larger builds. Fall back to the scan.
export const pelvisConfidence = (bmi: number) => smooth(35, 32, bmi);

/** Soft observations for the second fit. The scan has already satisfied
 * the person's height, mass and tapes. Keep those constraints throughout. */
export function frameTargets(
  person: Person,
  c: Composition,
  waist: number,
  fitter: Fitter,
  surface: Float32Array,
  hasOutline: boolean,
): Targets {
  const { height, male } = person;
  const p = person.proportions ?? DEFAULT_PROPORTIONS;
  const ref = typicalFrame(height, c.bmi, male, c.hips);
  const targets: Targets = {};
  // The study and mesh landmarks differ a little. Limit a reference's
  // influence to half a body-model SD and fade it beyond the sample.
  const pelvis = pelvisConfidence(c.bmi);
  const trust = smooth(17, 20, c.bmi) * pelvis;
  const region = (measure: ProportionMeasure, cue: number, observed?: number) => {
    const precision = mix(
      observed === undefined ? 0 : trust / 0.55,
      1 / 0.28,
      smooth(0, 0.5, Math.abs(cue)),
    );
    if (precision === 0) return;
    const scale = fitter.proportionSd[measure];
    const base = fitter.measure(surface, measure);
    const correction =
      observed === undefined ? 0 : clamp(observed / 100 - base, -0.5 * scale, 0.5 * scale) * trust;
    const shift = clamp(cue, -2, 2) * scale * 0.72;
    targets[measure] = [base + correction + shift, scale / precision];
  };
  region("shoulders", p.shoulders, ref.shoulders);
  region("arm", p.arms, ref.arm);
  // The survey presses the crotch bar into soft tissue. The surface
  // hangs lower. Likewise the mesh thigh tape is above mid-thigh.
  region("legRatio", p.legRatio, ref.inseam - 0.02 * height);
  region("thigh", p.thighs, ref.thigh + 0.015 * height);
  if (trust > 0) targets.calf = [(ref.calf + 0.8 * p.thighs) / 100, 0.02 / trust];
  if (p.glutes) region("glute", p.glutes);

  // Lower abdominal relief is local to the waist, independent of chest
  // shape. Allow a larger waist to carry volume at the waist itself.
  if ((!hasOutline && pelvis > 0) || p.belly) {
    const relief = clamp(0.75 - 1.6 * male - 2 * (waist / c.hips - 0.73), -2, 3);
    const base = mix(fitter.measure(surface, "belly"), relief / 100, pelvis);
    const strength = p.belly ? 1 : pelvis;
    targets.belly = [base + 0.0095 * p.belly, 0.002 / (mix(0.5, 1, trust) * strength)];
  }
  // On a pronounced taper the waist and belly can drift forward together
  // to make room for a deeper seat. Anchor the waist to the lower ribs,
  // leaving room for a described abdomen and the scan's natural hollow.
  // Scale by stature. A small waist alone can make the waist-to-hip
  // ratio low on a slight frame with little actual change in depth.
  const taper = smooth(0.175, 0.245, (c.hips - waist) / height) * smooth(31, 25, c.bmi);
  if (!hasOutline && taper > 0) {
    const inset = Math.min(0, fitter.measure(surface, "waistFront"));
    targets.waistFront = [inset + 0.004 * Math.max(0, p.belly), 0.0025 / taper];
  }
  if (!hasOutline && (pelvis > 0 || p.hipBreadth)) {
    // On the standing mesh, breadth + depth is about 61% of the tape.
    // Additional girth favours projection. An explicit width can move it
    // back to the sides independently of how full the seat is.
    // An inferred tape already incorporates the adjectives.
    const measured = person.girths?.hips !== undefined;
    const extra = measured ? clamp(c.hips - typicalGirths(c.bmi, male, height).hips, -8, 16) : 0;
    const butt = person.intimate?.butt;
    const seat = butt ? 1.6 * (butt.width - 1) : 0;
    const estimate = (0.61 * c.hips * ref.hipShare + seat - 0.72 * p.glutes - 0.16 * extra) / 100;
    const base =
      pelvis === 1 ? estimate : mix(fitter.measure(surface, "hipBreadth"), estimate, pelvis);
    const width = base + 0.012 * (p.hipBreadth ?? 0);
    // The outline anchor sits a little above the fullest ring. Carry the
    // remaining breadth into the lower seat rather than a second flare.
    const upper = width * (1 - 0.035 * pelvis);
    targets.hipBreadth = [upper, 0.0035 / (p.hipBreadth ? 1 : pelvis)];
    if (pelvis > 0) {
      const top = fitter.measure(surface, "waistBreadth");
      targets.highHipBreadth = [mix(top, upper, 0.55), 0.008 / pelvis];
      // Lower fullness moves breadth toward the thighs. Enforce it in
      // the fit so the final tape correction can retain a pear or V.
      const flare = butt ? 0.009 * (butt.lowerFullness - butt.upperFullness) : 0;
      targets.lowerHipBreadth = [width + flare, (measured ? 0.004 : 0.006) / pelvis];
    }
  }
  return targets;
}
