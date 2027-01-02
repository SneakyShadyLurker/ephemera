import { z } from "zod";
import { rgbSchema } from "./pigment.ts";
import type { FigureHair, HairTie } from "./spec.ts";
import { CURL_WORDS, firstOf, HAIR_LENGTHS, SIDES_ONLY, TIE_WORDS } from "./words.ts";

/** Store a bounded list of grooming decisions in scalp coordinates. No
 * pointer samples, canvas positions, body vertices or simulation state. */
export const HAIR_TOOLS = [
  "brush",
  "comb",
  "curl",
  "cut",
  "pin",
  "tie",
  "release",
  "mist",
  "dye",
] as const;
/** Shared limits for the editor and saved styling. */
export const DRESSING_LIMITS = {
  strokes: 32,
  radius: { min: 6, max: 50 },
  diameter: { min: 35, max: 115 },
  part: 45,
  tieX: 50,
  tieY: 65,
  pull: 100,
} as const;
const mm = (limit: number) => z.number().int().min(-limit).max(limit);
const fraction = z.number().min(0).max(1);
const pull = mm(DRESSING_LIMITS.pull);
const stroke = z.strictObject({
  /** Millimetres from the middle of the template skull. */
  root: z.tuple([mm(130), mm(130), mm(130)]),
  radius: z.number().int().min(DRESSING_LIMITS.radius.min).max(DRESSING_LIMITS.radius.max),
  strength: fraction,
  /** A displacement in the head's own frame, in millimetres. */
  pull: z.tuple([pull, pull, pull]),
});
const strokeSchema = z.discriminatedUnion("tool", [
  stroke.extend({ tool: z.enum(HAIR_TOOLS).exclude(["dye"]) }),
  stroke.extend({ tool: z.literal("dye"), colour: rgbSchema }),
]);
export const dressingSchema = z.strictObject({
  diameter: z
    .number()
    .min(DRESSING_LIMITS.diameter.min)
    .max(DRESSING_LIMITS.diameter.max)
    .exactOptional(),
  oil: fraction.exactOptional(),
  charge: fraction.exactOptional(),
  part: mm(DRESSING_LIMITS.part).exactOptional(),
  tieX: mm(DRESSING_LIMITS.tieX).exactOptional(),
  tieY: mm(DRESSING_LIMITS.tieY).exactOptional(),
  strokes: z.array(strokeSchema).max(DRESSING_LIMITS.strokes).exactOptional(),
});
export type HairStroke = z.infer<typeof strokeSchema>;
export type HairDressing = z.infer<typeof dressingSchema>;

/** Removing the last stroke restores the unstyled cut, including in an open draft. */
export function compactDressing(dressing: HairDressing): HairDressing {
  if (dressing.strokes?.length !== 0) return dressing;
  const { strokes, ...rest } = dressing;
  return rest;
}

type Shape = Omit<FigureHair, "root" | "tip" | "dye" | "style" | "condition" | "dressing">;
function cut(words: RegExp, length: number, options: Partial<Shape> = {}) {
  // Only cuts that specify a texture or part change it on the underlying hair.
  const shape = {
    length,
    sides: length,
    volume: 0.5,
    mess: 0.4,
    tie: "loose",
    fringe: false,
    locks: false,
    ...options,
  } satisfies Partial<Shape>;
  return { words, shape };
}

