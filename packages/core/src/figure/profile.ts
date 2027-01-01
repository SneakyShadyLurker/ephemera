import { z } from "zod";
import { isRecord } from "../card/json.ts";
import { castKey, firstNameOf } from "../cast/key.ts";
import { CAST_LIMITS } from "../cast/limits.ts";
import type { CastSheetEntry } from "../cast/register.ts";
import { taggedCardKind } from "../creator/saved-art-source.ts";
import { boundWeightForHeight } from "./anthropometry.ts";
import { FACE_AXES } from "./face-references.ts";
import { type FaceValues, isFaceShift, MEASURED_FACE_TRAITS } from "./features.ts";
import {
  compactDressing,
  cutFor,
  DRESSING_LIMITS,
  dressingSchema,
  FALL_LENGTH,
  HAIR_CONDITIONS,
  HAIR_STYLES,
  type HairShape,
  hairAtLength,
  hairLengths,
  hairShape,
  hasTrimmedSides,
  isHairAttribute,
  isMultiBraid,
  wornLength,
} from "./hair.ts";
import {
  breastShapeAsymmetry,
  breastShapePreset,
  breastSplit,
  DEFAULT_BUTT,
  DEFAULT_NIPPLE_EXTRAS,
  nippleShapePreset,
  vulvaShapeAsymmetry,
  vulvaShapePreset,
} from "./intimate.ts";
import { describeEyes, eyePair, hairPigment, hexToLinearRgb, srgbDist, toSrgb } from "./pigment.ts";
import {
  figureExtractInstructions,
  figureExtractInstructionsBeforeAgeCheck,
  figureExtractInstructionsBeforeLargeVolumes,
  figureExtractInstructionsBeforeMeasurements,
  figureExtractInstructionsBeforeSmallVolumes,
  figureExtractInstructionsV1,
  figureExtractInstructionsV2,
  figureExtractInstructionsV3,
  figureExtractInstructionsV4,
  figureExtractInstructionsV5,
  figureExtractInstructionsV6,
  figureExtractInstructionsV7,
  figureExtractInstructionsV8,
} from "./prompt.ts";
import {
  bodySkinDenialSource,
  deniesFreckles,
  deniesSkinTrait,
  deniesTanLines,
  extractedAgeStatus,
  figureSeed,
  readAge,
  readFigure,
  restoreClippedMeasurements,
} from "./read.ts";
import { SCULPT, SCULPT_KEYS, type SculptKey, sculptValues } from "./sculpt.ts";
import {
  BREAST_SHAPES,
  BUTT_SHAPES,
  breastVolumeLabel,
  DEFAULT_PROPORTIONS,
  FACE_TRAITS,
  type FaceTrait,
  FIGURE_APPEARANCE_FIELDS,
  FIGURE_GROUPS,
  FIGURE_PROFILE_VERSION,
  FIGURE_RANGE,
  type FigureFact,
  type FigureGroup,
  type FigureIntimate,
  type FigureProportions,
  type FigureSpec,
  FRECKLE_ZONES,
  NIPPLE_SHAPES,
  PUBIC_LABELS,
  PUBIC_STYLES,
  type Rgb,
  TAN_LINES,
  VULVA_SHAPES,
} from "./spec.ts";

/*
 * Persistent per-character anatomical profiles: strict Zod schemas, pure-TS
 * SHA-256 appearance hashing, LLM structured-extract clamping, and
 * deterministic merging of card extraction + persisted seed + user overrides.
 */

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

