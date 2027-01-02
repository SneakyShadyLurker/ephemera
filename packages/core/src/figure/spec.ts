import type { CastAnchorField, CastSheetEntry } from "../cast/register.ts";
import type { Accessories } from "./accessories.ts";
import type { FaceAxis, FaceReference } from "./face-references.ts";
import type { FaceTrait, FaceVariation } from "./features.ts";
import type { Bearing } from "./gestures.ts";
import type { HairCondition, HairDressing, HairStyle } from "./hair.ts";
import type { Makeup } from "./makeup.ts";
import type { HairDye } from "./pigment.ts";

/*
 * What a figure is built from: numbers a body model takes, read from the words
 * of a cast sheet's fixed record. Saved profiles hold this baseline. Current
 * story changes apply only to a separate rendering copy in browser memory.
 */

/** Bump for a new fit. Retain the source reading, seed, portrait and edits when rebuilding. */
export const FIGURE_PROFILE_VERSION = 15;

/** Ordered physical descriptions shared by eligibility, extraction and saved appearance keys. */
export const FIGURE_APPEARANCE_FIELDS = [
  "age",
  "ethnicity",
  "skin",
  "face",
  "height",
  "weight",
  "build",
  "hair",
  "eyes",
  "breasts",
  "genitals",
  "ass",
] as const satisfies readonly CastAnchorField[];

/** What the body model covers; values outside are clamped to the edge and marked as estimates. */
export const FIGURE_RANGE = {
  age: [18, 90],
  /** Centimetres. */
  height: [145, 205],
  /** Kilograms over height in metres squared. */
  bmi: [15, 55],
  /** Centimetres, where the card states them. */
  waist: [50, 170],
  hips: [70, 170],
  /** Chest tape on a frame without a separate breast volume, in cm. */
  chest: [65, 175],
  /** No anatomical maximum. Keep whole centimetres and mL individually representable. */
  bustGirth: [65, Number.MAX_SAFE_INTEGER],
  /** Centimetres around the ribcage just below the breast root. */
  underbustGirth: [55, 125],
  /** Estimated mL per side. Literal measurements and edits start at zero. */
  breast: [80, Number.MAX_SAFE_INTEGER],
} as const;

/** The groups the face model names, in its order; a person can be a share of several. */
export const FIGURE_GROUPS = ["middleEastern", "asian", "white", "black"] as const;
export type FigureGroup = (typeof FIGURE_GROUPS)[number];

export { FACE_TRAITS, type FaceTrait } from "./features.ts";

/** Regional body proportion cues from -2 to +2, plus optional measured tapes. */
export interface FigureProportions {
  /** Shoulder breadth relative to typical for height/sex/BMI (-2 narrow to +2 broad). */
  shoulders: number;
  /** Leg-to-torso length ratio (-2 shorter legs to +2 longer legs). */
  legRatio: number;
  /** Upper thigh girth (-2 slender to +2 thick/muscular). */
  thighs: number;
  /** Upper arm girth (-2 slender to +2 thick/muscular). */
  arms: number;
  /** Posterior gluteal projection (-2 flat to +2 prominent). */
  glutes: number;
  /** Described lateral breadth, independent of the tape around the seat. */
  hipBreadth?: number;
  /** Anterior abdominal protrusion (-2 flat/taut to +2 protruding). */
  belly: number;
  /** Stated bust/chest circumference in cm when explicitly provided (e.g. "90-60-90"), else null. */
  bustGirth: number | null;
  /** Stated underbust tape in cm, independent of bra band and volume edits. */
  underbustGirth?: number;
}

export const DEFAULT_PROPORTIONS: FigureProportions = {
  shoulders: 0,
  legRatio: 0,
  thighs: 0,
  arms: 0,
  glutes: 0,
  belly: 0,
  bustGirth: null,
};

/** Linear RGB, 0 to 1. */
export type Rgb = readonly [red: number, green: number, blue: number];

export interface Iris {
  inner: Rgb;
  outer: Rgb;
}

/** One palette for both eyes unless the subject's right eye differs. */
export interface FigureEyes extends Iris {
  right?: Iris;
}

export type HairTie = "loose" | "ponytail" | "bun" | "braid" | "twintails" | "braids";
type HairParting = "middle" | "side" | "back";