/** Ordered from specific to general. Named cuts supply defaults, explicit measurements win. */
const cuts = {
  "Braided bob": cut(/\b(?:braided|plaited|box[- ]braid) bob\b/i, 0.256, {
    locks: true,
    parting: "middle",
    mess: 0.11,
  }),
  "Braided bun": cut(/\b(?:braided|plaited) bun\b/i, 0.62, {
    tie: "bun",
    parting: "back",
    mess: 0.18,
  }),
  "Double buns": cut(/\b(?:double|twin|space|two) buns\b/i, 0.5, {
    tie: "bun",
    parting: "middle",
    volume: 0.68,
    mess: 0.27,
  }),
  "Side braid": cut(/\bside[- ](?:swept )?(?:braid|plait)\b/i, 0.64, {
    tie: "braid",
    parting: "side",
    mess: 0.24,
  }),
  "Box braids": cut(/\bbox[- ]braids?\b/i, 0.55, { locks: true, mess: 0.15 }),
  Cornrows: cut(/\bcorn[- ]?rows?\b/i, 0.38, { locks: true, parting: "back", mess: 0.1 }),
  "Dutch braid": cut(/\bdutch (?:braids?|plaits?)\b/i, 0.55, { tie: "braid", parting: "back" }),
  "French braid": cut(/\bfrench (?:braids?|plaits?)\b/i, 0.55, { tie: "braid", parting: "back" }),
  "Twin braids": cut(/\b(?:two|twin|double) (?:braids|plaits)\b/i, 0.5, { tie: "braids" }),
  "French twist": cut(/\bfrench (?:twist|roll)\b/i, 0.51, {
    tie: "bun",
    parting: "back",
    mess: 0.16,
  }),
  "Waterfall ponytail": cut(/\bwaterfall pony(?:[- ]?tail)?\b/i, 0.61, {
    tie: "ponytail",
    curl: 0.39,
    volume: 0.72,
    parting: "back",
  }),
  "Crown updo": cut(/\b(?:crown|braided|sculpted|elaborate) up[- ]?do\b/i, 0.59, {
    tie: "bun",
    volume: 0.68,
    mess: 0.29,
  }),
  "Romantic bun": cut(/\b(?:soft |loose )?romantic (?:bun|up[- ]?do)\b/i, 0.54, {
    tie: "bun",
    curl: 0.42,
    volume: 0.63,
    mess: 0.76,
  }),
  "Pinned waves": cut(/\b(?:partially |half[- ]?)?pinned (?:waves|curls|back)\b/i, 0.49, {
    tie: "ponytail",
    curl: 0.38,
    parting: "side",
  }),
  "Half-up": cut(/\bhalf[- ]up\b/i, 0.46, { tie: "ponytail" }),
  "Warrior ponytail": cut(/\bwarrior pony(?:[- ]?tail)?\b/i, 0.67, {
    tie: "ponytail",
    sides: 0.01,
    volume: 0.73,
    parting: "back",
    mess: 0.22,
  }),
  "Side ponytail": cut(/\bside pony(?:[- ]?tail)?\b/i, 0.54, {
    tie: "ponytail",
    parting: "side",
    mess: 0.29,
  }),
  "High ponytail": cut(/\bhigh pony[- ]?tail\b/i, 0.54, { tie: "ponytail", parting: "back" }),
  "Low ponytail": cut(/\blow pony[- ]?tail\b/i, 0.49, { tie: "ponytail" }),
  "Sleek ponytail": cut(/\bsleek pony[- ]?tail\b/i, 0.45, {
    tie: "ponytail",
    parting: "back",
    curl: 0.02,
    volume: 0.25,
    mess: 0.1,
  }),
  "Undercut pony": cut(/\bundercut pony(?:[- ]?tail)?\b/i, 0.39, {
    tie: "ponytail",
    sides: 0.005,
    parting: "back",
    mess: 0.28,
  }),
  Pigtails: cut(/\b(?:twin ?tails|pigtails|bunches)\b/i, 0.46, { tie: "twintails" }),
  "Messy bun": cut(/\b(?:messy|loose|undone) bun\b/i, 0.48, { tie: "bun", mess: 1 }),
  Chignon: cut(/\b(?:low bun|chignon)\b/i, 0.46, { tie: "bun", mess: 0.1 }),
  "Top knot": cut(/\b(?:top[- ]?knot|high bun)\b/i, 0.42, { tie: "bun", parting: "back" }),
  Locs: cut(/\b(?:dreadlocks?|dreads|locs|dreadlocked)\b/i, 0.43, { locks: true }),
  "Buzz cut": cut(/\b(?:buzz(?:ed|[- ]?cut)?|crew[- ]?cut)\b/i, 0.009, { sides: 0.004 }),
  "Caesar crop": cut(/\bcaesar(?:[- ](?:cut|crop))?\b/i, 0.046, {
    sides: 0.009,
    fringe: true,
    mess: 0.19,
  }),
  "Ivy League": cut(/\bivy[- ]league\b/i, 0.064, { sides: 0.014, parting: "side", mess: 0.12 }),
  "Split pixie": cut(/\b(?:split|centre[- ]parted|center[- ]parted) pixie\b/i, 0.093, {
    sides: 0.015,
    parting: "middle",
    fringe: true,
    mess: 0.37,
  }),
  "Side pixie": cut(/\bside(?:[- ]swept)? pixie\b/i, 0.107, {
    sides: 0.011,
    parting: "side",
    mess: 0.28,
  }),
  "Taper fade": cut(/\btaper(?:ed)?[- ]fade\b/i, 0.061, {
    sides: 0.002,
    parting: "side",
    mess: 0.24,
  }),
  "High top": cut(/\b(?:high|hi)[- ]top(?: fade)?\b/i, 0.087, {
    sides: 0.004,
    curl: 0.84,
    volume: 0.83,
    mess: 0.13,
  }),
  "Textured crop": cut(/\btextured crop\b/i, 0.06, { sides: 0.014, mess: 0.7 }),
  "Messy crop": cut(/\b(?:messy|tousled) crop\b/i, 0.075, { sides: 0.026, mess: 1 }),
  "Soft crop": cut(/\bsoft crop\b/i, 0.032, {
    sides: 0.016,
    parting: "back",
    mess: 0.25,
  }),
  "Brush cut": cut(/\bbrush[- ]?cut\b/i, 0.031, {
    sides: 0.009,
    parting: "back",
    volume: 0.63,
    mess: 0.72,
  }),
  "Skater cut": cut(/\bskater[- ]cut\b/i, 0.082, {
    sides: 0.032,
    parting: "back",
    mess: 0.49,
  }),
  Pixie: cut(/\bpixie\b/i, 0.083, { sides: 0.028, parting: "side", mess: 0.62 }),
  Quiff: cut(/\bquiff\b/i, 0.09, { sides: 0.018, parting: "side", volume: 0.8 }),
  Pompadour: cut(/\bpompadour\b/i, 0.125, { sides: 0.035, parting: "back", volume: 1, mess: 0.1 }),
  "Slick back": cut(/\bslick(?:ed)?[- ]back\b/i, 0.115, {
    sides: 0.054,
    parting: "back",
    volume: 0.24,
    mess: 0.06,
  }),
  Undercut: cut(/\bundercut\b/i, 0.105, { sides: 0.006, parting: "side" }),
  Fade: cut(/\bfade\b/i, 0.058, { sides: 0.002, parting: "back" }),
  "Receding hairline": cut(/\breceding\b/i, 0.064, { sides: 0.028, parting: "back", volume: 0.32 }),
  Thinning: cut(/\b(?:thinning|balding)\b/i, 0.067, {
    sides: 0.032,
    volume: 0.15,
    parting: "side",
  }),
  "Sleek lob": cut(/\b(?:sleek|straight) lob\b/i, 0.42, {
    curl: 0.02,
    volume: 0.25,
    mess: 0.1,
  }),
  "Flipped layers": cut(/\bflipped[- ](?:out )?layers\b/i, 0.25, {
    volume: 0.66,
    mess: 0.46,
  }),
  "Angled bob": cut(/\b(?:angled|inverted|a[- ]line) bob\b/i, 0.292, {
    parting: "side",
    mess: 0.14,
  }),
  "Blunt bob": cut(/\bblunt(?:[- ]cut)? bob\b/i, 0.25, {
    parting: "middle",
    curl: 0.015,
    mess: 0.04,
  }),
  "Curved bob": cut(/\b(?:curved|rounded|curled[- ]under) bob\b/i, 0.27, {
    volume: 0.68,
    curl: 0.14,
    mess: 0.13,
  }),
  "Layered bob": cut(/\b(?:layered|stacked|graduated) bob\b/i, 0.25, {
    volume: 0.67,
    parting: "side",
  }),
  Bob: cut(/\bbob\b/i, 0.25, { mess: 0.2 }),
  "Wispy mullet": cut(/\b(?:wispy|feathered) mullet\b/i, 0.372, {
    sides: 0.042,
    fringe: true,
    volume: 0.68,
    mess: 0.86,
  }),
  "Sleek mullet": cut(/\b(?:sleek|straight|slick) mullet\b/i, 0.4, {
    sides: 0.014,
    curl: 0.02,
    parting: "back",
    mess: 0.09,
  }),
  "Hime cut": cut(/\bhime(?:[- ]cut)?\b/i, 0.585, {
    fringe: true,
    curl: 0.015,
    parting: "middle",
    mess: 0.08,
  }),
  "Wolf cut": cut(/\bwolf[- ]?cut\b/i, 0.385, {
    fringe: true,
    volume: 0.74,
    mess: 0.81,
  }),
  Shag: cut(/\bshag(?:gy)?\b/i, 0.32, { fringe: true, mess: 0.9 }),
  "Curtain bangs": cut(/\bcurtain (?:bangs|fringe)\b/i, 0.405, { fringe: true }),
  Afro: cut(/\bafro\b/i, 0.19, { curl: 0.95, volume: 0.9, mess: 0.55 }),
  Coils: cut(/\b(?:coily|coils|coiled(?!\s+up)|kinky)\b/i, 0.36, { curl: 0.94, volume: 0.73 }),
  "Tight curls": cut(/\b(?:tight(?:ly)? (?:curls|curled|curly))\b/i, 0.385, {
    curl: 0.81,
    volume: 0.72,
  }),
  Ringlets: cut(/\b(?:ringlets?|corkscrews?)\b/i, 0.42, { curl: 0.68, volume: 0.72, mess: 0.28 }),
  "Loose curls": cut(/\bloose(?:ly)? (?:curls|curled|curly)\b/i, 0.45, {
    curl: 0.46,
    volume: 0.68,
  }),
  "Beach waves": cut(/\bbeach(?:y)? waves\b/i, 0.465, { curl: 0.35, mess: 0.78 }),
  "Shoulder waves": cut(/\bshoulder[- ](?:length )?(?:wavy|waves)\b/i, 0.36, { curl: 0.36 }),
  "Long layers": cut(/\b(?:long layers?|layered)\b/i, 0.55, { volume: 0.68 }),
  "Long straight": cut(/\blong straight\b/i, 0.55, { curl: 0.02, mess: 0.18 }),
  "Side part": cut(/\bside[- ]part(?:ing|ed)?\b/i, 0.103, {
    sides: 0.041,
    parting: "side",
    mess: 0.15,
  }),
  Shaved: cut(/\b(?:bald|hairless|shaved head|shaven head|no hair)\b|^shaved(?: hair)?$/i, 0),
};
export type HairStyle = keyof typeof cuts;
export const HAIR_STYLES = Object.keys(cuts) as HairStyle[];
export const HAIR_CONDITIONS = ["Dry", "Breezy", "Wet", "Wind and rain"] as const;
export type HairCondition = (typeof HAIR_CONDITIONS)[number];

