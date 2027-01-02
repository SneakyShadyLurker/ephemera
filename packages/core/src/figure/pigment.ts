import { z } from "zod";
import type { FigureEyes, FigureHair, Iris, Rgb } from "./spec.ts";
import { EYE_WORDS, firstOf, HAIR_COLOURS, type Words } from "./words.ts";

const fraction = z.number().min(0).max(1);
export const rgbSchema = z.tuple([fraction, fraction, fraction]);
export const DYE_PATTERNS = [
  "Ombré",
  "Balayage",
  "Highlights",
  "Lowlights",
  "Split",
  "Fringe",
  "Underlayer",
] as const;
export const dyeSchema = z.strictObject({
  pattern: z.enum(DYE_PATTERNS),
  reach: fraction,
  softness: fraction,
  regrowth: fraction,
});
export type HairDye = z.infer<typeof dyeSchema>;

/** A two-stop colour on existing cards retains its original 26% to 93% blend. */
export function dyeFor(pattern: HairDye["pattern"] = "Ombré"): HairDye {
  const full = pattern !== "Ombré" && pattern !== "Balayage";
  return {
    pattern,
    reach: full ? 1 : pattern === "Balayage" ? 0.56 : 0.405,
    softness: full ? 0.04 : 0.67,
    regrowth: 0,
  };
}

export function dyeStops({ reach, softness }: HairDye = dyeFor(), shift = 0) {
  const centre = Math.max(0, Math.min(1, 1 - reach + shift));
  const span = Math.max(0.001, Math.min(softness * 0.5, centre, 1 - centre));
  return [centre === 0 ? -2 * span : centre - span, centre === 0 ? 0 : centre + span] as const;
}