const finite = (min: number, max: number) => z.number().finite().min(min).max(max);
const rgbSchema = z.tuple([finite(0, 1), finite(0, 1), finite(0, 1)]);
const hexSchema = z
  .string()
  .trim()
  .regex(/^#?[0-9a-fA-F]{6}$/);
export const toRgb = (c: Rgb): [number, number, number] => [c[0], c[1], c[2]];

/* ---------- Pure-TS synchronous SHA-256 (works identically on server & browser) ---------- */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Synchronous UTF-8 SHA-256 hex digest shared across server and browser without node:crypto. */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let o = 0; o < paddedLen; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

type PhysicalSheet = readonly Pick<CastSheetEntry, "anchor">[];
const physicalAnchors = (entries: PhysicalSheet) =>
  entries.map(({ anchor }) => [
    anchor.gender,
    ...FIGURE_APPEARANCE_FIELDS.map((field) => anchor[field]),
  ]);

/**
 * The reading's source version is independent of FIGURE_PROFILE_VERSION. A new
 * sculpt can reuse the same extraction. A change inside the appearance block
 * matters even if a cast reread condensed both descriptions to the same words.
 */
function figureAppearanceInput(
  entries: PhysicalSheet,
  tags: readonly string[],
  appearance = "",
  instructions = figureExtractInstructions(),
): string {
  return JSON.stringify([
    3,
    taggedCardKind(tags),
    physicalAnchors(entries),
    instructions,
    appearance,
  ]);
}

/** 16-char appearance digest of one subject's physical anchors, invariant to renames and UUID churn. */
export function subjectAppearanceKey(entry: Pick<CastSheetEntry, "anchor">): string {
  return sha256Hex(
    JSON.stringify([
      entry.anchor.gender,
      ...FIGURE_APPEARANCE_FIELDS.map((field) => entry.anchor[field]),
    ]),
  ).slice(0, 16);
}

/** 64-char SHA-256 appearance digest shared between server and browser. */
export const figureAppearanceHash = (
  entries: PhysicalSheet,
  tags: readonly string[],
  appearance = "",
): string => sha256Hex(figureAppearanceInput(entries, tags, appearance));

/** Pre-block digests are only used to recognize and promote existing readings. */
const figureAppearanceHashV1 = (entries: PhysicalSheet, tags: readonly string[]): string =>
  sha256Hex(
    JSON.stringify([
      1,
      taggedCardKind(tags),
      physicalAnchors(entries),
      figureExtractInstructionsV1(),
    ]),
  );

export const figureAppearanceHashV2 = (
  entries: PhysicalSheet,
  tags: readonly string[],
  instructions = figureExtractInstructionsV2(),
): string =>
  sha256Hex(JSON.stringify([2, taggedCardKind(tags), physicalAnchors(entries), instructions]));

export function figureSource(
  entries: PhysicalSheet,
  tags: readonly string[],
  appearance: string,
  storedHash?: string,
) {
  const appearanceHash = figureAppearanceHash(entries, tags, appearance);
  // V8 already distinguished all grooming styles. A local hair and eye refit
  // must not reinterpret a saved reading as a coarser, pre-v13 extraction.
  const beforeHair =
    storedHash !== undefined &&
    storedHash !== appearanceHash &&
    storedHash ===
      sha256Hex(figureAppearanceInput(entries, tags, appearance, figureExtractInstructionsV8()));
  const sameReading =
    storedHash === appearanceHash ||
    beforeHair ||
    (storedHash !== undefined &&
      ([
        figureExtractInstructionsV7,
        figureExtractInstructionsV6,
        figureExtractInstructionsV5,
        figureExtractInstructionsV4,
        figureExtractInstructionsV3,
      ].some(
        (instructions) =>
          storedHash ===
          sha256Hex(figureAppearanceInput(entries, tags, appearance, instructions())),
      ) ||
        storedHash === figureAppearanceHashV2(entries, tags)));
  // Only older prompts could have clipped the saved measurements. Promoting a
  // current extraction to the block-aware digest must leave its numbers alone.
  const legacyExtraction =
    !sameReading &&
    storedHash !== undefined &&
    ([
      figureExtractInstructionsBeforeLargeVolumes,
      figureExtractInstructionsBeforeAgeCheck,
      figureExtractInstructionsBeforeSmallVolumes,
      figureExtractInstructionsBeforeMeasurements,
    ].some(
      (instructions) => storedHash === figureAppearanceHashV2(entries, tags, instructions()),
    ) ||
      storedHash === figureAppearanceHashV1(entries, tags));
  return {
    appearance,
    appearanceHash,
    matches: sameReading || legacyExtraction,
    legacyExtraction,
    legacyPubicExtraction:
      storedHash !== appearanceHash && !beforeHair && (sameReading || legacyExtraction),
  };
}

/* ---------- Stored Figure Profile Schemas ---------- */

const figureProportionsSchema = z.strictObject({
  shoulders: finite(-2, 2),
  legRatio: finite(-2, 2),
  thighs: finite(-2, 2),
  arms: finite(-2, 2),
  glutes: finite(-2, 2),
  hipBreadth: finite(-2, 2).exactOptional(),
  belly: finite(-2, 2),
  bustGirth: finite(FIGURE_RANGE.bustGirth[0], FIGURE_RANGE.bustGirth[1]).nullable(),
  underbustGirth: finite(...FIGURE_RANGE.underbustGirth).exactOptional(),
});

const groupsSchema = z.strictObject(
  Object.fromEntries(FIGURE_GROUPS.map((g) => [g, finite(0, 1)])) as Record<
    FigureGroup,
    z.ZodNumber
  >,
);

const faceRecordSchema = z.strictObject(
  Object.fromEntries(FACE_TRAITS.map((t) => [t, finite(-2.5, 2.5).exactOptional()])) as Record<
    FaceTrait,
    z.ZodExactOptional<z.ZodNumber>
  >,
);

export const irisSchema = z.strictObject({ inner: rgbSchema, outer: rgbSchema });
const eyesSchema = irisSchema.extend({ right: irisSchema.exactOptional() });

export const hairSchema = z.strictObject({
  style: z.enum(HAIR_STYLES).exactOptional(),
  condition: z.enum(HAIR_CONDITIONS).exactOptional(),
  dressing: dressingSchema.exactOptional(),
  length: finite(0, 1.2),
  sides: finite(0, 1.2),
  curl: finite(0, 1),
  volume: finite(0, 1),
  mess: finite(0, 1),
  tie: z.enum(["loose", "ponytail", "bun", "braid", "twintails", "braids"]),
  parting: z.enum(["middle", "side", "back"]),
  fringe: z.boolean(),
  locks: z.boolean(),
  root: rgbSchema,
  tip: rgbSchema,
});

const limit = (key: SculptKey) => finite(SCULPT[key].min, SCULPT[key].max);
const sculptFields = Object.fromEntries(
  SCULPT_KEYS.map((key) => [key, limit(key).exactOptional()]),
) as Record<SculptKey, z.ZodExactOptional<z.ZodNumber>>;

const buttIntimateSchema = z.strictObject({
  shape: z.enum(BUTT_SHAPES),
  upperFullness: limit("buttUpperFullness"),
  lowerFullness: limit("buttLowerFullness"),
  projection: limit("buttProjection"),
  width: limit("buttWidth"),
  hipDip: limit("buttHipDip"),
  cleftDepth: limit("buttCleftDepth"),
  lift: limit("buttLift"),
  dimples: limit("buttDimples"),
});

const breastFields = {
  shape: z.enum(BREAST_SHAPES),
  upperFullness: limit("breastUpperFullness"),
  lowerFullness: limit("breastLowerFullness"),
  spacing: limit("breastSpacing"),
  splay: limit("breastSplay"),
  projection: limit("breastProjection"),
  conicality: limit("breastConicality"),
  ptosis: limit("breastPtosis"),
  firmness: limit("breastFirmness").default(0.55),
  heightOffset: limit("breastHeightOffset"),
};

const nippleFields = {
  areolaScale: limit("nippleAreolaScale"),
  papillaScale: limit("nipplePapillaScale"),
  papillaWidth: limit("nipplePapillaWidth"),
  shape: z.enum(NIPPLE_SHAPES),
  pigmentShift: limit("nipplePigmentShift"),
  roseShift: limit("nippleRoseShift"),
  montgomery: limit("nippleMontgomery"),
  puffiness: limit("nipplePuffiness").default(DEFAULT_NIPPLE_EXTRAS.puffiness),
  borderSoftness: limit("nippleBorderSoftness").default(DEFAULT_NIPPLE_EXTRAS.borderSoftness),
  firmness: limit("nippleFirmness").default(DEFAULT_NIPPLE_EXTRAS.firmness),
  texture: limit("nippleTexture").default(DEFAULT_NIPPLE_EXTRAS.texture),
  inversion: limit("nippleInversion").default(DEFAULT_NIPPLE_EXTRAS.inversion),
};

const intimateSchema = z.strictObject({
  anatomy: z.enum(["male", "female"]),
  breasts: z.strictObject({
    ...breastFields,
    asymmetry: finite(-0.24, 0.24),
    measuredLeftShare: finite(0, 1).exactOptional(),
    left: z.strictObject(breastFields).exactOptional(),
    right: z.strictObject(breastFields).exactOptional(),
  }),
  butt: buttIntimateSchema.default(() => ({ ...DEFAULT_BUTT })),
  nipples: z.strictObject({
    ...nippleFields,
    asymmetry: limit("nippleAsymmetry").default(DEFAULT_NIPPLE_EXTRAS.asymmetry),
    left: z.strictObject(nippleFields).exactOptional(),
    right: z.strictObject(nippleFields).exactOptional(),
  }),
  penis: z.strictObject({
    flaccidLength: limit("penisFlaccidLength"),
    erectLength: limit("penisErectLength"),
    flaccidGirth: limit("penisFlaccidGirth"),
    erectGirth: limit("penisErectGirth"),
    foreskin: z.enum(["intact", "partial", "circumcised"]),
    prepuceDetail: limit("penisPrepuceDetail"),
    erectAngle: limit("penisErectAngle"),
    curveUp: limit("penisCurveUp"),
    curveSide: limit("penisCurveSide"),
    glansFlare: limit("penisGlansFlare"),
    scrotumHang: limit("penisScrotumHang"),
    leftLower: z.union([z.literal(1), z.literal(-1)]),
    pigmentShift: limit("penisPigmentShift"),
  }),
  vulva: z.strictObject({
    shape: z.enum(VULVA_SHAPES),
    majoraFullness: limit("vulvaMajoraFullness"),
    majoraSpread: limit("vulvaMajoraSpread"),
    monsFullness: limit("vulvaMonsFullness"),
    cleftLength: limit("vulvaCleftLength"),
    minora: z.enum(["tucked", "flush", "prominent"]),
    minoraScale: limit("vulvaMinoraScale"),
    minoraThickness: limit("vulvaMinoraThickness"),
    minoraRuffle: limit("vulvaMinoraRuffle"),
    minoraPeak: limit("vulvaMinoraPeak"),
    minoraFlare: limit("vulvaMinoraFlare"),
    asymmetry: limit("vulvaAsymmetry"),
    clitorisScale: limit("vulvaClitorisScale"),
    hoodCoverage: limit("vulvaHoodCoverage"),
    pigmentShift: limit("vulvaPigmentShift"),
    marginDarkening: limit("vulvaMarginDarkening"),
  }),
});

const facePointSchema = z.tuple([finite(-65, 65), finite(1495, 1650)]);
// The card can also name an ear, outside the frontal portrait crop.
const headPointSchema = z.tuple([finite(-85, 85), finite(1495, 1650)]);

const figureSpecDataSchema = z.strictObject({
  male: finite(0, 1),
  age: finite(FIGURE_RANGE.age[0], FIGURE_RANGE.age[1]),
  height: finite(FIGURE_RANGE.height[0], FIGURE_RANGE.height[1]),
  weight: finite(25, 240),
  activity: finite(0, 4),
  waist: finite(-14, 24),
  hips: finite(-12, 18),
  girths: z
    .strictObject({
      waist: finite(FIGURE_RANGE.waist[0], FIGURE_RANGE.waist[1]).exactOptional(),
      hips: finite(FIGURE_RANGE.hips[0], FIGURE_RANGE.hips[1]).exactOptional(),
      exact: z.boolean(),
    })
    .refine((g) => g.waist !== undefined || g.hips !== undefined, {
      message: "girths must state waist or hips",
    })
    .nullable(),
  breast: finite(0, FIGURE_RANGE.breast[1]),
  proportions: figureProportionsSchema,
  groups: groupsSchema,
  faceGroups: groupsSchema.exactOptional(),
  faceVariation: z
    .strictObject({
      masks: z.array(finite(0, 0xffffffff).int()).min(1).max(64),
      weight: finite(0, 1),
    })
    .exactOptional(),
  faceReference: z.partialRecord(z.enum(FACE_AXES), finite(-2.5, 2.5)).exactOptional(),
  faceCoverage: z.partialRecord(z.enum(FACE_AXES), groupsSchema).exactOptional(),
  face: faceRecordSchema,
  faceMark: headPointSchema.exactOptional(),
  faceScar: headPointSchema.exactOptional(),
  skin: z.strictObject({
    tone: finite(0, 1),
    undertone: finite(-1, 1),
    freckles: finite(0, 1),
    tint: rgbSchema.nullable(),
    freckleZones: z.enum(FRECKLE_ZONES).exactOptional(),
    moles: finite(0, 1).exactOptional(),
    sunExposure: finite(0, 1).exactOptional(),
    tanLines: z.enum(TAN_LINES).exactOptional(),
    sheen: finite(-1, 1).exactOptional(),
    grain: finite(-1, 1).exactOptional(),
    vascularity: finite(0, 1).exactOptional(),
    stretchMarks: finite(0, 1).exactOptional(),
    blemishes: finite(0, 1).exactOptional(),
    bodyHair: finite(0, 1).exactOptional(),
    cellulite: finite(0, 1).exactOptional(),
    scars: finite(0, 1).exactOptional(),
  }),
  eyes: eyesSchema,
  hair: hairSchema,
  naturalHair: rgbSchema.readonly().exactOptional(),
  beard: z.enum(["none", "stubble", "moustache", "goatee", "short", "full"]),
  cleanShaven: z.literal(true).exactOptional(),
  pubic: z.enum(PUBIC_STYLES),
  intimate: intimateSchema,
});
type FigureSpecData = z.infer<typeof figureSpecDataSchema>;

const figureFactSchema = z.strictObject({
  key: z.enum([
    "age",
    "height",
    "weight",
    "build",
    "bust",
    "skin",
    "face",
    "eyes",
    "hair",
    "grooming",
  ]),
  value: z.string().trim().min(1).max(480),
  from: z.enum(["card", "estimate", "user"]),
});

/** User-locked manual anatomical adjustments; preserved across card edits and re-analysis. */
export const figureUserOverridesSchema = z.strictObject({
  /** A null value in a patch unlocks just this feature. */
  face: z.partialRecord(z.enum(FACE_TRAITS), finite(-2.5, 2.5).nullable()).exactOptional(),
  // Palette locks are independent of cuts, grooming and portrait measurements.
  hairColour: hairSchema.pick({ root: true, tip: true }).nullable().exactOptional(),
  eyeColour: eyesSchema.nullable().exactOptional(),
  hairstyle: z.enum(HAIR_STYLES).nullable().exactOptional(),
  hair: z
    .strictObject({
      length: hairSchema.shape.length.exactOptional(),
      sides: hairSchema.shape.sides.exactOptional(),
      volume: hairSchema.shape.volume.exactOptional(),
      curl: hairSchema.shape.curl.exactOptional(),
      mess: hairSchema.shape.mess.exactOptional(),
      parting: hairSchema.shape.parting.exactOptional(),
      fringe: hairSchema.shape.fringe.exactOptional(),
      dressing: hairSchema.shape.dressing,
    })
    .exactOptional(),
  hairCondition: z.enum(HAIR_CONDITIONS).nullable().exactOptional(),
  male: finite(0, 1).exactOptional(),
  age: finite(FIGURE_RANGE.age[0], FIGURE_RANGE.age[1]).exactOptional(),
  height: finite(FIGURE_RANGE.height[0], FIGURE_RANGE.height[1]).exactOptional(),
  weight: finite(25, 240).exactOptional(),
  activity: finite(0, 4).exactOptional(),
  waistCm: finite(...FIGURE_RANGE.waist).exactOptional(),
  hipsCm: finite(...FIGURE_RANGE.hips).exactOptional(),
  waist: finite(-14, 24).exactOptional(),
  hips: finite(-12, 18).exactOptional(),
  breast: finite(0, FIGURE_RANGE.breast[1]).exactOptional(),
  proportions: z
    .strictObject({
      shoulders: finite(-2, 2).exactOptional(),
      legRatio: finite(-2, 2).exactOptional(),
      thighs: finite(-2, 2).exactOptional(),
      arms: finite(-2, 2).exactOptional(),
      glutes: finite(-2, 2).exactOptional(),
      hipBreadth: finite(-2, 2).exactOptional(),
      belly: finite(-2, 2).exactOptional(),
      underbustGirth: finite(...FIGURE_RANGE.underbustGirth)
        .nullable()
        .exactOptional(),
      bustGirth: finite(FIGURE_RANGE.bustGirth[0], FIGURE_RANGE.bustGirth[1])
        .nullable()
        .exactOptional(),
    })
    .exactOptional(),
  skin: z
    .strictObject({
      tone: finite(0, 1).exactOptional(),
      undertone: finite(-1, 1).exactOptional(),
      freckles: finite(0, 1).exactOptional(),
      freckleZones: z.enum(FRECKLE_ZONES).exactOptional(),
      moles: finite(0, 1).exactOptional(),
      sunExposure: finite(0, 1).exactOptional(),
      tanLines: z.enum(TAN_LINES).exactOptional(),
      sheen: finite(-1, 1).exactOptional(),
      grain: finite(-1, 1).exactOptional(),
      vascularity: finite(0, 1).exactOptional(),
      stretchMarks: finite(0, 1).exactOptional(),
      blemishes: finite(0, 1).exactOptional(),
      bodyHair: finite(0, 1).exactOptional(),
      cellulite: finite(0, 1).exactOptional(),
      scars: finite(0, 1).exactOptional(),
    })
    .exactOptional(),
  pubic: z.enum(PUBIC_STYLES).exactOptional(),
  beard: z.enum(["none", "stubble", "moustache", "goatee", "short", "full"]).exactOptional(),
  intimate: z
    .strictObject({
      anatomy: z.enum(["male", "female"]).exactOptional(),
      breastShape: z.enum(BREAST_SHAPES).exactOptional(),
      ...sculptFields,
      breastLeftShare: finite(0, 1).exactOptional(),
      buttShape: z.enum(BUTT_SHAPES).exactOptional(),
      nippleShape: z.enum(NIPPLE_SHAPES).exactOptional(),
      vulvaShape: z.enum(VULVA_SHAPES).exactOptional(),
      penisLeftLower: intimateSchema.shape.penis.shape.leftLower.exactOptional(),
      penisForeskin: z.enum(["intact", "partial", "circumcised"]).exactOptional(),
    })
    .exactOptional(),
});
export type FigureUserOverrides = z.infer<typeof figureUserOverridesSchema>;

export const FIGURE_PORTRAIT_COEFFICIENTS = 170;

// Deliberately narrower than the editable face. Photo analysis contributes
// pigment and grooming, never arbitrary geometry or a texture payload.
const portraitDetailsSchema = z.strictObject({
  traits: z.partialRecord(
    z.enum([
      "browHeight",
      "browArch",
      "browBalance",
      "browTail",
      "browThickness",
      "browDensity",
      "browGap",
      "hairline",
      "lipColour",
      "flush",
      "underEye",
      "lines",
      "beautyMark",
      "blemishes",
      "irisSize",
      "pupil",
      "lipContrast",
      "skinGrain",
      "sheen",
    ]),
    finite(-2.5, 2.5),
  ),
  iris: rgbSchema.exactOptional(),
  irisRim: rgbSchema.exactOptional(),
  freckles: finite(0, 1).exactOptional(),
  brow: rgbSchema.exactOptional(),
  mark: facePointSchema.exactOptional(),
  spots: z
    .array(z.tuple([finite(-65, 65), finite(1495, 1650), finite(0.35, 2.4), finite(0, 1)]))
    .max(16)
    .exactOptional(),
  beard: z.enum(["moustache", "goatee", "short", "stubble"]).exactOptional(),
});
export type PortraitDetails = z.infer<typeof portraitDetailsSchema>;

/**
 * Compact persisted representation of a locally reconstructed GNM Head v4 face
 * (no mesh buffers or pixels): 170 neutral identity coefficients
 * plus optional portrait-sampled colours and regional details.
 */
export const figurePortraitFaceSchema = z.strictObject({
  /** Neutral GNM Head v4 identity coefficients, clamped to [-2.5, 2.5]. */
  coefficients: z.array(finite(-2.5, 2.5)).length(FIGURE_PORTRAIT_COEFFICIENTS),
  /** For a joint fit, identify the original crop across rescans of group portraits. */
  primaryKey: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .exactOptional(),
  details: portraitDetailsSchema.exactOptional(),
  /** Character portrait version at reconstruction time, when known. */
  portraitVersion: z.number().int().positive().exactOptional(),
  /** Portrait-sampled skin tone and undertone, saved when skin matching was chosen. */
  skin: z
    .strictObject({
      tone: finite(0, 1),
      undertone: finite(-1, 1),
    })
    .exactOptional(),
  /** Portrait-sampled linear RGB hair root and tip colours, saved when hair matching was chosen. */
  hair: z
    .strictObject({
      root: rgbSchema,
      tip: rgbSchema,
    })
    .exactOptional(),
});
export type FigurePortraitFace = z.infer<typeof figurePortraitFaceSchema>;

/** Deterministic 16-char digest of a reconstructed face's 170 identity coefficients. */
export function portraitFaceKey(coefficients: readonly number[]): string {
  return sha256Hex(JSON.stringify(coefficients)).slice(0, 16);
}

/** One persisted subject in a character's figure profile. */
export const figureSubjectProfileSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(CAST_LIMITS.name),
  /** Per-subject appearance digest so renamed subjects in a group stay matched one-to-one. */
  appearanceKey: z.string().length(16).exactOptional(),
  /** Stable per-subject PRNG seed, decoupled from mutable character names. */
  seed: z.number().int().min(0).max(0xffffffff),
  version: z.number().int().min(1),
  /** Sparse structured LLM extraction kept so resetting user overrides reverts cleanly at 0 tokens. */
  extracted: z.lazy(() => figureExtractSubjectSchema).exactOptional(),
  spec: figureSpecDataSchema,
  facts: z.array(figureFactSchema).max(16),
  overrides: figureUserOverridesSchema.exactOptional(),
  /** Locally reconstructed 3D portrait face persisted across visits, edits, and refreshes. */
  portraitFace: figurePortraitFaceSchema.exactOptional(),
});
export type FigureSubjectProfile = z.infer<typeof figureSubjectProfileSchema>;