export const cutFor = (style: HairStyle) => cuts[style].shape;
const textures = Object.values(cuts).filter(({ shape }) => shape.curl !== undefined);

// A half-up bob still has a bob's length. An explicit measurement wins, and
// a generic "short" or "long" alone has the lowest priority.
const short = 0.085;
const lengths = [
  ...HAIR_LENGTHS,
  ...HAIR_STYLES.filter((style) => /(?:pixie|bob)$/i.test(style)).map(
    (style) => [cuts[style].words, cuts[style].shape.length] as const,
  ),
  [cuts["Buzz cut"].words, cuts["Buzz cut"].shape.length],
  [/\blong\b/i, 0.55],
  [/\bshort\b/i, short],
] as const;

/** These describe an existing cut when mentioned on a card. */
export const isHairAttribute = (style: HairStyle) =>
  style === "Side part" ||
  style === "Slick back" ||
  style === "Thinning" ||
  style === "Receding hairline";

/** Only stated strand properties belong in a card's dressing. The
 * untouched ones continue to follow the renderer's texture defaults. */
function strandProperties(text: string): HairDressing {
  const fibre = text.replace(
    /\b(?:no|not|never|without|neither|nor)\s+(?:very )?(?:fine|coarse|oily?|greasy|static|frizz(?:y)?)\b/gi,
    "",
  );
  const measured = /\b(\d{1,3}(?:\.\d+)?)\s*(?:[µμu]m|microns?|micromet(?:res?|ers?))\b/i.exec(
    fibre,
  );
  const { min, max } = DRESSING_LIMITS.diameter;
  const diameter = measured
    ? Math.max(min, Math.min(max, Number(measured[1])))
    : /\b(?:fine|silken|wispy)\b/i.test(fibre)
      ? 48
      : /\b(?:coarse|wiry)\b/i.test(fibre)
        ? 98
        : undefined;
  const oil = /\b(?:oily|greasy|oiled)\b/i.test(fibre)
    ? 0.85
    : /\b(?:brittle|straw-like|parched)\b/i.test(fibre)
      ? 0.08
      : undefined;
  const charge = /\b(?:static|frizz(?:y)?|flyaways?)\b/i.test(fibre) ? 0.8 : undefined;
  return {
    ...(diameter === undefined ? {} : { diameter }),
    ...(oil === undefined ? {} : { oil }),
    ...(charge === undefined ? {} : { charge }),
  };
}