export interface FigureHair {
  /** Optional for existing profiles and cuts defined only by their measurements. */
  style?: HairStyle;
  condition?: HairCondition;
  dressing?: HairDressing;
  dye?: HairDye;
  /** Metres from root to tip along the crown; 0 is bald. */
  length: number;
  /** The same at the sides and the nape, for a cut that is shorter there. */
  sides: number;
  /** 0 straight, 1 tight coils. */
  curl: number;
  /** 0 fine and flat, 1 thick and full. */
  volume: number;
  /** 0 combed, 1 tousled. */
  mess: number;
  tie: HairTie;
  parting: HairParting;
  fringe: boolean;
  /** Matted strands, as in dreadlocks. */
  locks: boolean;
  root: Rgb;
  tip: Rgb;
}

export type FigureBeard = "none" | "stubble" | "moustache" | "goatee" | "short" | "full";
export const PUBIC_STYLES = [
  "full",
  "natural",
  "trimmed",
  "triangle",
  "landingStrip",
  "regrowth",
  "shaved",
  "waxed",
  "none",
] as const;
export type FigurePubic = (typeof PUBIC_STYLES)[number];

export const PUBIC_LABELS: Record<FigurePubic, string> = {
  full: "Full / Bushy",
  natural: "Natural",
  trimmed: "Trimmed",
  triangle: "Shaped triangle",
  landingStrip: "Landing strip",
  regrowth: "Light regrowth",
  shaved: "Shaved",
  waxed: "Waxed",
  none: "Bare",
};

/** Physiological states the figure viewer can display live without altering card identity. */
export const FIGURE_STATES = ["relaxed", "cold", "semi", "aroused"] as const;
export type FigureState = (typeof FIGURE_STATES)[number];

export const NIPPLE_SHAPES = [
  "classic",
  "petite",
  "puffy",
  "prominent",
  "broad",
  "conical",
  "flat",
  "inverted",
  "bumpy",
  "saucer",
] as const;
export type NippleShape = (typeof NIPPLE_SHAPES)[number];
export type ForeskinKind = "intact" | "partial" | "circumcised";
export type LabiaMinoraKind = "tucked" | "flush" | "prominent";

export const BREAST_SHAPES = [
  "round",
  "perky",
  "augmented",
  "full",
  "teardrop",
  "bell",
  "athletic",
  "eastWest",
  "sideSet",
  "closeSet",
  "slender",
  "conical",
  "relaxed",
  "asymmetric",
] as const;
export type BreastShape = (typeof BREAST_SHAPES)[number];

export const BUTT_SHAPES = [
  "round",
  "bubble",
  "heart",
  "pear",
  "square",
  "vShape",
  "athletic",
  "saggy",
  "flat",
] as const;
export type ButtShape = (typeof BUTT_SHAPES)[number];

export const VULVA_SHAPES = [
  "closed",
  "tulip",
  "horseshoe",
  "curtain",
  "butterfly",
  "asymmetric",
  "puffy",
  "open",
] as const;
export type VulvaShape = (typeof VULVA_SHAPES)[number];

/** Shared dimensions plus optional, fully resolved anatomical sides. Only
 * the split of the pair belongs to both sides. A card without sided cues
 * keeps the same compact representation as earlier profiles. */
type Paired<T> = T & { asymmetry: number; left?: T; right?: T };

export function sideOf<T>(pair: Paired<T>, side: 1 | -1): T {
  return (side === 1 ? pair.left : pair.right) ?? pair;
}

/** A measured split takes precedence over the small seeded variation.
 * The editable volume remains the bilateral mean, in millilitres. */
export function breastVolumeFor(
  mean: number,
  pair: FigureIntimate["breasts"],
  side: 1 | -1,
): number {
  const share = pair.measuredLeftShare;
  return (
    mean * (share === undefined ? 1 + side * pair.asymmetry : 2 * (side === 1 ? share : 1 - share))
  );
}

/** Always report the same left and right volumes that the figure uses. */
export function breastVolumeLabel(
  mean: number,
  pair: FigureIntimate["breasts"],
  digits: number,
): string {
  const ml = (value: number) => `${Number(value.toFixed(digits))} mL`;
  return pair.measuredLeftShare === undefined
    ? `${ml(mean)} per side`
    : `Left ${ml(breastVolumeFor(mean, pair, 1))} · right ${ml(breastVolumeFor(mean, pair, -1))}`;
}