/** Local edits and profile rebinding must not certify a missing face or nipple reading. */
export function hasFigureExtraction({ extracted }: FigureSubjectProfile): boolean {
  return extracted !== undefined && !extracted.facePending && !extracted.nipplesPending;
}

/** Persisted per-character anatomical profile row. */
export const figureProfileSchema = z.strictObject({
  characterId: z.uuid(),
  appearanceHash: z.string().length(64),
  subjects: z.array(figureSubjectProfileSchema).max(CAST_LIMITS.sheetEntries),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int(),
});
export type FigureProfile = z.infer<typeof figureProfileSchema>;

export const figureProfileWriteSchema = figureProfileSchema.pick({
  appearanceHash: true,
  subjects: true,
});
export type FigureProfileWrite = z.infer<typeof figureProfileWriteSchema>;

/** A volume edit releases an inherited tape. A separately entered tape still wins. */
function volumeAdjustedProportions(
  proportions: FigureProportions,
  male: number,
  overrides?: FigureUserOverrides,
): FigureProportions {
  return male < 0.75 &&
    overrides?.breast !== undefined &&
    overrides.proportions?.bustGirth === undefined &&
    proportions.bustGirth !== null
    ? { ...proportions, bustGirth: null }
    : proportions;
}

/** Converts a stored subject profile directly into the runtime `FigureSpec` the 3D engine consumes. */
export function profileToFigureSpec(subject: FigureSubjectProfile, cardHair = ""): FigureSpec {
  // Recover named cuts from older cards, keeping measurements, colour and user edits.
  const { hair, male } = subject.spec;
  const shape =
    cardHair !== "" && !hair.style && !subject.overrides?.hairstyle
      ? hairShape(cardHair, male, hair.curl, hair.parting)
      : undefined;
  const resolved = shape?.style
    ? isHairAttribute(shape.style)
      ? { style: shape.style }
      : measuredHair(shape, subject.extracted?.hair, cardHair)
    : {};
  const condition = hair.condition ?? shape?.condition;
  // Profiles before version 5 recorded the inverted shape without its
  // depth. In current profiles zero is an explicit, valid slider value.
  const { intimate } = subject.spec;
  const { nipples } = intimate;
  const legacyInversion =
    subject.version < 5 && nipples.shape === "inverted" && nipples.inversion === 0;
  const shifts: FaceValues = {};
  for (const key of MEASURED_FACE_TRAITS) {
    const value = subject.overrides?.face?.[key];
    if (value != null && isFaceShift(subject.spec.face, key)) shifts[key] = value;
  }
  return {
    ...subject.spec,
    intimate: legacyInversion
      ? { ...intimate, nipples: { ...nipples, inversion: nippleShapePreset("inverted").inversion } }
      : intimate,
    ...(Object.keys(shifts).length ? { faceLocks: shifts } : {}),
    // Older saved profiles can still carry the original girth alongside a volume edit.
    proportions: volumeAdjustedProportions(
      subject.spec.proportions,
      subject.spec.male,
      subject.overrides,
    ),
    seed: subject.seed,
    hair: hairAtLength({
      ...hair,
      ...resolved,
      ...(condition ? { condition } : {}),
      ...subject.overrides?.hair,
      ...(hair.dressing ? { dressing: hair.dressing } : {}),
    }),
    facts: subject.facts,
  };
}

/* ---------- LLM Structured Extraction Schema & Clamping ---------- */

const extractedProportionsSchema = z.strictObject({
  shoulders: finite(-2, 2).exactOptional(),
  legRatio: finite(-2, 2).exactOptional(),
  thighs: finite(-2, 2).exactOptional(),
  arms: finite(-2, 2).exactOptional(),
  glutes: finite(-2, 2).exactOptional(),
  hipBreadth: finite(-2, 2).exactOptional(),
  belly: finite(-2, 2).exactOptional(),
});

const extractedGroupsSchema = z.strictObject(
  Object.fromEntries(FIGURE_GROUPS.map((g) => [g, finite(0, 1).exactOptional()])) as Record<
    FigureGroup,
    z.ZodExactOptional<z.ZodNumber>
  >,
);

const extractedSkinSchema = z.strictObject({
  tone: finite(0, 1).exactOptional(),
  undertone: finite(-1, 1).exactOptional(),
  freckles: finite(0, 1).exactOptional(),
  freckleZones: z.enum(FRECKLE_ZONES).exactOptional(),
  moles: finite(0, 1).exactOptional(),
  sunExposure: finite(0, 1).exactOptional(),
  tanLines: z.enum(TAN_LINES).exactOptional(),
  sheen: finite(-1, 1).exactOptional(),
  grain: finite(-1, 1).exactOptional(),
  vascularity: finite(0, 1).exactOptional(),
  stretchMarks: finite(0, 1).exactOptional(),
  blemishes: finite(0, 1).exactOptional(),
  bodyHair: finite(0, 1).exactOptional(),
  cellulite: finite(0, 1).exactOptional(),
  scars: finite(0, 1).exactOptional(),
  tintHex: hexSchema.exactOptional(),
});

const extractedEyesSchema = z.strictObject({
  innerHex: hexSchema.exactOptional(),
  outerHex: hexSchema.exactOptional(),
  rightInnerHex: hexSchema.exactOptional(),
  rightOuterHex: hexSchema.exactOptional(),
});

const extractedHairSchema = z.strictObject({
  style: hairSchema.shape.style,
  condition: hairSchema.shape.condition,
  diameter: dressingSchema.shape.diameter,
  oil: dressingSchema.shape.oil,
  charge: dressingSchema.shape.charge,
  lengthM: finite(0, 1.2).exactOptional(),
  sidesM: finite(0, 1.2).exactOptional(),
  curl: finite(0, 1).exactOptional(),
  volume: finite(0, 1).exactOptional(),
  mess: finite(0, 1).exactOptional(),
  tie: z.enum(["loose", "ponytail", "bun", "braid", "twintails", "braids"]).exactOptional(),
  parting: z.enum(["middle", "side", "back"]).exactOptional(),
  fringe: z.boolean().exactOptional(),
  locks: z.boolean().exactOptional(),
  rootHex: hexSchema.exactOptional(),
  tipHex: hexSchema.exactOptional(),
});

const extractedIntimateSchema = z.strictObject({
  anatomy: z.enum(["male", "female"]).exactOptional(),
  breasts: z
    .strictObject({
      shape: z.enum(BREAST_SHAPES).exactOptional(),
      upperFullness: finite(0.45, 1.42).exactOptional(),
      lowerFullness: finite(0.72, 1.48).exactOptional(),
      spacing: finite(-0.38, 0.55).exactOptional(),
      splay: finite(-0.2, 0.85).exactOptional(),
      projection: finite(0.72, 1.42).exactOptional(),
      conicality: finite(0.65, 1.45).exactOptional(),
      ptosis: finite(0.08, 1.0).exactOptional(),
      firmness: finite(0.1, 1.0).exactOptional(),
      asymmetry: finite(-0.24, 0.24).exactOptional(),
      heightOffset: finite(-0.35, 0.35).exactOptional(),
    })
    .exactOptional(),
  butt: z
    .strictObject({
      shape: z.enum(BUTT_SHAPES).exactOptional(),
      upperFullness: finite(0.45, 1.48).exactOptional(),
      lowerFullness: finite(0.55, 1.5).exactOptional(),
      projection: finite(0.55, 1.55).exactOptional(),
      width: finite(0.72, 1.38).exactOptional(),
      hipDip: finite(0, 1).exactOptional(),
      cleftDepth: finite(0.55, 1.5).exactOptional(),
      lift: finite(-0.45, 0.45).exactOptional(),
      dimples: finite(0.1, 1).exactOptional(),
    })
    .exactOptional(),
  nipples: z
    .strictObject({
      shape: z.enum(NIPPLE_SHAPES).exactOptional(),
      areolaScale: finite(0.55, 1.75).exactOptional(),
      papillaScale: finite(0.55, 1.75).exactOptional(),
      papillaWidth: finite(0.65, 1.55).exactOptional(),
      pigmentShift: finite(-1, 1).exactOptional(),
      roseShift: finite(-0.5, 1).exactOptional(),
      montgomery: finite(0.1, 1).exactOptional(),
      puffiness: finite(0, 1).exactOptional(),
      borderSoftness: finite(0.1, 1).exactOptional(),
      firmness: finite(0.1, 1).exactOptional(),
      asymmetry: finite(-0.35, 0.35).exactOptional(),
      texture: finite(0.15, 1).exactOptional(),
      inversion: finite(0, 1).exactOptional(),
    })
    .exactOptional(),
  penis: z
    .strictObject({
      flaccidLength: finite(6, 13.5).exactOptional(),
      erectLength: finite(11, 24).exactOptional(),
      flaccidGirth: finite(7, 12).exactOptional(),
      erectGirth: finite(10, 16.5).exactOptional(),
      foreskin: z.enum(["intact", "partial", "circumcised"]).exactOptional(),
      prepuceDetail: finite(0.15, 1).exactOptional(),
      erectAngle: finite(-10, 38).exactOptional(),
      curveUp: finite(-0.6, 1).exactOptional(),
      curveSide: finite(-0.7, 0.7).exactOptional(),
      glansFlare: finite(0.65, 1.35).exactOptional(),
      scrotumHang: finite(0.65, 1.45).exactOptional(),
      pigmentShift: finite(-0.6, 0.8).exactOptional(),
    })
    .exactOptional(),
  vulva: z
    .strictObject({
      shape: z.enum(VULVA_SHAPES).exactOptional(),
      majoraFullness: finite(0.62, 1.5).exactOptional(),
      majoraSpread: finite(0.55, 1.45).exactOptional(),
      monsFullness: finite(0.65, 1.5).exactOptional(),
      cleftLength: finite(0.82, 1.18).exactOptional(),
      minora: z.enum(["tucked", "flush", "prominent"]).exactOptional(),
      minoraScale: finite(0.45, 1.75).exactOptional(),
      minoraThickness: finite(0.65, 1.45).exactOptional(),
      minoraRuffle: finite(0.1, 1).exactOptional(),
      minoraPeak: finite(0.24, 0.72).exactOptional(),
      minoraFlare: finite(0.05, 1).exactOptional(),
      asymmetry: finite(-0.55, 0.55).exactOptional(),
      clitorisScale: finite(0.7, 1.45).exactOptional(),
      hoodCoverage: finite(0.25, 1).exactOptional(),
      pigmentShift: finite(-0.6, 0.9).exactOptional(),
      marginDarkening: finite(0.15, 1).exactOptional(),
    })
    .exactOptional(),
});