export function hairDetails(text: string, crown = text.replace(new RegExp(SIDES_ONLY, "gi"), " ")) {
  text = text.replace(
    /\b(?:no|not|never|without)\s+(?:very )?(?:wet|damp|soaked|breezy|windswept|windblown)\b/gi,
    "",
  );
  const dressing = strandProperties(text);
  const style = HAIR_STYLES.find((key) => cuts[key].words.test(key === "Buzz cut" ? crown : text));
  const wind =
    /\b(?:wind[- ]?swept|wind[- ]?blown|breeze|breezy|wind and rain|blowing in the wind)\b/i.test(
      text,
    );
  const wet = /\b(?:wet|damp|soaked|rain[- ]?slicked|dripping|wind and rain)\b/i.test(text);
  const condition: HairCondition = wet ? (wind ? "Wind and rain" : "Wet") : wind ? "Breezy" : "Dry";
  return {
    ...(style === undefined ? {} : { style }),
    ...(Object.keys(dressing).length ? { dressing } : {}),
    ...(condition === "Dry" ? {} : { condition }),
  };
}

export type HairShape = Omit<FigureHair, "root" | "tip" | "dye">;
export const individualBraids = (style: HairStyle | undefined) =>
  style === "Box braids" || style === "Braided bob";
export const isMultiBraid = (style: HairStyle | undefined) =>
  individualBraids(style) || style === "Cornrows";