/** Converts an sRGB hex string ("#rrggbb") to linear RGB [0..1]. */
export function hexToLinearRgb(hex: string): [number, number, number] | undefined {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return undefined;
  const ch = (offset: number) => {
    const s = Number.parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [ch(0), ch(2), ch(4)];
}

/** Palette literals are required to be complete, unlike a colour being typed. */
export function paletteColour(hex: string) {
  const rgb = hexToLinearRgb(hex);
  if (!rgb) throw new Error("Invalid palette colour");
  return rgb;
}

export const toSrgb = (c: number): number =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;

export function srgbDist(a: Rgb, b: Rgb): number {
  const [ar, ag, ab] = a.map(toSrgb) as [number, number, number];
  const [br, bg, bb] = b.map(toSrgb) as [number, number, number];
  return Math.hypot(ar - br, ag - bg, ab - bb);
}

export function linearRgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((c) =>
      Math.round(toSrgb(c) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

// Use the card reader's pigments for the studio and for naming a resolved colour.
function swatches<T>(words: Words<T>, names: readonly string[]) {
  return names.map((name) => {
    const value = firstOf(name, words);
    if (!value) throw new Error(`Missing pigment for ${name}`);
    return { name, value };
  });
}
export const EYE_SWATCHES = swatches(EYE_WORDS, [
  "Dark brown",
  "Brown",
  "Light brown",
  "Amber",
  "Hazel",
  "Green",
  "Grey-green",
  "Teal",
  "Ice blue",
  "Blue",
  "Blue-grey",
  "Grey",
  "Violet",
  "Pink",
  "Red",
]);
export const HAIR_SWATCHES = swatches(HAIR_COLOURS, [
  "Black",
  "Dark brown",
  "Brown",
  "Chestnut",
  "Light brown",
  "Auburn",
  "Copper",
  "Red",
  "Strawberry blonde",
  "Dark blonde",
  "Honey blonde",
  "Blonde",
  "Platinum",
  "Silver",
  "White",
  "Pink",
  "Violet",
  "Blue",
  "Teal",
  "Green",
]);

function eyeName(linear: Rgb, band: keyof Iris): string {
  const match = EYE_SWATCHES.find(({ value }) => srgbDist(value[band], linear) < 0.01);
  if (match) return match.name;
  const [r, g, b] = linear.map(toSrgb) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const maxC = Math.max(r, g, b);
  const sat = maxC - Math.min(r, g, b);
  if (maxC < 0.12 || (lum < 0.06 && sat < 0.08)) return "Black";
  if (sat < 0.07) return lum < 0.35 ? "Dark grey" : "Grey";
  if (b > r + 0.08 && b >= g) return r > g + 0.06 ? "Violet" : "Blue";
  if (r > g + 0.14 && b > g && b >= r * 0.9) return "Violet";
  if (r > g + 0.14 && b >= g && b * 1.8 >= r && r > 0.6) return "Pink";
  if (g > r + 0.05 && g >= b) return "Green";
  if (r > b + 0.18 && g > b + 0.12 && g > r * 0.62) return lum > 0.48 ? "Amber" : "Hazel";
  if (r > g + 0.22 && r > b + 0.22) return "Red";
  return lum < 0.22 ? "Dark brown" : lum < 0.42 ? "Brown" : "Light brown";
}

function describeIris(iris: Iris) {
  const inner = eyeName(iris.inner, "inner");
  const outer = eyeName(iris.outer, "outer");
  return inner === outer || srgbDist(iris.inner, iris.outer) < 0.12
    ? inner
    : `${inner}, ${outer.toLowerCase()} rim`;
}

export function describeEyes(eyes: FigureEyes): string {
  const left = describeIris(eyes);
  return eyes.right
    ? `Left ${left.toLowerCase()} · Right ${describeIris(eyes.right).toLowerCase()}`
    : left;
}

function describeHairColour(linear: Rgb): string {
  const match = HAIR_SWATCHES.find(({ value }) => srgbDist(value, linear) < 0.01);
  if (match) return match.name.toLowerCase();
  const [r, g, b] = linear.map(toSrgb) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const maxC = Math.max(r, g, b);
  const sat = maxC - Math.min(r, g, b);
  if (maxC < 0.16 || (lum < 0.08 && sat < 0.12)) return "black";
  if (sat < 0.08) return lum > 0.76 ? "white" : lum > 0.52 ? "silver" : "grey";
  if (b > r + 0.1 && b > g) return r > g + 0.08 ? "violet" : "blue";
  if (r > g + 0.14 && b > g && b >= r * 0.9) return "violet";
  if (r > g + 0.14 && b >= g && b * 1.8 >= r && r > 0.6) return "pink";
  if (g > r + 0.1 && g > b) return "green";
  if (r > g * 1.45 && r > b * 1.8) return lum > 0.35 ? "red" : "auburn";
  if (lum > 0.6 && r > b * 1.25) return "blonde";
  if (lum > 0.38 && r > b * 1.2) return "light brown";
  return lum < 0.22 ? "dark brown" : "brown";
}

export function hairPigment(hair: Pick<FigureHair, "root" | "tip" | "dye">) {
  const root = describeHairColour(hair.root);
  const tip = describeHairColour(hair.tip);
  if (hair.dye && root !== tip) return `${root} · ${tip} ${hair.dye.pattern.toLowerCase()}`;
  return root === tip ? root : `${root} with ${tip} tips`;
}

/** A colour named immediately beside a stop, such as "copper tips" or
 * "rim of gold". Keep that colour out of the other stop's search. */
function marked<T>(text: string, marker: RegExp, words: Words<T>) {
  const match = marker.exec(text);
  if (!match) return;
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  for (const [pattern, value] of words) {
    const prefix = before.match(new RegExp(`(?:${pattern.source})[- ]+$`, "i"));
    if (prefix) {
      // The adjective in "dark blue tips" belongs to the blue, not the roots.
      const rest = before
        .slice(0, prefix.index)
        .replace(/\b(?:deep|dark|light|pale|bright)[- ]+$/i, "");
      return { value, rest: `${rest} ${after}`, label: match[0] };
    }
    const suffix = after.match(
      new RegExp(`^[:= ]*(?:(?:of|in|is|are|dyed) )?(?:${pattern.source})`, "i"),
    );
    if (suffix)
      return { value, rest: `${before} ${after.slice(suffix[0].length)}`, label: match[0] };
  }
}

const regions: Record<string, HairDye["pattern"]> = {
  highlights: "Highlights",
  streaks: "Highlights",
  lowlights: "Lowlights",
  balayage: "Balayage",
  underlayer: "Underlayer",
  fringe: "Fringe",
  bangs: "Fringe",
};
export const HAIR_ACCENT = new RegExp(`\\b(?:tips|ends|${Object.keys(regions).join("|")})\\b`, "i");

/** A blue eye shadow or a red hair clip names both a body part and a
 * colour. Keep the whole item out of the anatomy reader, including in
 * short cast fields without a separate eye or hair description. */
const wornColour = new RegExp(
  String.raw`(?:(?:${[...HAIR_COLOURS, ...EYE_WORDS].map(([re]) => re.source).join("|")})[- ])?(?:(?:winged|smoky|silk|framed|reading)[- ])?\b(?:eye[- ]?(?:liner|shadow)|mascara|lipstick|(?:eye|sun)?glasses|frames|spectacles|hair[- ]?(?:pins?|clips?|ribbons?|bows?)|barrettes?|scrunchies?|headbands?|ribbons?|earrings?|hoops?)\b`,
  "gi",
);
export const withoutWornColours = (text: string) => text.replace(wornColour, " ");

export function readHairColour(text: string) {
  text = withoutWornColours(text).replace(/\b([a-z]+)-tipped\b/gi, "$1 tips");
  const split = text.split(/\s+(?:and|with)\s+|\s*\/\s*/i, 2);
  if (/\bsplit[- ](?:dyed?|colour|color)/i.test(text) && split[1])
    return {
      root: firstOf(split[0] ?? "", HAIR_COLOURS),
      tip: firstOf(split[1], HAIR_COLOURS),
      dye: dyeFor("Split"),
    };
  const fade = text.split(
    /\b(?:fad(?:es|ing)|grad(?:es|ing)|shad(?:es|ing)|ombr[eé]) (?:in)?to |[- ]to[- ](?=[\w -]+ ombr[eé])/i,
    2,
  );
  if (fade[1])
    return { root: firstOf(fade[0] ?? "", HAIR_COLOURS), tip: firstOf(fade[1], HAIR_COLOURS) };
  const ends = marked(text, HAIR_ACCENT, HAIR_COLOURS);
  const pattern = ends && regions[ends.label.toLowerCase()];
  const main = ends?.rest ?? text;
  const root = marked(main, /\broots?\b/i, HAIR_COLOURS)?.value ?? firstOf(main, HAIR_COLOURS);
  if (pattern === "Fringe" && ends && !root) return { root: ends.value, tip: undefined };
  return {
    root,
    tip: ends?.value,
    ...(pattern ? { dye: dyeFor(pattern) } : {}),
  };
}

function readIris(text: string) {
  text = withoutWornColours(text);
  const rim = marked(text, /\b(?:outer (?:rings?|rims?)|rims?|rings?|outer)\b/i, EYE_WORDS);
  const centre = firstOf(rim?.rest ?? text, EYE_WORDS);
  return centre && rim ? { inner: centre.inner, outer: rim.value.outer } : (centre ?? rim?.value);
}

/** A card, a notebook and a portrait may hold distinct arrays of the same colour. */
export const sameRgb = (a: Rgb, b: Rgb) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

export const sameIris = (a: Iris, b: Iris) =>
  sameRgb(a.inner, b.inner) && sameRgb(a.outer, b.outer);

export function copyIris({ inner, outer }: Iris): {
  inner: [number, number, number];
  outer: [number, number, number];
} {
  return { inner: [...inner], outer: [...outer] };
}

/** A second iris means a real difference, including a change to the rim alone. */
export function eyePair(left: Iris, right?: Iris) {
  return {
    ...copyIris(left),
    ...(right && !sameIris(left, right) ? { right: copyIris(right) } : {}),
  };
}

/** Keep side assignments through compressed cues such as "left blue right
 * green" or "blue left green right". A change can affect just one eye. */
export function readEyeSides(text: string) {
  // A pair explicitly counted but not sided follows reading order. Never
  // turn a single mixed colour ("blue-green") into two different eyes.
  if (!/\b(?:left|right)\b/i.test(text)) {
    const pair = /\bone\b([^.;\n]{1,60}?)\b(?:one|(?:the )?other)\b([^.;\n]{1,60})/i.exec(text);
    if (pair?.[1] && pair[2]) {
      const left = readIris(pair[1]);
      const right = readIris(pair[2]);
      if (left && right) return { left, right };
    }
    return {};
  }
  const sides: Partial<Record<"left" | "right", Iris>> = {};
  for (const phrase of text.split(/[,;/]|\band\b/i)) {
    const [one, two] = phrase.matchAll(/\b(left|right)\b/gi);
    if (!one) continue;
    const split = two
      ? firstOf(phrase.slice(0, one.index), EYE_WORDS)
        ? one.index + one[0].length
        : two.index
      : phrase.length;
    for (const clause of [phrase.slice(0, split), phrase.slice(split)]) {
      const side = clause.match(/\b(left|right)\b/i)?.[1]?.toLowerCase();
      if (side !== "left" && side !== "right") continue;
      const colour = readIris(clause);
      if (colour) sides[side] = colour;
    }
  }
  return sides;
}

/** Do not infer different colours from unsided adjectives such as "blue green eyes". */
export function readEyeColour(text: string): FigureEyes | undefined {
  const { left, right } = readEyeSides(text);
  if (left && right) return eyePair(left, right);
  return left ?? right ?? readIris(text);
}