const figureExtractSubjectSchema = z.strictObject({
  name: z.string().trim().min(1).max(CAST_LIMITS.name),
  male: finite(0, 1).exactOptional(),
  age: finite(FIGURE_RANGE.age[0], FIGURE_RANGE.age[1]).exactOptional(),
  /** Saved card fingerprint. Set by the server after reading the unfitted age, never by the model. */
  ageSource: z.string().length(64).exactOptional(),
  /** Upgrade marker on an existing body reading. Never supplied by the model. */
  facePending: z.literal(true).exactOptional(),
  /** Upgrade marker on a pre-v5 reading so the 10-shape nipple pass runs once on visit. */
  nipplesPending: z.literal(true).exactOptional(),
  heightCm: finite(FIGURE_RANGE.height[0], FIGURE_RANGE.height[1]).exactOptional(),
  weightKg: finite(25, 240).exactOptional(),
  bmi: finite(FIGURE_RANGE.bmi[0], FIGURE_RANGE.bmi[1]).exactOptional(),
  activity: finite(0, 4).exactOptional(),
  waistCm: finite(FIGURE_RANGE.waist[0], FIGURE_RANGE.waist[1]).exactOptional(),
  hipsCm: finite(FIGURE_RANGE.hips[0], FIGURE_RANGE.hips[1]).exactOptional(),
  bustCm: finite(FIGURE_RANGE.bustGirth[0], FIGURE_RANGE.bustGirth[1]).exactOptional(),
  underbustCm: finite(...FIGURE_RANGE.underbustGirth).exactOptional(),
  waistOffsetCm: finite(-14, 24).exactOptional(),
  hipsOffsetCm: finite(-12, 18).exactOptional(),
  statedBreastMl: finite(0, FIGURE_RANGE.breast[1]).exactOptional(),
  // Older prompts also put estimates in breastMl. Keep those usable as a fallback.
  breastMl: finite(0, FIGURE_RANGE.breast[1]).exactOptional(),
  cupSize: z.string().trim().min(1).max(24).exactOptional(),
  proportions: extractedProportionsSchema.exactOptional(),
  groups: extractedGroupsSchema.exactOptional(),
  face: faceRecordSchema.exactOptional(),
  skin: extractedSkinSchema.exactOptional(),
  eyes: extractedEyesSchema.exactOptional(),
  hair: extractedHairSchema.exactOptional(),
  beard: z.enum(["none", "stubble", "moustache", "goatee", "short", "full"]).exactOptional(),
  pubic: z.enum(PUBIC_STYLES).exactOptional(),
  intimate: extractedIntimateSchema.exactOptional(),
});
export type FigureExtractSubject = z.infer<typeof figureExtractSubjectSchema>;

export const figureExtractAnswerSchema = z.strictObject({
  subjects: z.array(figureExtractSubjectSchema).max(CAST_LIMITS.sheetEntries),
});

/** A null result stops analysis. Check listed people before fitting any ages. */
export function readFigureModelAnswer(
  value: unknown,
  entries?: readonly CastSheetEntry[],
): unknown {
  // Reserve null for a positive conflict. Malformed JSON, including a
  // literal null, must follow the ordinary invalid-answer path.
  if (!isRecord(value) || !Array.isArray(value.subjects)) return undefined;
  const cast = entries?.map(({ anchor, aka }) => [anchor.name, ...aka].map(castKey));
  const raw = value.subjects;
  const subjects: Record<string, unknown>[] = [];
  let invalid = false;
  for (const subject of raw) {
    if (!isRecord(subject)) continue;
    const key = typeof subject.name === "string" ? castKey(subject.name) : "";
    let acceptMeasurements = true;
    if (cast && key && !cast.some((names) => names.includes(key))) {
      // Only a unique first name can report a conflict. Group measurements
      // still need an exact cast name or alias. Keep the one-person fallback
      // for measurements without an age.
      acceptMeasurements = cast.length === 1 && raw.length === 1;
      const matches = cast.filter((names) =>
        names.some((name) => firstNameOf(key, name) || firstNameOf(name, key)),
      );
      if (matches.length !== 1 && !(acceptMeasurements && subject.age === undefined)) continue;
    }
    const status = extractedAgeStatus(subject.age);
    if (status === "conflict") return null;
    if (!acceptMeasurements) continue;
    if (status === "invalid") invalid = true;
    subjects.push(
      typeof subject.age === "string" && subject.age !== ""
        ? { ...subject, age: readAge(subject.age).age }
        : subject,
    );
  }
  return invalid ? undefined : clampFigureExtractAnswer({ subjects });
}

const clampNum = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : undefined;
const clampEnum = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
const clampHex = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  return /^#?[0-9a-fA-F]{6}$/.test(trimmed)
    ? trimmed.startsWith("#")
      ? trimmed
      : `#${trimmed}`
    : undefined;
};
const cleanObj = (raw: Record<string, unknown>): Record<string, unknown> | undefined => {
  const entries = Object.entries(raw).filter(([, v]) => v !== undefined);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};

/**
 * Gracefully clamps and strips malformed keys/values from an LLM extraction answer
 * so one stray number or hallucinated key never discards the rest of a subject.
 */
export function clampFigureExtractAnswer(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.subjects)) return value;
  const subjects = value.subjects.flatMap((raw): Record<string, unknown>[] => {
    if (!isRecord(raw) || typeof raw.name !== "string" || raw.name.trim() === "") return [];
    const props = isRecord(raw.proportions)
      ? cleanObj({
          shoulders: clampNum(raw.proportions.shoulders, -2, 2),
          legRatio: clampNum(raw.proportions.legRatio, -2, 2),
          thighs: clampNum(raw.proportions.thighs, -2, 2),
          arms: clampNum(raw.proportions.arms, -2, 2),
          glutes: clampNum(raw.proportions.glutes, -2, 2),
          hipBreadth: clampNum(raw.proportions.hipBreadth, -2, 2),
          belly: clampNum(raw.proportions.belly, -2, 2),
        })
      : undefined;
    const rawGroups = isRecord(raw.groups) ? raw.groups : undefined;
    const groups = rawGroups
      ? cleanObj(Object.fromEntries(FIGURE_GROUPS.map((g) => [g, clampNum(rawGroups[g], 0, 1)])))
      : undefined;
    const rawFace = isRecord(raw.face) ? raw.face : undefined;
    const face = rawFace
      ? cleanObj(Object.fromEntries(FACE_TRAITS.map((t) => [t, clampNum(rawFace[t], -2.5, 2.5)])))
      : undefined;
    const skin = isRecord(raw.skin)
      ? cleanObj({
          tone: clampNum(raw.skin.tone, 0, 1),
          undertone: clampNum(raw.skin.undertone, -1, 1),
          freckles: clampNum(raw.skin.freckles, 0, 1),
          freckleZones: clampEnum(raw.skin.freckleZones, FRECKLE_ZONES),
          moles: clampNum(raw.skin.moles, 0, 1),
          sunExposure: clampNum(raw.skin.sunExposure, 0, 1),
          tanLines: clampEnum(raw.skin.tanLines, TAN_LINES),
          sheen: clampNum(raw.skin.sheen, -1, 1),
          grain: clampNum(raw.skin.grain, -1, 1),
          vascularity: clampNum(raw.skin.vascularity, 0, 1),
          stretchMarks: clampNum(raw.skin.stretchMarks, 0, 1),
          blemishes: clampNum(raw.skin.blemishes, 0, 1),
          bodyHair: clampNum(raw.skin.bodyHair, 0, 1),
          cellulite: clampNum(raw.skin.cellulite, 0, 1),
          scars: clampNum(raw.skin.scars, 0, 1),
          tintHex: clampHex(raw.skin.tintHex),
        })
      : undefined;
    const eyes = isRecord(raw.eyes)
      ? cleanObj({
          innerHex: clampHex(raw.eyes.innerHex),
          outerHex: clampHex(raw.eyes.outerHex),
          rightInnerHex: clampHex(raw.eyes.rightInnerHex),
          rightOuterHex: clampHex(raw.eyes.rightOuterHex),
        })
      : undefined;
    const hair = isRecord(raw.hair)
      ? cleanObj({
          style: clampEnum(raw.hair.style, HAIR_STYLES),
          condition: clampEnum(raw.hair.condition, HAIR_CONDITIONS),
          diameter: clampNum(
            raw.hair.diameter,
            DRESSING_LIMITS.diameter.min,
            DRESSING_LIMITS.diameter.max,
          ),
          oil: clampNum(raw.hair.oil, 0, 1),
          charge: clampNum(raw.hair.charge, 0, 1),
          lengthM: clampNum(raw.hair.lengthM, 0, 1.2),
          sidesM: clampNum(raw.hair.sidesM, 0, 1.2),
          curl: clampNum(raw.hair.curl, 0, 1),
          volume: clampNum(raw.hair.volume, 0, 1),
          mess: clampNum(raw.hair.mess, 0, 1),
          tie: clampEnum(raw.hair.tie, [
            "loose",
            "ponytail",
            "bun",
            "braid",
            "twintails",
            "braids",
          ]),
          parting: clampEnum(raw.hair.parting, ["middle", "side", "back"]),
          fringe: typeof raw.hair.fringe === "boolean" ? raw.hair.fringe : undefined,
          locks: typeof raw.hair.locks === "boolean" ? raw.hair.locks : undefined,
          rootHex: clampHex(raw.hair.rootHex),
          tipHex: clampHex(raw.hair.tipHex),
        })
      : undefined;
    const intRaw = isRecord(raw.intimate) ? raw.intimate : undefined;
    const intimate = intRaw
      ? cleanObj({
          anatomy: clampEnum(intRaw.anatomy, ["male", "female"]),
          breasts: isRecord(intRaw.breasts)
            ? cleanObj({
                shape: clampEnum(intRaw.breasts.shape, BREAST_SHAPES),
                upperFullness: clampNum(intRaw.breasts.upperFullness, 0.45, 1.42),
                lowerFullness: clampNum(intRaw.breasts.lowerFullness, 0.72, 1.48),
                spacing: clampNum(intRaw.breasts.spacing, -0.38, 0.55),
                splay: clampNum(intRaw.breasts.splay, -0.2, 0.85),
                projection: clampNum(intRaw.breasts.projection, 0.72, 1.42),
                conicality: clampNum(intRaw.breasts.conicality, 0.65, 1.45),
                ptosis: clampNum(intRaw.breasts.ptosis, 0.08, 1.0),
                firmness: clampNum(intRaw.breasts.firmness, 0.1, 1.0),
                asymmetry: clampNum(intRaw.breasts.asymmetry, -0.24, 0.24),
                heightOffset: clampNum(intRaw.breasts.heightOffset, -0.35, 0.35),
              })
            : undefined,
          butt: isRecord(intRaw.butt)
            ? cleanObj({
                shape: clampEnum(intRaw.butt.shape, BUTT_SHAPES),
                upperFullness: clampNum(intRaw.butt.upperFullness, 0.45, 1.48),
                lowerFullness: clampNum(intRaw.butt.lowerFullness, 0.55, 1.5),
                projection: clampNum(intRaw.butt.projection, 0.55, 1.55),
                width: clampNum(intRaw.butt.width, 0.72, 1.38),
                hipDip: clampNum(intRaw.butt.hipDip, 0, 1),
                cleftDepth: clampNum(intRaw.butt.cleftDepth, 0.55, 1.5),
                lift: clampNum(intRaw.butt.lift, -0.45, 0.45),
                dimples: clampNum(intRaw.butt.dimples, 0.1, 1),
              })
            : undefined,
          nipples: isRecord(intRaw.nipples)
            ? cleanObj({
                shape: clampEnum(intRaw.nipples.shape, NIPPLE_SHAPES),
                areolaScale: clampNum(intRaw.nipples.areolaScale, 0.55, 1.75),
                papillaScale: clampNum(intRaw.nipples.papillaScale, 0.55, 1.75),
                papillaWidth: clampNum(intRaw.nipples.papillaWidth, 0.65, 1.55),
                pigmentShift: clampNum(intRaw.nipples.pigmentShift, -1, 1),
                roseShift: clampNum(intRaw.nipples.roseShift, -0.5, 1),
                montgomery: clampNum(intRaw.nipples.montgomery, 0.1, 1),
                puffiness: clampNum(intRaw.nipples.puffiness, 0, 1),
                borderSoftness: clampNum(intRaw.nipples.borderSoftness, 0.1, 1),
                firmness: clampNum(intRaw.nipples.firmness, 0.1, 1),
                asymmetry: clampNum(intRaw.nipples.asymmetry, -0.35, 0.35),
                texture: clampNum(intRaw.nipples.texture, 0.15, 1),
                inversion: clampNum(intRaw.nipples.inversion, 0, 1),
              })
            : undefined,
          penis: isRecord(intRaw.penis)
            ? cleanObj({
                flaccidLength: clampNum(intRaw.penis.flaccidLength, 6, 13.5),
                erectLength: clampNum(intRaw.penis.erectLength, 11, 24),
                flaccidGirth: clampNum(intRaw.penis.flaccidGirth, 7, 12),
                erectGirth: clampNum(intRaw.penis.erectGirth, 10, 16.5),
                foreskin: clampEnum(intRaw.penis.foreskin, ["intact", "partial", "circumcised"]),
                prepuceDetail: clampNum(intRaw.penis.prepuceDetail, 0.15, 1),
                erectAngle: clampNum(intRaw.penis.erectAngle, -10, 38),
                curveUp: clampNum(intRaw.penis.curveUp, -0.6, 1),
                curveSide: clampNum(intRaw.penis.curveSide, -0.7, 0.7),
                glansFlare: clampNum(intRaw.penis.glansFlare, 0.65, 1.35),
                scrotumHang: clampNum(intRaw.penis.scrotumHang, 0.65, 1.45),
                pigmentShift: clampNum(intRaw.penis.pigmentShift, -0.6, 0.8),
              })
            : undefined,
          vulva: isRecord(intRaw.vulva)
            ? cleanObj({
                shape: clampEnum(intRaw.vulva.shape, VULVA_SHAPES),
                majoraFullness: clampNum(intRaw.vulva.majoraFullness, 0.62, 1.5),
                majoraSpread: clampNum(intRaw.vulva.majoraSpread, 0.55, 1.45),
                monsFullness: clampNum(intRaw.vulva.monsFullness, 0.65, 1.5),
                cleftLength: clampNum(intRaw.vulva.cleftLength, 0.82, 1.18),
                minora: clampEnum(intRaw.vulva.minora, ["tucked", "flush", "prominent"]),
                minoraScale: clampNum(intRaw.vulva.minoraScale, 0.45, 1.75),
                minoraThickness: clampNum(intRaw.vulva.minoraThickness, 0.65, 1.45),
                minoraRuffle: clampNum(intRaw.vulva.minoraRuffle, 0.1, 1),
                minoraPeak: clampNum(intRaw.vulva.minoraPeak, 0.24, 0.72),
                minoraFlare: clampNum(intRaw.vulva.minoraFlare, 0.05, 1),
                asymmetry: clampNum(intRaw.vulva.asymmetry, -0.55, 0.55),
                clitorisScale: clampNum(intRaw.vulva.clitorisScale, 0.7, 1.45),
                hoodCoverage: clampNum(intRaw.vulva.hoodCoverage, 0.25, 1),
                pigmentShift: clampNum(intRaw.vulva.pigmentShift, -0.6, 0.9),
                marginDarkening: clampNum(intRaw.vulva.marginDarkening, 0.15, 1),
              })
            : undefined,
        })
      : undefined;
    const cupSize =
      typeof raw.cupSize === "string" && raw.cupSize.trim() !== ""
        ? raw.cupSize.trim().slice(0, 24)
        : undefined;
    const item = cleanObj({
      name: raw.name.trim().slice(0, CAST_LIMITS.name),
      male: clampNum(raw.male, 0, 1),
      age: clampNum(raw.age, FIGURE_RANGE.age[0], FIGURE_RANGE.age[1]),
      heightCm: clampNum(raw.heightCm, FIGURE_RANGE.height[0], FIGURE_RANGE.height[1]),
      weightKg: clampNum(raw.weightKg, 25, 240),
      bmi: clampNum(raw.bmi, FIGURE_RANGE.bmi[0], FIGURE_RANGE.bmi[1]),
      activity: clampNum(raw.activity, 0, 4),
      waistCm: clampNum(raw.waistCm, FIGURE_RANGE.waist[0], FIGURE_RANGE.waist[1]),
      hipsCm: clampNum(raw.hipsCm, FIGURE_RANGE.hips[0], FIGURE_RANGE.hips[1]),
      bustCm: clampNum(raw.bustCm, FIGURE_RANGE.bustGirth[0], FIGURE_RANGE.bustGirth[1]),
      underbustCm: clampNum(raw.underbustCm, ...FIGURE_RANGE.underbustGirth),
      waistOffsetCm: clampNum(raw.waistOffsetCm, -14, 24),
      hipsOffsetCm: clampNum(raw.hipsOffsetCm, -12, 18),
      statedBreastMl: clampNum(raw.statedBreastMl, 0, FIGURE_RANGE.breast[1]),
      breastMl: clampNum(raw.breastMl, 0, FIGURE_RANGE.breast[1]),
      cupSize,
      proportions: props,
      groups,
      face,
      skin,
      eyes,
      hair,
      beard: clampEnum(raw.beard, ["none", "stubble", "moustache", "goatee", "short", "full"]),
      pubic: clampEnum(raw.pubic, PUBIC_STYLES),
      intimate,
    });
    return item === undefined ? [] : [item];
  });
  return { subjects };
}