export interface BreastProfile {
  /** Distinct anatomical breast silhouette archetype. */
  shape: BreastShape;
  /** Upper-pole fullness (0.45 gently sloped to 1.42 full rounded upper pole). */
  upperFullness: number;
  /** Lower-pole fullness & bell drop (0.72 taut athletic to 1.48 lush heavy lower pole). */
  lowerFullness: number;
  /** Intermammary spacing offset (-0.38 close-set cleavage to +0.55 wide-set sternum gap). */
  spacing: number;
  /** Lateral outward angle / splay (-0.2 inward to +0.85 pronounced east-west divergence). */
  splay: number;
  /** Forward projection vs chest footprint width (0.72 broad/shallow to 1.42 narrow/projected). */
  projection: number;
  /** Dome taper profile (0.65 soft hemispherical round to 1.45 tapered conical). */
  conicality: number;
  /** Tissue softness & natural gravity ptosis (0.08 firm/perky to 1.0 soft/relaxed pendulous). */
  ptosis: number;
  /** Structural tissue cohesiveness & implant firmness (0.10 very soft natural to 1.0 cohesive silicone dome). */
  firmness: number;
  /** Vertical placement along chest wall (-0.35 low-set to +0.35 high-set). */
  heightOffset: number;
}

export interface NippleProfile {
  /** Areola diameter multiplier relative to typical for bust/sex (0.55 petite to 1.75 expansive saucer). */
  areolaScale: number;
  /** Papilla projection scale (0.55 low/petite to 1.75 long/prominent). */
  papillaScale: number;
  /** Papilla diameter scale (0.65 slender/button to 1.55 broad/bulbous). */
  papillaWidth: number;
  shape: NippleShape;
  /** Melanin shift relative to phenotype baseline (-1 pale/pink to +1 deep dark brown). */
  pigmentShift: number;
  /** Vascular rose warmth shift (-0.5 brown/earthy to +1 rosy/pink/berry). */
  roseShift: number;
  /** Prominence of Montgomery's tubercles (0.10 smooth to 1.0 abundant/raised). */
  montgomery: number;
  /** Subareolar dome cushion puffiness at rest (0.0 flat planar to 1.0 full puffy dome). */
  puffiness: number;
  /** Areola edge transition softness (0.10 crisp tidy rim to 1.0 softly feathered mottled halo). */
  borderSoftness: number;
  /** Resting smooth-muscle turgor & tissue firmness for physics (0.10 very soft supple to 1.0 firm resilient). */
  firmness: number;
  /** Epidermal lobulation, areolar rugae, and micro-pebbling depth (0.15 sleek to 1.0 richly textured). */
  texture: number;
  /** Retraction depth grade for inverted/retractile nipples (0.0 everted, 0.4 Grade I, 0.72 Grade II, 0.95 Grade III). */
  inversion: number;
}