/** Below this length the renderer grows a crop instead of hanging locks. */
export const FALL_LENGTH = 0.14;
// Cornrows need 16 cm across the scalp and at least 8 cm of free braid.
const CORNROW_MIN = 0.24;
export function minimumHairLength(tie: HairTie, style?: HairStyle, locks = false) {
  if (tie !== "loose") return 0.22;
  if (style === "Cornrows") return CORNROW_MIN;
  return locks ? FALL_LENGTH : 0;
}

export function wornLength(length: number, tie: HairTie, style?: HairStyle, locks = false) {
  return length <= 0 ? 0 : Math.max(length, minimumHairLength(tie, style, locks));
}

/** Fit a cut to the current length without changing the saved choice or
 * side measurement. Both can take effect again when the crown grows. */
export function hairAtLength<T extends HairShape>(source: T) {
  const hair = { ...source, sides: Math.min(source.sides, source.length) };
  if (hair.length < FALL_LENGTH || (hair.style === "Cornrows" && hair.length < CORNROW_MIN)) {
    if (hair.style && cutFor(hair.style).locks) delete hair.style;
    hair.locks = false;
  }
  if (hair.style === "Shaved" && hair.length > 0) delete hair.style;
  if (hair.length === 0 || wornLength(hair.length, hair.tie) > hair.length) {
    hair.tie = "loose";
    if (hair.style && cutFor(hair.style).tie !== "loose") delete hair.style;
  }
  return hair;
}