/* ---------- Deterministic Profile Resolution & User Override Merging ---------- */

function upsertFact(
  facts: FigureFact[],
  key: FigureFact["key"],
  value: string,
  from: FigureFact["from"],
): void {
  const idx = facts.findIndex((f) => f.key === key);
  if (idx >= 0) facts[idx] = { key, value, from };
  else facts.push({ key, value, from });
}

/** Merges two sparse user-override objects; explicit `undefined` clears nothing. */
export function mergeUserOverrides(
  base: FigureUserOverrides | undefined,
  patch: FigureUserOverrides,
): FigureUserOverrides {
  const cleanSub = <T extends Record<string, unknown>>(
    a: T | undefined,
    b: T | undefined,
  ): T | undefined => {
    if (a === undefined && b === undefined) return undefined;
    const merged = { ...a, ...b };
    return Object.keys(merged).length === 0 ? undefined : (merged as T);
  };
  const face = cleanSub(base?.face, patch.face);
  const proportions = cleanSub(base?.proportions, patch.proportions);
  // A new cut replaces the previous custom styling. Only the adjustments
  // made to this cut in the same submission go on top of it.
  const hair = cleanSub(patch.hairstyle === undefined ? base?.hair : undefined, patch.hair);
  // A dressing is submitted as a whole so undo can remove individual strokes.
  if (hair?.dressing) {
    hair.dressing = compactDressing(hair.dressing);
    if (!Object.keys(hair.dressing).length) delete hair.dressing;
  }
  const skin = cleanSub(base?.skin, patch.skin);
  const intimate = cleanSub(base?.intimate, patch.intimate);
  if (
    intimate &&
    patch.intimate?.nippleShape !== undefined &&
    patch.intimate.nippleInversion === undefined
  ) {
    delete intimate.nippleInversion;
  }
  const out: FigureUserOverrides = {
    ...base,
    ...patch,
    ...(proportions === undefined ? {} : { proportions }),
    ...(hair === undefined ? {} : { hair }),
    ...(skin === undefined ? {} : { skin }),
    ...(intimate === undefined ? {} : { intimate }),
  };
  if (!hair || !Object.keys(hair).length) delete out.hair;
  if (proportions?.underbustGirth === null) {
    delete proportions.underbustGirth;
    if (!Object.keys(proportions).length) delete out.proportions;
  }
  if (face) {
    for (const key of FACE_TRAITS) if (face[key] === null) delete face[key];
    out.face = face;
  }
  if (!out.face || Object.keys(out.face).length === 0) delete out.face;
  if (out.hairColour === null) delete out.hairColour;
  if (out.eyeColour === null) delete out.eyeColour;
  if (out.hairstyle === null) delete out.hairstyle;
  if (out.hairCondition === null) delete out.hairCondition;
  return figureUserOverridesSchema.parse(out);
}

function describeSkin(skin: FigureSpecData["skin"]): string {
  if (skin.tint !== null) {
    const [r, g, b] = skin.tint.map(toSrgb) as [number, number, number];
    const tintName =
      b > r + 0.12 && b > g + 0.08
        ? "Blue-tinted"
        : g > r + 0.1 && g > b + 0.08
          ? "Green-tinted"
          : r > g + 0.15 && r > b + 0.15
            ? "Red-tinted"
            : r > g + 0.06 && b > g + 0.06
              ? "Violet-tinted"
              : "Tinted";
    return skin.freckles >= 0.25 ? `${tintName}, freckled` : tintName;
  }
  const tone =
    skin.tone < 0.14
      ? "Very fair"
      : skin.tone < 0.28
        ? "Fair"
        : skin.tone < 0.44
          ? "Light-medium"
          : skin.tone < 0.62
            ? "Medium"
            : skin.tone < 0.78
              ? "Deep brown"
              : "Very deep";
  const undertone =
    skin.undertone > 0.2 ? ", warm undertone" : skin.undertone < -0.2 ? ", cool undertone" : "";
  const freckles =
    skin.freckles >= 0.75 ? ", freckled" : skin.freckles >= 0.25 ? ", lightly freckled" : "";
  const extras: string[] = [];
  if (skin.tanLines && skin.tanLines !== "none") {
    extras.push(
      skin.tanLines === "bikini"
        ? "bikini tan lines"
        : skin.tanLines === "onePiece"
          ? "one-piece tan lines"
          : skin.tanLines === "shorts"
            ? "shorts tan lines"
            : "farmer's tan",
    );
  }
  if ((skin.stretchMarks ?? 0) >= 0.4) extras.push("stretch marks");
  if ((skin.scars ?? 0) >= 0.35) extras.push("body scars");
  return `${tone}${undertone}${freckles}${extras.length ? `, ${extras.join(", ")}` : ""}`;
}

function describeHair(hair: FigureSpecData["hair"]): string {
  if (hair.length <= 0) return "Bald";
  const length =
    hair.length < 0.08
      ? "Short"
      : hair.length < 0.2
        ? "Chin-length"
        : hair.length < 0.38
          ? "Shoulder-length"
          : hair.length < 0.65
            ? "Long"
            : "Very long";
  const texture = hair.locks
    ? "locs"
    : hair.curl >= 0.72
      ? "coily"
      : hair.curl >= 0.42
        ? "curly"
        : hair.curl >= 0.18
          ? "wavy"
          : "straight";
  const color = hairPigment(hair);
  if (hair.style) return `${hair.style}, ${color}`;
  const tie =
    hair.tie === "loose"
      ? ""
      : hair.tie === "ponytail"
        ? ", ponytail"
        : hair.tie === "bun"
          ? ", bun"
          : hair.tie === "braid"
            ? ", braid"
            : hair.tie === "twintails"
              ? ", twintails"
              : ", braids";
  return `${length} ${texture} ${color} hair${tie}`;
}

function clampFaceRecord(
  face: Partial<Record<FaceTrait, number>>,
): Partial<Record<FaceTrait, number>> {
  const out: Partial<Record<FaceTrait, number>> = {};
  for (const trait of FACE_TRAITS) {
    const val = face[trait];
    if (val !== undefined && Number.isFinite(val)) out[trait] = clamp(val, -2.5, 2.5);
  }
  return out;
}