/** Detailed intimate anatomical variations across skin tones, phenotypes, sizes and shapes. */
export interface FigureIntimate {
  /** Resolved external pelvic anatomy rig, honoring explicit genital descriptions even when gender is `other`. */
  anatomy: "male" | "female";
  breasts: Paired<BreastProfile> & { measuredLeftShare?: number };
  butt: {
    /** Distinct anatomical gluteal silhouette archetype. */
    shape: ButtShape;
    /** Upper gluteal shelf & supragluteal fullness (0.45 gently sloped to 1.48 full high shelf). */
    upperFullness: number;
    /** Lower gluteal cheek fullness & inferior drape (0.55 trim/taut to 1.50 lush heavy lower pole). */
    lowerFullness: number;
    /** Posterior cheek projection depth (0.55 flat to 1.55 prominent bubble). */
    projection: number;
    /** Lateral gluteal breadth & hip flare (0.72 narrow/V to 1.38 broad pear/heart). */
    width: number;
    /** Lateral trochanteric depression / hip dip prominence (0.0 smooth round to 1.0 pronounced hip dip). */
    hipDip: number;
    /** Intergluteal cleft depth & bilateral cheek separation (0.55 subtle to 1.50 deep crisp separation). */
    cleftDepth: number;
    /** Vertical cheek & infragluteal fold elevation (-0.45 low/saggy to +0.45 high-set perky). */
    lift: number;
    /** Sacral dimples (Venus fossettes) prominence (0.10 subtle to 1.0 pronounced). */
    dimples: number;
  };
  nipples: Paired<NippleProfile>;
  penis: {
    /** Flaccid shaft length in centimetres (6.0 to 13.5). */
    flaccidLength: number;
    /** Erect shaft length in centimetres (11.0 to 24.0). */
    erectLength: number;
    /** Flaccid shaft circumference in centimetres (7.0 to 12.0). */
    flaccidGirth: number;
    /** Erect shaft circumference in centimetres (10.0 to 16.5). */
    erectGirth: number;
    foreskin: ForeskinKind;
    /** Overhang length when intact (0.15 snug to 1.0 long tapered), or scar height when circumcised (0.35 low to 0.75 high). */
    prepuceDetail: number;
    /** Vertical erect angle in degrees (-10 slight downward to +38 upward). */
    erectAngle: number;
    /** Dorsal/ventral curvature (-0.6 slight downward to +1.0 upward bow). */
    curveUp: number;
    /** Lateral curvature (-0.7 anatomical right to +0.7 anatomical left, matching +x). */
    curveSide: number;
    /** Glans corona flare (0.65 tapered/conical to 1.35 broad flared). */
    glansFlare: number;
    /** Scrotal hang and fullness (0.65 tight/compact to 1.45 heavy/low-hanging). */
    scrotumHang: number;
    /** Natural testis hang asymmetry: +1 left lower, -1 right lower. */
    leftLower: 1 | -1;
    /** Intimate hyperpigmentation shift relative to phenotype baseline (-0.6 to +0.8). */
    pigmentShift: number;
  };
  vulva: {
    /** Distinct anatomical vulva/labia silhouette archetype. */
    shape: VulvaShape;
    /** Labia majora fullness (0.62 slim/taut to 1.5 plump/pillowy). */
    majoraFullness: number;
    /** Outer majora midline separation (0.55 tightly closed slit to 1.45 parted/open cleft). */
    majoraSpread: number;
    /** Mons pubis adipose cushion fullness (0.65 flat/lean to 1.5 high pillowy mound). */
    monsFullness: number;
    /** Cleft longitudinal reach (0.82 compact high to 1.18 long vertical). */
    cleftLength: number;
    minora: LabiaMinoraKind;
    /** Labia minora protrusion scale (0.45 delicate tucked to 1.75 lush prominent petals). */
    minoraScale: number;
    /** Labia minora fold thickness (0.65 thin delicate wafer to 1.45 thick fleshy folds). */
    minoraThickness: number;
    /** Margin scalloping & organic ruffling amplitude (0.1 smooth curtain to 1.0 heavily ruffled butterfly). */
    minoraRuffle: number;
    /** Longitudinal peak locus along the minora (0.25 anterior horseshoe to 0.72 posterior curtain drape). */
    minoraPeak: number;
    /** Lateral outward wing flare vs downward vertical drape (0.05 vertical curtain/closed to 1.0 broad flaring wings). */
    minoraFlare: number;
    /** Natural left/right labial asymmetry (-0.55 anatomical right fuller to +0.55 anatomical left fuller). */
    asymmetry: number;
    /** Clitoral hood and glans scale (0.7 petite/tucked to 1.45 prominent). */
    clitorisScale: number;
    /** Clitoral prepuce coverage (0.25 parted/exposed glans to 1.0 deep snug hood). */
    hoodCoverage: number;
    /** Intimate margin hyperpigmentation shift (-0.6 lighter pink to +0.9 deeper plum/brown). */
    pigmentShift: number;
    /** Rim-to-base melanin contrast on the free edge of the labia minora (0.15 uniform to 1.0 strongly darker margin). */
    marginDarkening: number;
  };
}

/** One line of what the figure rests on, for the page to list. */
export interface FigureFact {
  key:
    | "age"
    | "height"
    | "weight"
    | "build"
    | "bust"
    | "skin"
    | "face"
    | "eyes"
    | "hair"
    | "grooming";
  /** What the figure uses, in words. */
  value: string;
  /** `card`: from card text. `estimate`: typical fallback. `user`: explicitly adjusted by the user. */
  from: "card" | "estimate" | "user";
}