/** Physical lengths in a hair field only. Keep the nape measurement
 * separate even if written before the crown. */
export function hairLengths(text: string) {
  const result: { length?: number; sides?: number } = {};
  for (const match of text.matchAll(/\b(\d{1,4}(?:[.,]\d+)?)[- ]*(mm|cm|m|inches|in|inch)\b/gi)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (
      /\b(?:fringe|bangs|beard|moustache)\s*[:=]?\s*$/i.test(before) ||
      /^\s*(?:fringe|bangs|beard|moustache|tall|high|in height|waist|hips?)\b/i.test(after)
    )
      continue;
    const side =
      /\b(?:sides?|nape)\s*(?:are|is|at|to|[:=])?\s*$/i.test(before) ||
      /^\s*(?:(?:on|at) (?:the )?)?(?:sides?|nape)\b/i.test(after);
    const unit = match[2]?.toLowerCase();
    const length =
      Number(match[1]?.replace(",", ".")) *
      (unit === "mm" ? 0.001 : unit === "cm" ? 0.01 : unit === "m" ? 1 : 0.0254);
    result[side ? "sides" : "length"] ??= Math.min(1.2, length);
  }
  return result;
}

const NO_FRINGE = /\b(?:no|without|lacks?|free of)\s+(?:a\s+)?(?:bangs|fringe)\b/i;
export const hasTrimmedSides = (text: string) =>
  SIDES_ONLY.test(text) || /\b(?:mohawk|crew[- ]?cut)\b/i.test(text);

function statedParting(text: string): FigureHair["parting"] | undefined {
  if (/\b(?:slick(?:ed)?|swept|combed|brushed) back\b/i.test(text)) return "back";
  if (/\bside[- ](?:part|swept)/i.test(text)) return "side";
  if (/\b(?:middle|cent(?:er|re))[- ]part/i.test(text)) return "middle";
}

/** A story update may name just a dye or a new part. Do not invent a
 * whole new cut and texture when a detail was omitted. */
export function changedHair(text: string) {
  const details = hairDetails(text);
  const measures = hairLengths(text);
  const crown = text.replace(new RegExp(SIDES_ONLY, "gi"), " ");
  // Sweeping the hair back or moving its part keeps the existing cut.
  if (details.style === "Side part" || details.style === "Slick back") delete details.style;
  const { style } = details;
  const named = style && !isHairAttribute(style) ? cutFor(style) : undefined;
  const length = measures.length ?? (named ? undefined : firstOf(crown, lengths));
  const tie =
    firstOf(text, TIE_WORDS) ??
    (/\b(?:let down|worn loose|untied|loosened)\b/i.test(text) ? "loose" : undefined);
  const curl = firstOf(text, CURL_WORDS);
  const explicitTie =
    tie !== undefined &&
    !isMultiBraid(style) &&
    (!named || (tie !== named.tie && (named.tie === "loose" || tie === "braids")));
  const fringe = /\b(?:bangs|fringe)\b/i.test(text) ? !NO_FRINGE.test(text) : undefined;
  const parting = statedParting(text);
  return {
    ...details,
    ...measures,
    ...(length === undefined ? {} : { length }),
    ...(explicitTie ? { tie } : {}),
    ...(curl === undefined || named?.curl !== undefined ? {} : { curl }),
    ...(parting ? { parting } : {}),
    ...(fringe === undefined ? {} : { fringe }),
    ...(!details.condition && /\bdry\b/i.test(text) ? { condition: "Dry" as const } : {}),
  };
}