/** Applies user overrides onto a resolved spec + facts, marking overridden facts as `"user"`. */
function applyUserOverrides(
  spec: FigureSpecData,
  facts: readonly FigureFact[],
  overrides: FigureUserOverrides | undefined,
  seed = 0,
  portrait = false,
  extractedNipples?: NonNullable<FigureExtractSubject["intimate"]>["nipples"],
): { spec: FigureSpecData; facts: FigureFact[] } {
  if (overrides === undefined) return { spec, facts: [...facts] };
  const nextFacts = facts.map((f) => ({ ...f }));
  const height = overrides.height ?? spec.height;
  const rawWeight = overrides.weight ?? spec.weight;
  const { weight, clamped: weightWasClamped } = boundWeightForHeight(rawWeight, height);
  const male = overrides.male ?? spec.male;
  const age = overrides.age ?? spec.age;
  const activity = overrides.activity ?? spec.activity;
  const waist = overrides.waist ?? spec.waist;
  const hips = overrides.hips ?? spec.hips;
  const breast = male >= 0.75 ? 0 : (overrides.breast ?? spec.breast);
  const { underbustGirth, ...regional } = overrides.proportions ?? {};
  const proportions = volumeAdjustedProportions(
    { ...spec.proportions, ...regional, ...(underbustGirth == null ? {} : { underbustGirth }) },
    male,
    overrides,
  );
  const skin = {
    ...spec.skin,
    ...overrides.skin,
  };
  const pubic = overrides.pubic ?? spec.pubic;
  const beard = overrides.beard ?? spec.beard;
  const nextBreastShape = overrides.intimate?.breastShape;
  const breastBase =
    nextBreastShape !== undefined && nextBreastShape !== spec.intimate.breasts.shape
      ? {
          ...spec.intimate.breasts,
          ...breastShapePreset(nextBreastShape),
          asymmetry:
            spec.intimate.breasts.measuredLeftShare === undefined
              ? breastShapeAsymmetry(nextBreastShape, seed)
              : spec.intimate.breasts.asymmetry,
          shape: nextBreastShape,
        }
      : spec.intimate.breasts;
  const edits = overrides.intimate;
  const breastEdits = sculptValues("breasts", edits);
  const breasts = { ...breastBase, ...breastEdits };
  if (nextBreastShape !== undefined) {
    delete breasts.left;
    delete breasts.right;
  } else {
    if (breasts.left) breasts.left = { ...breasts.left, ...breastEdits };
    if (breasts.right) breasts.right = { ...breasts.right, ...breastEdits };
  }
  const share = edits?.breastLeftShare;
  if (share !== undefined) Object.assign(breasts, breastSplit(share, 1 - share));
  const nextVulvaShape = overrides.intimate?.vulvaShape;
  const vulvaBase =
    nextVulvaShape !== undefined && nextVulvaShape !== spec.intimate.vulva.shape
      ? {
          ...spec.intimate.vulva,
          ...vulvaShapePreset(nextVulvaShape),
          asymmetry: vulvaShapeAsymmetry(nextVulvaShape, seed),
          shape: nextVulvaShape,
        }
      : spec.intimate.vulva;
  const nextNippleShape = overrides.intimate?.nippleShape;
  const nippleBase = (() => {
    if (nextNippleShape === undefined || nextNippleShape === spec.intimate.nipples.shape) {
      return spec.intimate.nipples;
    }
    const nextNipplePreset = nippleShapePreset(nextNippleShape);
    const preservedExtractedNipples =
      extractedNipples === undefined
        ? undefined
        : {
            ...extractedNipples,
            ...(nextNippleShape !== "inverted"
              ? { inversion: 0 }
              : extractedNipples.inversion === undefined || extractedNipples.inversion <= 0.05
                ? {
                    inversion:
                      spec.intimate.nipples.inversion > 0.05
                        ? spec.intimate.nipples.inversion
                        : nextNipplePreset.inversion,
                  }
                : {}),
          };
    return {
      ...spec.intimate.nipples,
      ...nextNipplePreset,
      // Retain explicitly extracted nipple dimensions and traits when only nippleShape is overridden.
      ...(preservedExtractedNipples ?? {}),
      shape: nextNippleShape,
    };
  })();
  const { asymmetry, ...nippleEdits } = sculptValues("nipples", edits);
  // A different preset replaces the old shape's fullness. Explicit slider
  // values still win, and a change of shape never alters measured sizes.
  const nipples = {
    ...nippleBase,
    ...(nextNippleShape !== undefined &&
    nextNippleShape !== extractedNipples?.shape &&
    extractedNipples?.puffiness !== undefined
      ? { puffiness: nippleShapePreset(nextNippleShape).puffiness }
      : {}),
    ...nippleEdits,
    asymmetry: asymmetry ?? nippleBase.asymmetry,
  };
  if (nextNippleShape !== undefined) {
    delete nipples.left;
    delete nipples.right;
  } else {
    if (nipples.left) nipples.left = { ...nipples.left, ...nippleEdits };
    if (nipples.right) nipples.right = { ...nipples.right, ...nippleEdits };
  }
  const penis = { ...spec.intimate.penis, ...sculptValues("penis", edits) };
  penis.flaccidLength = Math.min(penis.flaccidLength, penis.erectLength);
  penis.flaccidGirth = Math.min(penis.flaccidGirth, penis.erectGirth);
  const intimate: FigureIntimate = {
    anatomy: edits?.anatomy ?? spec.intimate.anatomy,
    breasts,
    nipples,
    butt: { ...spec.intimate.butt, ...sculptValues("butt", edits) },
    penis: {
      ...penis,
      foreskin: edits?.penisForeskin ?? penis.foreskin,
      leftLower: edits?.penisLeftLower ?? penis.leftLower,
    },
    vulva: { ...vulvaBase, ...sculptValues("vulva", edits) },
  };
  const face = { ...spec.face };
  for (const key of FACE_TRAITS) {
    const value = overrides.face?.[key];
    // The viewer applies shifts once, after sampling or registering the head.
    if (value != null && !isFaceShift(spec.face, key, portrait)) face[key] = value;
  }
  if (overrides.face) upsertFact(nextFacts, "face", "Custom features", "user");
  if (overrides.age !== undefined) upsertFact(nextFacts, "age", String(Math.round(age)), "user");
  if (overrides.height !== undefined)
    upsertFact(nextFacts, "height", `${Math.round(height)} cm`, "user");
  if (overrides.weight !== undefined) {
    upsertFact(nextFacts, "weight", `${weight} kg`, weightWasClamped ? "estimate" : "user");
  } else if (weightWasClamped) {
    upsertFact(nextFacts, "weight", `${weight} kg`, "estimate");
  }
  if ((overrides.breast !== undefined || share !== undefined) && male < 0.75) {
    upsertFact(
      nextFacts,
      "bust",
      breast <= 0 ? "Flat" : breastVolumeLabel(breast, breasts, 3),
      "user",
    );
  }
  if (overrides.skin !== undefined) {
    upsertFact(nextFacts, "skin", describeSkin(skin), "user");
  }
  const eyes = overrides.eyeColour
    ? eyePair(overrides.eyeColour, overrides.eyeColour.right)
    : spec.eyes;
  if (overrides.eyeColour) upsertFact(nextFacts, "eyes", describeEyes(eyes), "user");
  const hair = hairAtLength({
    ...spec.hair,
    ...overrides.hairColour,
    ...(overrides.hairstyle ? { style: overrides.hairstyle, ...cutFor(overrides.hairstyle) } : {}),
    ...(overrides.hairCondition ? { condition: overrides.hairCondition } : {}),
    ...overrides.hair,
    ...(overrides.hair?.dressing
      ? { dressing: { ...spec.hair.dressing, ...overrides.hair.dressing } }
      : {}),
  });
  if (
    overrides.hairColour ||
    overrides.hairstyle != null ||
    overrides.hairCondition != null ||
    overrides.hair
  ) {
    const cut = hair.length === 0 ? "Shaved" : describeHair(hair);
    upsertFact(
      nextFacts,
      "hair",
      hair.condition && hair.condition !== "Dry" ? `${cut}, ${hair.condition.toLowerCase()}` : cut,
      "user",
    );
  }
  if (overrides.pubic !== undefined) upsertFact(nextFacts, "grooming", PUBIC_LABELS[pubic], "user");
  return {
    spec: {
      ...spec,
      male,
      age,
      height,
      weight,
      activity,
      waist,
      hips,
      face,
      breast,
      proportions,
      skin,
      hair,
      ...(overrides.hairColour ? { naturalHair: spec.hair.root } : {}),
      eyes,
      pubic,
      beard,
      intimate,
    },
    facts: nextFacts,
  };
}

function measuredHair(
  base: HairShape,
  values: FigureExtractSubject["hair"],
  cardHair: string,
): HairShape {
  if (!values) return base;
  const { style, condition, diameter, oil, charge } = values;
  // A part is not a haircut. A named cut can refine a compressed entry,
  // but its typical dimensions never supersede measurements on the card.
  const measured = hairLengths(cardHair);
  let shape = base;
  if (style && style !== base.style) {
    const defaults = cutFor(style);
    if (isHairAttribute(style)) {
      shape = { ...base, style: base.style ?? style, parting: defaults.parting ?? base.parting };
    } else if (!base.style?.toLowerCase().endsWith(` ${style.toLowerCase()}`)) {
      shape = { ...base, ...defaults, style };
    }
  }
  const cut = shape.style && cutFor(shape.style);
  const tie = isMultiBraid(shape.style)
    ? "loose"
    : cut && cut.tie !== "loose" && shape.tie !== "loose"
      ? shape.tie
      : (values.tie ?? shape.tie);
  const locks = cut?.locks || (values.locks ?? shape.locks);
  const length = wornLength(
    values.lengthM ?? measured.length ?? shape.length,
    tie,
    shape.style,
    locks,
  );
  // A short crop's inferred taper isn't a request for an undercut when
  // the reading supplies a longer length or enough hair for a tie.
  const trimmed = shape.style && !isHairAttribute(shape.style) && cut && cut.sides < cut.length;
  const sides =
    values.sidesM ??
    measured.sides ??
    (trimmed
      ? shape.sides
      : hasTrimmedSides(cardHair)
        ? base.sides
        : length >= FALL_LENGTH || shape.sides === shape.length
          ? length
          : shape.sides);
  const dressing = {
    ...shape.dressing,
    ...(diameter === undefined ? {} : { diameter }),
    ...(oil === undefined ? {} : { oil }),
    ...(charge === undefined ? {} : { charge }),
  };
  return hairAtLength({
    ...shape,
    ...(condition ? { condition } : {}),
    ...(Object.keys(dressing).length ? { dressing } : {}),
    length,
    sides: Math.min(sides, length),
    curl: values.curl ?? shape.curl,
    volume: values.volume ?? shape.volume,
    mess: values.mess ?? shape.mess,
    tie,
    parting: values.parting ?? shape.parting,
    fringe: values.fringe ?? shape.fringe,
    locks,
  });
}

/**
 * Resolves one subject's canonical persisted `FigureSubjectProfile` deterministically:
 * 1. Preserves `prior.seed` across card edits and renames (or uses `newSeed` / deterministic `figureSeed`).
 * 2. Resolves local and extracted measurements together before deriving shape.
 * 3. Overlays the remaining structured traits when present.
 * 4. Re-applies `overrides` (defaulting to `prior?.overrides`) so user edits stay locked.
 */