export const FRECKLE_ZONES = ["auto", "face", "shoulders", "body"] as const;
export type FreckleZones = (typeof FRECKLE_ZONES)[number];

export const TAN_LINES = ["none", "bikini", "onePiece", "shorts", "farmer"] as const;
export type TanLines = (typeof TAN_LINES)[number];

export interface FigureSkinDetails {
  /** Distribution pattern for freckles across face, shoulders/arms, or whole body. */
  freckleZones: FreckleZones;
  /** 0 none to 1 scattered natural body moles / nevi. */
  moles: number;
  /** 0 sheltered to 1 sun-kissed / weathered dorsal-ventral exposure contrast. */
  sunExposure: number;
  /** Optional anatomical sun-tan boundary pattern. */
  tanLines: TanLines;
  /** -1 dry/matte, 0 natural satin, +1 luminous/dewy/oily body finish. */
  sheen: number;
  /** -1 silky smooth, 0 natural, +1 textured/weathered/coarse body micro-grain. */
  grain: number;
  /** 0 faint to 1 visible dermal vascularity (wrists, hands, chest, legs, temples). */
  vascularity: number;
  /** 0 none to 1 organic stretch marks (hips, thighs, glutes, lower abdomen, breasts). */
  stretchMarks: number;
  /** 0 clear/flawless to 1 subtle natural imperfections and perifollicular limb stipple. */
  blemishes: number;
  /** 0 bare/hairless to 1 visible fine-to-full body hair on arms, legs, and torso. */
  bodyHair: number;
  /** 0 smooth to 1 dimpled subcutaneous cellulite texture on thighs/glutes/hips. */
  cellulite: number;
  /** 0 none to 1 scattered healed linear body micro-scars. */
  scars: number;
}

export type FigureSkin = {
  /** 0 very fair, 1 very deep. */
  tone: number;
  /** -1 cool/rosy, 0 neutral, +1 warm/olive/golden. */
  undertone: number;
  /** 0 none, 1 covered. */
  freckles: number;
  /** A colour no human skin has, for one who is not human. */
  tint: Rgb | null;
} & Partial<FigureSkinDetails>;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smoothRange = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};

/** Resolves all modular body skin details deterministically from a `FigureSpec`,
 * supplying natural biologically grounded defaults for any field omitted by a card or legacy row. */
export function skinDetails(
  spec: Pick<
    FigureSpec,
    "skin" | "age" | "male" | "activity" | "weight" | "height" | "pregnancyWeeks"
  >,
): FigureSkinDetails {
  const { skin, age, male, activity, weight, height, pregnancyWeeks } = spec;
  const hM = Math.max(1.2, height / 100);
  const bmi = weight / (hM * hM);
  const preg = pregnancyWeeks ? smoothRange(14, 36, pregnancyWeeks) : 0;
  const athletic = smoothRange(2.0, 4.0, activity);
  return {
    freckleZones: skin.freckleZones ?? "auto",
    moles: clamp01(skin.moles ?? 0.26),
    sunExposure: clamp01(
      skin.sunExposure ??
        0.16 +
          0.22 * smoothRange(0.24, 0.54, skin.tone) +
          0.14 * smoothRange(34, 76, age) +
          0.08 * athletic,
    ),
    tanLines: skin.tanLines ?? "none",
    sheen: Math.min(1, Math.max(-1, skin.sheen ?? 0)),
    grain: Math.min(1, Math.max(-1, skin.grain ?? clamp01((age - 24) / 72) * 0.45 - 0.08)),
    vascularity: clamp01(
      skin.vascularity ??
        0.2 + 0.24 * athletic + 0.14 * smoothRange(42, 78, age) - 0.12 * smoothRange(24, 34, bmi),
    ),
    stretchMarks: clamp01(
      skin.stretchMarks ?? 0.03 + 0.26 * preg + 0.14 * smoothRange(27, 38, bmi),
    ),
    blemishes: clamp01(skin.blemishes ?? 0.16),
    bodyHair: clamp01(skin.bodyHair ?? (male >= 0.5 ? 0.46 : 0.14)),
    cellulite: clamp01(
      skin.cellulite ??
        (1 - male) *
          (1 - 0.55 * athletic) *
          (smoothRange(23, 35, bmi) * 0.46 + smoothRange(40, 76, age) * 0.16),
    ),
    scars: clamp01(skin.scars ?? 0),
  };
}