export function hairShape(
  text: string,
  male: number,
  naturalCurl: number,
  parting: Shape["parting"] = male > 0.5 ? "side" : "middle",
): HairShape {
  // Shaved sides, an undercut or a fade say nothing of the hair above them.
  const crown = text.replace(new RegExp(SIDES_ONLY, "gi"), " ");
  const details = hairDetails(text, crown);
  const shape = details.style && cutFor(details.style);
  const named = details.style && !isHairAttribute(details.style) ? shape : undefined;
  const texture = textures.find(({ words }) => words.test(text));
  const curl = texture?.shape.curl ?? firstOf(text, CURL_WORDS) ?? naturalCurl;
  // A braid can be wound into an updo. The named bun determines where
  // the hair ends, while plural plaits still take precedence over a single braid.
  const tie = isMultiBraid(details.style)
    ? "loose"
    : named?.tie === "bun"
      ? "bun"
      : (firstOf(text, TIE_WORDS) ?? shape?.tie ?? "loose");
  // The fringe has its own length. A long fringe needn't turn a crop into long hair.
  const stated = firstOf(
    crown.replace(/\b(?:very )?(?:short|long)[- ](?:bangs|fringe)\b/gi, " "),
    lengths,
  );
  const cut = SIDES_ONLY.test(text);
  // An undercut or a fade on loose hair is a short cut; tied hair is long enough to tie.
  const usual = tie !== "loose" ? 0.5 : cut ? 0.055 : male > 0.5 ? 0.07 : 0.42;
  const size = tie !== "loose" && named?.tie === "loose" ? undefined : named;
  // "Short" and "very short" can trim a named cut, never lengthen it.
  const measured = hairLengths(text);
  const requested = stated ?? size?.length ?? usual;
  const locks = !!shape?.locks || cuts.Locs.words.test(text);
  const length = wornLength(
    measured.length ?? (size && requested <= short ? Math.min(requested, size.length) : requested),
    tie,
    details.style,
    locks,
  );
  const faded = hasTrimmedSides(text);
  const noFringe = NO_FRINGE.test(text);
  return {
    ...details,
    length,
    sides:
      measured.sides !== undefined
        ? Math.min(length, measured.sides)
        : size && size.sides < size.length
          ? Math.min(length, size.sides)
          : faded
            ? Math.min(length, 0.012)
            : length < FALL_LENGTH
              ? length * (male > 0.5 ? 0.42 : 0.75)
              : length,
    curl,
    volume: /\b(?:thick|full|voluminous|big|lush|wild|bushy|mane|dense)\b/i.test(text)
      ? 0.85
      : /\b(?:thin(?:ning)?|fine|flat|limp|sparse|sleek)\b/i.test(text)
        ? 0.25
        : (shape?.volume ?? 0.5),
    mess: /\b(?:messy|tousled|wild|unruly|unkempt|dishevel(?:l)?ed|shaggy|bed-?head|untamed)\b/i.test(
      text,
    )
      ? 1
      : /\b(?:sleek|neat|combed|slick(?:ed)?|polished|tidy)\b/i.test(text)
        ? 0.1
        : (shape?.mess ?? 0.4),
    tie: length <= 0 ? "loose" : tie,
    parting: statedParting(text) ?? shape?.parting ?? parting,
    fringe: !noFringe && (shape?.fringe === true || /\b(?:bangs|fringe)\b/i.test(text)),
    locks,
  };
}