export function resolveFigureSubject(input: {
  entry: CastSheetEntry;
  appearance?: string | undefined;
  extracted?: FigureExtractSubject | undefined;
  /** Reusing an extraction from a matching sheet under a previous prompt. */
  legacyExtraction?: boolean;
  /** Reusing a pre-v13 extraction whose coarse 3-value pubic bucket may need specific-style promotion. */
  legacyPubicExtraction?: boolean;
  prior?: FigureSubjectProfile | undefined;
  /** User-locked overrides (`undefined` preserves `prior.overrides`; `null` explicitly clears overrides). */
  overrides?: FigureUserOverrides | null | undefined;
  /** Persisted portrait face (`undefined` preserves `prior.portraitFace`; `null` explicitly clears it). */
  portraitFace?: FigurePortraitFace | null | undefined;
  newSeed?: (() => number) | undefined;
}): FigureSubjectProfile {
  const { entry, prior } = input;
  let extracted =
    input.legacyExtraction && input.extracted
      ? restoreClippedMeasurements(entry.anchor, input.extracted)
      : input.extracted;
  const seed = (prior?.seed ?? input.newSeed?.() ?? figureSeed(entry.anchor.name)) >>> 0;
  const effectiveOverrides =
    input.overrides === null ? undefined : (input.overrides ?? prior?.overrides);
  const retained =
    prior?.overrides?.face && effectiveOverrides?.face
      ? MEASURED_FACE_TRAITS.filter(
          (key) => prior.overrides?.face?.[key] != null && effectiveOverrides.face?.[key] != null,
        ).map((key) => ({ key, value: prior.spec.face[key] }))
      : [];
  const base = readFigure(entry, seed, extracted, input.appearance, effectiveOverrides, retained);
  const { seed: _s, facts: baseFacts, ...baseData } = base;
  const facts: FigureFact[] = baseFacts.map((f) => ({ ...f }));
  let spec: FigureSpecData = {
    ...baseData,
    proportions: { ...DEFAULT_PROPORTIONS, ...baseData.proportions },
    groups: { ...baseData.groups },
    face: clampFaceRecord(baseData.face),
    skin: {
      ...baseData.skin,
      tone: baseData.skin.tone,
      undertone: baseData.skin.undertone,
      freckles: baseData.skin.freckles,
      tint: baseData.skin.tint === null ? null : toRgb(baseData.skin.tint),
    },
    eyes: eyePair(baseData.eyes, baseData.eyes.right),
    hair: { ...baseData.hair, root: toRgb(baseData.hair.root), tip: toRgb(baseData.hair.tip) },
    intimate: {
      anatomy: baseData.intimate.anatomy,
      breasts: { ...baseData.intimate.breasts },
      butt: { ...baseData.intimate.butt },
      nipples: { ...baseData.intimate.nipples },
      penis: { ...baseData.intimate.penis },
      vulva: { ...baseData.intimate.vulva },
    },
  };

  if (extracted !== undefined) {
    const skinTint =
      extracted.skin?.tintHex !== undefined
        ? (hexToLinearRgb(extracted.skin.tintHex) ?? spec.skin.tint)
        : spec.skin.tint;
    const denialText = bodySkinDenialSource(entry.anchor, input.appearance ?? "");
    const keepZero = (
      trait:
        | "moles"
        | "stretchMarks"
        | "blemishes"
        | "bodyHair"
        | "cellulite"
        | "scars"
        | "vascularity",
      extractedVal: number | undefined,
      localVal: number | undefined,
    ): number | undefined => {
      if (
        extractedVal !== undefined &&
        extractedVal > 0 &&
        localVal === 0 &&
        deniesSkinTrait(denialText, trait)
      ) {
        return 0;
      }
      return extractedVal ?? localVal;
    };
    const nextFreckleZones = extracted.skin?.freckleZones ?? spec.skin.freckleZones;
    const nextMoles = keepZero("moles", extracted.skin?.moles, spec.skin.moles);
    const nextSunExposure = extracted.skin?.sunExposure ?? spec.skin.sunExposure;
    const extractedTan = extracted.skin?.tanLines;
    const nextTanLines =
      extractedTan && extractedTan !== "none" && deniesTanLines(denialText, extractedTan)
        ? (spec.skin.tanLines ?? "none")
        : spec.skin.tanLines === "none" && deniesTanLines(denialText)
          ? "none"
          : (extractedTan ?? spec.skin.tanLines);
    const nextSheen = extracted.skin?.sheen ?? spec.skin.sheen;
    const nextGrain = extracted.skin?.grain ?? spec.skin.grain;
    const nextVascularity = keepZero(
      "vascularity",
      extracted.skin?.vascularity,
      spec.skin.vascularity,
    );
    const nextStretchMarks = keepZero(
      "stretchMarks",
      extracted.skin?.stretchMarks,
      spec.skin.stretchMarks,
    );
    const nextBlemishes = keepZero("blemishes", extracted.skin?.blemishes, spec.skin.blemishes);
    const nextBodyHair = keepZero("bodyHair", extracted.skin?.bodyHair, spec.skin.bodyHair);
    const nextCellulite = keepZero("cellulite", extracted.skin?.cellulite, spec.skin.cellulite);
    const nextScars = keepZero("scars", extracted.skin?.scars, spec.skin.scars);
    const skin: FigureSpecData["skin"] = {
      tone: extracted.skin?.tone ?? spec.skin.tone,
      undertone: extracted.skin?.undertone ?? spec.skin.undertone,
      freckles:
        extracted.skin?.freckles &&
        spec.skin.freckles === 0 &&
        deniesFreckles(`${entry.anchor.face}. ${entry.anchor.skin}. ${input.appearance ?? ""}`)
          ? 0
          : (extracted.skin?.freckles ?? spec.skin.freckles),
      tint: skinTint,
      ...(nextFreckleZones === undefined ? {} : { freckleZones: nextFreckleZones }),
      ...(nextMoles === undefined ? {} : { moles: nextMoles }),
      ...(nextSunExposure === undefined ? {} : { sunExposure: nextSunExposure }),
      ...(nextTanLines === undefined ? {} : { tanLines: nextTanLines }),
      ...(nextSheen === undefined ? {} : { sheen: nextSheen }),
      ...(nextGrain === undefined ? {} : { grain: nextGrain }),
      ...(nextVascularity === undefined ? {} : { vascularity: nextVascularity }),
      ...(nextStretchMarks === undefined ? {} : { stretchMarks: nextStretchMarks }),
      ...(nextBlemishes === undefined ? {} : { blemishes: nextBlemishes }),
      ...(nextBodyHair === undefined ? {} : { bodyHair: nextBodyHair }),
      ...(nextCellulite === undefined ? {} : { cellulite: nextCellulite }),
      ...(nextScars === undefined ? {} : { scars: nextScars }),
    };
    if (extracted.skin !== undefined) {
      const skinFact = facts.find((f) => f.key === "skin");
      const skinChanged =
        Math.abs(skin.tone - spec.skin.tone) > 0.12 ||
        Math.abs(skin.undertone - spec.skin.undertone) > 0.35 ||
        Math.abs(skin.freckles - spec.skin.freckles) > 0.25 ||
        skin.tanLines !== spec.skin.tanLines ||
        Math.abs((skin.stretchMarks ?? 0) - (spec.skin.stretchMarks ?? 0)) > 0.25 ||
        Math.abs((skin.scars ?? 0) - (spec.skin.scars ?? 0)) > 0.25 ||
        (skin.tint !== null) !== (spec.skin.tint !== null) ||
        (skin.tint !== null &&
          spec.skin.tint !== null &&
          (srgbDist(skin.tint, spec.skin.tint) > 0.18 ||
            describeSkin(skin) !== describeSkin(spec.skin)));
      if (skinFact === undefined || skinFact.from === "estimate" || skinChanged) {
        upsertFact(facts, "skin", describeSkin(skin), "card");
      }
    }

    const colour = (hex?: string) => (hex === undefined ? undefined : hexToLinearRgb(hex));
    const inner = colour(extracted.eyes?.innerHex);
    const outer = colour(extracted.eyes?.outerHex);
    const rightInner = colour(extracted.eyes?.rightInnerHex);
    const rightOuter = colour(extracted.eyes?.rightOuterHex);
    // Previous readings contain only one iris. In that case preserve
    // both sides of an explicitly two-coloured pair from the card.
    const eyes =
      spec.eyes.right && !rightInner && !rightOuter
        ? spec.eyes
        : eyePair(
            { inner: inner ?? spec.eyes.inner, outer: outer ?? inner ?? spec.eyes.outer },
            rightInner || rightOuter
              ? {
                  inner: rightInner ?? spec.eyes.right?.inner ?? inner ?? spec.eyes.inner,
                  outer:
                    rightOuter ?? rightInner ?? spec.eyes.right?.outer ?? outer ?? spec.eyes.outer,
                }
              : undefined,
          );
    if (extracted.eyes !== undefined) {
      const eyeFact = facts.find((f) => f.key === "eyes");
      if (
        !eyeFact ||
        eyeFact.from === "estimate" ||
        describeEyes(eyes) !== describeEyes(spec.eyes)
      ) {
        upsertFact(facts, "eyes", describeEyes(eyes), "card");
      }
    }

    const hairRoot = colour(extracted.hair?.rootHex);
    const hairTip = colour(extracted.hair?.tipHex);
    const gradient = srgbDist(spec.hair.root, spec.hair.tip) > 0.01;
    const hairFact = facts.find((f) => f.key === "hair");
    const hair = {
      ...measuredHair(spec.hair, extracted.hair, hairFact?.value ?? ""),
      root: hairRoot ?? spec.hair.root,
      tip: hairTip ?? (gradient ? spec.hair.tip : (hairRoot ?? spec.hair.tip)),
    };
    if (extracted.hair !== undefined) {
      const hairChanged =
        hair.length <= 0 !== spec.hair.length <= 0 ||
        Math.abs(hair.length - spec.hair.length) > 0.12 ||
        hair.style !== spec.hair.style ||
        hair.condition !== spec.hair.condition ||
        hair.tie !== spec.hair.tie ||
        hair.locks !== spec.hair.locks ||
        Math.abs(hair.curl - spec.hair.curl) > 0.35 ||
        srgbDist(hair.root, spec.hair.root) > 0.18 ||
        hairPigment(hair) !== hairPigment(spec.hair);
      if (hairFact === undefined || hairFact.from === "estimate" || hairChanged) {
        upsertFact(facts, "hair", describeHair(hair), "card");
      }
    }

    // Pre-v13 prompts only supported three pubic buckets ("none", "trimmed", "natural").
    // Promote ONLY when explicitly reusing a legacy extraction (never a fresh current-prompt
    // extraction that merely shares an older `prior` for seed/override identity).
    const localGroomingCard = facts.find((f) => f.key === "grooming")?.from === "card";
    const legacyPubicPromoted =
      (input.legacyPubicExtraction === true || input.legacyExtraction === true) &&
      localGroomingCard &&
      ((extracted.pubic === "none" &&
        (spec.pubic === "shaved" ||
          spec.pubic === "waxed" ||
          spec.pubic === "regrowth" ||
          spec.pubic === "triangle" ||
          spec.pubic === "landingStrip")) ||
        (extracted.pubic === "trimmed" &&
          (spec.pubic === "triangle" ||
            spec.pubic === "landingStrip" ||
            spec.pubic === "regrowth")) ||
        (extracted.pubic === "natural" && spec.pubic === "full"));
    if (legacyPubicPromoted) {
      extracted = { ...extracted, pubic: spec.pubic };
    }
    const pubic = extracted.pubic ?? spec.pubic;
    if (extracted.pubic !== undefined) upsertFact(facts, "grooming", PUBIC_LABELS[pubic], "card");

    const penisErectLen = extracted.intimate?.penis?.erectLength ?? spec.intimate.penis.erectLength;
    const penisErectGirth = extracted.intimate?.penis?.erectGirth ?? spec.intimate.penis.erectGirth;
    const intimate: FigureIntimate = {
      anatomy: extracted.intimate?.anatomy ?? spec.intimate.anatomy,
      breasts: spec.intimate.breasts,
      butt: spec.intimate.butt,
      nipples: spec.intimate.nipples,
      penis: {
        ...spec.intimate.penis,
        ...extracted.intimate?.penis,
        flaccidLength: clamp(
          extracted.intimate?.penis?.flaccidLength ??
            Math.min(spec.intimate.penis.flaccidLength, penisErectLen),
          6,
          Math.min(13.5, penisErectLen),
        ),
        flaccidGirth: clamp(
          extracted.intimate?.penis?.flaccidGirth ??
            Math.min(spec.intimate.penis.flaccidGirth, penisErectGirth),
          7,
          Math.min(12, penisErectGirth),
        ),
      },
      vulva: spec.intimate.vulva,
    };

    spec = {
      ...spec,
      skin,
      eyes,
      hair,
      // Older ambiguous defaults are removed on upgrade. A current "none"
      // is an explicit shave and must also block portrait stubble.
      beard: spec.male < 0.5 || spec.cleanShaven ? "none" : (extracted.beard ?? spec.beard),
      ...(extracted.beard === "none" ? { cleanShaven: true as const } : {}),
      pubic,
      intimate,
    };
  }

  const effectivePortraitFace =
    input.portraitFace === null ? undefined : (input.portraitFace ?? prior?.portraitFace);
  const applied = applyUserOverrides(
    spec,
    facts,
    effectiveOverrides,
    seed,
    !!effectivePortraitFace,
    extracted?.intimate?.nipples,
  );

  return {
    id: entry.id,
    name: entry.anchor.name,
    appearanceKey: subjectAppearanceKey(entry),
    seed,
    version: FIGURE_PROFILE_VERSION,
    ...(extracted === undefined ? {} : { extracted }),
    spec: applied.spec,
    facts: applied.facts,
    ...(effectiveOverrides === undefined || Object.keys(effectiveOverrides).length === 0
      ? {}
      : { overrides: effectiveOverrides }),
    ...(effectivePortraitFace === undefined ? {} : { portraitFace: effectivePortraitFace }),
  };
}

/**
 * Matches cast sheet entries one-to-one against prior persisted subjects without ever
 * assigning the same prior subject twice or swapping distinct physical bodies:
 * - On an unchanged `appearanceHash`: physical anchors are identical in order, so match
 *   exact UUID (consistent key), then `appearanceKey` + normalized name, then `appearanceKey`,
 *   then positional slot — preventing a reused name from swapping cached bodies.
 * - On a changed `appearanceHash`: match exact UUID, normalized name, or `appearanceKey`;
 *   only a single-subject card (`1` -> `1`) falls back without identity evidence so a
 *   replacement group member never inherits a removed member's locks or seed.
 */