export interface FigureSpec {
  /** Display layers. Only explicit user overrides are stored. */
  makeup?: Makeup;
  bearing?: Bearing;
  accessories?: Accessories;
  /** 0 a woman's body statistics, 1 a man's, 0.5 between them. */
  male: number;
  age: number;
  /** Runtime only. Established from the current cast entry before age fitting or edits. */
  readonly statedAdult?: boolean;
  /** Runtime only. Shapes the abdomen separately from overall adiposity. */
  readonly pregnancyWeeks?: number;
  /** Stage already reflected in a stated waist. Only the difference is added. */
  readonly measuredPregnancyWeeks?: number;
  /** Current-chat shapes belong to this viewing only, never the shared build cache. */
  readonly liveCast?: true;
  /** Centimetres. */
  height: number;
  /** Kilograms. */
  weight: number;
  /** 0 sedentary to 4 athlete: how much of the weight is muscle. */
  activity: number;
  /** Centimetres beside what is typical for the weight. */
  waist: number;
  hips: number;
  /** Stated girths in centimetres (waist, hips, or both), which hold whatever is typical; null without any. */
  girths: { waist?: number; hips?: number; exact: boolean } | null;
  /** Millilitres on each side; 0 for a man's chest. */
  breast: number;
  /** Regional body proportions beyond global height/weight/waist/hips. */
  proportions: FigureProportions;
  groups: Readonly<Record<FigureGroup, number>>;
  /** Omitted on saved characters drawn with the original 100-mode decoder. */
  faceModel?: 2;
  /** Render only, for changes in age since matching the portrait. */
  portraitAge?: number;
  /** Sampled fold position before the user's signed shift. Render only. */
  portraitLidCrease?: number;
  /** Group aliases recognised by the generated head only, when different from the original prior. */
  faceGroups?: Readonly<Record<FigureGroup, number>>;
  /** Reference-specific rotations of the same identity draw. A mixed origin shares the turn. */
  faceVariation?: FaceVariation;
  /** Standardised regional means for the generated head. Never card facts or locks. */
  faceReference?: Readonly<FaceReference>;
  /** Group shares supplying an axis when only part of a mixed background has data. */
  faceCoverage?: Partial<Record<FaceAxis, Readonly<Record<FigureGroup, number>>>>;
  face: Readonly<Partial<Record<FaceTrait, number>>>;
  /** Signed shifts from generated measurements or a registered portrait. Runtime only. */
  faceLocks?: Readonly<Partial<Record<FaceTrait, number>>>;
  /** Template millimetres, independent of the source image size and pose. */
  faceMark?: [number, number];
  faceScar?: [number, number];
  /** Distinctive freckles. Each is a point in head space, radius and strength. */
  faceSpots?: readonly (readonly [number, number, number, number])[];
  browColour?: Rgb;
  /** Face only. The body keeps its own freckle coverage. */
  faceFreckles?: number;
  /** Regional chroma differences relative to nearby skin, in head space. */
  faceWarmth?: readonly [number, number, number, number, number];
  skin: FigureSkin;
  eyes: FigureEyes;
  hair: FigureHair;
  /** Undyed pigment for brows, beard and body when the scalp is coloured. */
  naturalHair?: Rgb;
  beard: FigureBeard;
  /** A stated absence of facial hair takes priority over portrait contrast. */
  cleanShaven?: true;
  pubic: FigurePubic;
  intimate: FigureIntimate;
  /** Picks the features no word settles, the same ones every time. */
  seed: number;
  facts: readonly FigureFact[];
}

/** A fitted age alone never authorizes the adult Studio or its motions. */
export const canShowFigure = (spec: FigureSpec): boolean =>
  spec.statedAdult === true && spec.age >= 18;

/** What a figure reads of a sheet's entry. */
export type FigureSubject = Pick<CastSheetEntry, "anchor">;