export function reconcilePriorSubjects(
  entries: readonly CastSheetEntry[],
  prior: readonly FigureSubjectProfile[] | undefined,
  sameAppearanceHash = false,
): (FigureSubjectProfile | undefined)[] {
  const matched: (FigureSubjectProfile | undefined)[] = Array(entries.length).fill(undefined);
  if (prior === undefined || prior.length === 0 || entries.length === 0) return matched;
  const used = new Set<number>();
  const entryKeys = entries.map((e) => subjectAppearanceKey(e));

  if (sameAppearanceHash) {
    // 1. Exact UUID match when the physical anchor key does not contradict it.
    for (let i = 0; i < entries.length; i++) {
      const id = entries[i]?.id;
      const aKey = entryKeys[i];
      const pIdx = prior.findIndex(
        (s, j) =>
          !used.has(j) &&
          s.id === id &&
          (s.appearanceKey === undefined || s.appearanceKey === aKey),
      );
      if (pIdx >= 0) {
        matched[i] = prior[pIdx];
        used.add(pIdx);
      }
    }
    // 2. Exact appearanceKey + normalized name (disambiguates identical twins cleanly).
    for (let i = 0; i < entries.length; i++) {
      if (matched[i] !== undefined) continue;
      const key = castKey(entries[i]?.anchor.name ?? "");
      const aKey = entryKeys[i];
      const pIdx = prior.findIndex(
        (s, j) => !used.has(j) && s.appearanceKey === aKey && castKey(s.name) === key,
      );
      if (pIdx >= 0) {
        matched[i] = prior[pIdx];
        used.add(pIdx);
      }
    }
    // 3. Exact appearanceKey (prevents reused names from swapping distinct bodies).
    for (let i = 0; i < entries.length; i++) {
      if (matched[i] !== undefined) continue;
      const aKey = entryKeys[i];
      const pIdx = prior.findIndex((s, j) => !used.has(j) && s.appearanceKey === aKey);
      if (pIdx >= 0) {
        matched[i] = prior[pIdx];
        used.add(pIdx);
      }
    }
    // A partial profile has no positional correspondence with the sheet.
    if (entries.length !== prior.length) return matched;
    // 4. Positional slot (guaranteed identical physical anchor by ordered figureAppearanceHash).
    for (let i = 0; i < entries.length; i++) {
      if (matched[i] === undefined && !used.has(i)) {
        matched[i] = prior[i];
        used.add(i);
      }
    }
    return matched;
  }

  for (let i = 0; i < entries.length; i++) {
    const id = entries[i]?.id;
    const pIdx = prior.findIndex((s, j) => !used.has(j) && s.id === id);
    if (pIdx >= 0) {
      matched[i] = prior[pIdx];
      used.add(pIdx);
    }
  }
  for (let i = 0; i < entries.length; i++) {
    if (matched[i] !== undefined) continue;
    const key = castKey(entries[i]?.anchor.name ?? "");
    const pIdx = prior.findIndex((s, j) => !used.has(j) && castKey(s.name) === key);
    if (pIdx >= 0) {
      matched[i] = prior[pIdx];
      used.add(pIdx);
    }
  }
  for (let i = 0; i < entries.length; i++) {
    if (matched[i] !== undefined) continue;
    const aKey = entryKeys[i];
    const pIdx = prior.findIndex((s, j) => !used.has(j) && s.appearanceKey === aKey);
    if (pIdx >= 0) {
      matched[i] = prior[pIdx];
      used.add(pIdx);
    }
  }
  if (entries.length === 1 && prior.length === 1 && matched[0] === undefined && !used.has(0)) {
    matched[0] = prior[0];
  }
  return matched;
}

/**
 * Rebinds a hash-matching persisted profile's subjects one-to-one onto current cast sheet IDs and
 * names, upgrading any legacy pre-current-version subjects (or rows under a legacy appearance hash)
 * once from their matched entry, saved seed, saved extraction, and user overrides so newly added
 * anatomical fields (such as butt shape and breast firmness) match the sheet immediately and stay
 * consistent across later unrelated edits.
 */
export function rebindProfileToSheet(
  profile: FigureProfile,
  entries: readonly CastSheetEntry[],
  currentAppearanceHash?: string,
  source?: Pick<ReturnType<typeof figureSource>, "appearance" | "legacyExtraction"> & {
    legacyPubicExtraction?: boolean;
  },
): { profile: FigureProfile; changed: boolean } {
  const reconciled = reconcilePriorSubjects(entries, profile.subjects, true);
  if (entries.length !== profile.subjects.length || reconciled.some((s) => s === undefined)) {
    return { profile, changed: false };
  }
  const legacyHash =
    currentAppearanceHash !== undefined && profile.appearanceHash !== currentAppearanceHash;
  let changed = legacyHash;
  const subjects = entries.map((entry, idx) => {
    const prior = reconciled[idx];
    if (prior === undefined) throw new Error("Unreachable reconciled subject");
    const nextKey = subjectAppearanceKey(entry);
    if (legacyHash || prior.version < FIGURE_PROFILE_VERSION) {
      changed = true;
      return resolveFigureSubject({
        entry,
        extracted: prior.extracted,
        appearance: source?.appearance,
        legacyExtraction: source?.legacyExtraction ?? legacyHash,
        legacyPubicExtraction: prior.version < 13 || (source?.legacyPubicExtraction ?? legacyHash),
        prior,
        overrides: prior.overrides,
        newSeed: () => prior.seed,
      });
    }
    if (
      prior.id === entry.id &&
      prior.name === entry.anchor.name &&
      prior.appearanceKey === nextKey
    ) {
      return prior;
    }
    changed = true;
    return {
      ...prior,
      id: entry.id,
      name: entry.anchor.name,
      appearanceKey: nextKey,
    };
  });
  return changed
    ? {
        profile: {
          ...profile,
          ...(currentAppearanceHash === undefined ? {} : { appearanceHash: currentAppearanceHash }),
          subjects,
        },
        changed: true,
      }
    : { profile, changed: false };
}

/** Returns duplicate normalized subject names present in an extracted answer. */
export function duplicateExtractedNames(
  extracted: readonly FigureExtractSubject[] | undefined,
): string[] {
  if (extracted === undefined || extracted.length < 2) return [];
  const seen = new Set<string>();
  const dups: string[] = [];
  const dupKeys = new Set<string>();
  for (const s of extracted) {
    const key = castKey(s.name);
    if (key === "") continue;
    if (seen.has(key)) {
      if (!dupKeys.has(key)) {
        dupKeys.add(key);
        dups.push(s.name);
      }
    } else {
      seen.add(key);
    }
  }
  return dups;
}

/**
 * Matches extracted LLM subjects strictly one-to-one onto cast entries by unique normalized
 * name (or cast `aka` alias). Rejects surplus or conflicting duplicates (e.g. `[A, A, B]`
 * for `[A, B]`) by leaving any duplicated entry unmatched.
 */
export function matchExtractedSubjects(
  entries: readonly CastSheetEntry[],
  extracted: readonly FigureExtractSubject[] | undefined,
): (FigureExtractSubject | undefined)[] {
  const matched: (FigureExtractSubject | undefined)[] = Array(entries.length).fill(undefined);
  if (extracted === undefined || extracted.length === 0 || entries.length === 0) return matched;
  const nameCounts = new Map<string, number>();
  for (const s of extracted) {
    const key = castKey(s.name);
    if (key !== "") nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const used = new Set<number>();
  // 1. Exact normalized canonical name match — require uniqueness (reject conflicting duplicates).
  for (let i = 0; i < entries.length; i++) {
    const key = castKey(entries[i]?.anchor.name ?? "");
    if ((nameCounts.get(key) ?? 0) !== 1) continue;
    const eIdx = extracted.findIndex((s, j) => !used.has(j) && castKey(s.name) === key);
    if (eIdx >= 0) {
      matched[i] = extracted[eIdx];
      used.add(eIdx);
    }
  }
  // 2. Alias (`aka`) match for any still-unmatched entry (never matching a canonical name or duplicated alias).
  const allEntryNames = new Set(entries.map((e) => castKey(e.anchor.name)));
  for (let i = 0; i < entries.length; i++) {
    if (matched[i] !== undefined) continue;
    const entryKey = castKey(entries[i]?.anchor.name ?? "");
    if ((nameCounts.get(entryKey) ?? 0) > 1) continue;
    const aliases = new Set((entries[i]?.aka ?? []).map((a) => castKey(a)).filter((k) => k !== ""));
    if (aliases.size === 0) continue;
    const hits: number[] = [];
    for (let j = 0; j < extracted.length; j++) {
      if (used.has(j)) continue;
      const k = castKey(extracted[j]?.name ?? "");
      if (aliases.has(k) && !allEntryNames.has(k)) hits.push(j);
    }
    if (hits.length === 1 && hits[0] !== undefined) {
      matched[i] = extracted[hits[0]];
      used.add(hits[0]);
    }
  }
  // 3. Single-subject cards only: accept the single returned subject when exactly one subject was returned.
  if (entries.length === 1 && extracted.length === 1 && matched[0] === undefined && !used.has(0)) {
    matched[0] = extracted[0];
  }
  return matched;
}

/**
 * Remaps validated per-entry extractions from `jobEntries` onto `nowEntries` after a same-hash
 * mid-flight cast reread. Matches by `(appearanceKey, id)`, then `(appearanceKey, name)`, then
 * unique remaining `appearanceKey`; returns `null` if any subject mapping is ambiguous (e.g. two
 * identical-anchor entries whose names both changed simultaneously) so callers discard rather than swap.
 */
export function remapJobExtractions(
  jobEntries: readonly CastSheetEntry[],
  nowEntries: readonly CastSheetEntry[],
  extractedForJob: readonly FigureExtractSubject[],
): FigureExtractSubject[] | null {
  if (jobEntries.length !== nowEntries.length || jobEntries.length !== extractedForJob.length) {
    return null;
  }
  const jobKeys = jobEntries.map((e) => subjectAppearanceKey(e));
  const nowKeys = nowEntries.map((e) => subjectAppearanceKey(e));
  const remapped: (FigureExtractSubject | undefined)[] = Array(nowEntries.length).fill(undefined);
  const used = new Set<number>();

  // 1. Exact (appearanceKey, UUID) match.
  for (let i = 0; i < nowEntries.length; i++) {
    const id = nowEntries[i]?.id;
    const aKey = nowKeys[i];
    const jIdx = jobEntries.findIndex(
      (je, j) => !used.has(j) && je.id === id && jobKeys[j] === aKey,
    );
    if (jIdx >= 0) {
      remapped[i] = extractedForJob[jIdx];
      used.add(jIdx);
    }
  }
  // 2. Exact (appearanceKey, normalized name) match — resolves reordered identical-anchor subjects cleanly.
  for (let i = 0; i < nowEntries.length; i++) {
    if (remapped[i] !== undefined) continue;
    const nameKey = castKey(nowEntries[i]?.anchor.name ?? "");
    const aKey = nowKeys[i];
    const jIdx = jobEntries.findIndex(
      (je, j) => !used.has(j) && jobKeys[j] === aKey && castKey(je.anchor.name) === nameKey,
    );
    if (jIdx >= 0) {
      remapped[i] = extractedForJob[jIdx];
      used.add(jIdx);
    }
  }
  // 3. Unique remaining appearanceKey match — handles a renamed member with a distinct physical anchor.
  const remainingJobKeyCounts = new Map<string, number>();
  for (let j = 0; j < jobEntries.length; j++) {
    if (used.has(j)) continue;
    const k = jobKeys[j] ?? "";
    remainingJobKeyCounts.set(k, (remainingJobKeyCounts.get(k) ?? 0) + 1);
  }
  const remainingNowKeyCounts = new Map<string, number>();
  for (let i = 0; i < nowEntries.length; i++) {
    if (remapped[i] !== undefined) continue;
    const k = nowKeys[i] ?? "";
    remainingNowKeyCounts.set(k, (remainingNowKeyCounts.get(k) ?? 0) + 1);
  }
  for (let i = 0; i < nowEntries.length; i++) {
    if (remapped[i] !== undefined) continue;
    const aKey = nowKeys[i] ?? "";
    if (remainingJobKeyCounts.get(aKey) !== 1 || remainingNowKeyCounts.get(aKey) !== 1) {
      return null;
    }
    const jIdx = jobEntries.findIndex((_, j) => !used.has(j) && jobKeys[j] === aKey);
    if (jIdx < 0) return null;
    remapped[i] = extractedForJob[jIdx];
    used.add(jIdx);
  }
  return remapped.every((item): item is FigureExtractSubject => item !== undefined)
    ? remapped
    : null;
}
