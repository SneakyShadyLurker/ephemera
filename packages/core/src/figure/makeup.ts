import { z } from "zod";
import { wearingNow } from "./appearance.ts";
import { paletteColour, rgbSchema } from "./pigment.ts";

const fraction = z.number().min(0).max(1);
const tint = z.strictObject({ colour: rgbSchema, amount: fraction });
export const makeups = [
  "None",
  "Natural",
  "Subtle",
  "Professional",
  "Evening",
  "Dramatic",
  "Gothic",
] as const;
export type MakeupPreset = (typeof makeups)[number];
const foundation = {
  coverage: fraction,
  correction: z.enum(["Neutral", "Peach", "Green", "Lavender"]),
  finish: z.enum(["Satin", "Matte", "Luminous"]),
};
const eyes = {
  mascara: tint,
  liner: tint,
  line: z.enum(["Fine", "Defined", "Wing", "Smoky"]),
  shadow: tint,
  shade: z.enum(["Wash", "Crease", "Halo"]),
};
export const makeupSchema = z.strictObject({
  ...foundation,
  ...eyes,
  blush: tint,
  placement: z.enum(["Apples", "High", "Across nose"]),
  contour: fraction,
  highlight: fraction,
  lipstick: tint,
  lipFinish: z.enum(["Stain", "Matte", "Satin", "Vinyl"]),
  gloss: fraction,
  freckles: fraction,
  mark: z.enum(["None", "Left cheek", "Right cheek", "Above lip", "Beside eye"]),
  paint: tint,
  motif: z.enum(["Stripes", "Mask", "Heart"]),
});
export type Makeup = z.infer<typeof makeupSchema>;

/** A cast correction restores the products belonging to that part of the look. */
export function makeupField(product: keyof Makeup) {
  if (product in eyes) return "eyes";
  if (product in foundation || product === "freckles") return "skin";
  return "face";
}

const pigment = (hex: string, amount = 0) => ({ colour: paletteColour(hex), amount });
const plain: Makeup = {
  coverage: 0,
  correction: "Neutral",
  finish: "Satin",
  mascara: pigment("211718"),
  liner: pigment("332122"),
  line: "Fine",
  shadow: pigment("845c59"),
  shade: "Wash",
  blush: pigment("c4565a"),
  placement: "Apples",
  contour: 0,
  highlight: 0,
  lipstick: pigment("aa384c"),
  lipFinish: "Satin",
  gloss: 0,
  freckles: 0,
  mark: "None",
  paint: pigment("743e77"),
  motif: "Stripes",
};

/** Presets expand to ordinary controls. No preset identifier can drift away from an edit. */
export const MAKEUP: Record<MakeupPreset, Makeup> = {
  None: plain,
  Natural: {
    ...plain,
    coverage: 0.14,
    mascara: pigment("412b20", 0.31),
    blush: pigment("d67260", 0.14),
    lipstick: pigment("b8555b", 0.21),
    lipFinish: "Stain",
  },
  Subtle: {
    ...plain,
    coverage: 0.24,
    correction: "Peach",
    mascara: pigment("30201d", 0.45),
    liner: pigment("543329", 0.36),
    shadow: pigment("ad7770", 0.24),
    blush: pigment("dc776b", 0.24),
    highlight: 0.16,
    lipstick: pigment("b9415a", 0.36),
    gloss: 0.19,
  },
  Professional: {
    ...plain,
    coverage: 0.55,
    finish: "Matte",
    mascara: pigment("221b19", 0.66),
    liner: pigment("3b241d", 0.74),
    line: "Defined",
    shadow: pigment("775446", 0.5),
    shade: "Crease",
    blush: pigment("c06159", 0.31),
    placement: "High",
    contour: 0.22,
    lipstick: pigment("9d3e4f", 0.73),
  },
  Evening: {
    ...plain,
    coverage: 0.49,
    finish: "Luminous",
    mascara: pigment("140e16", 0.83),
    liner: pigment("2a182c", 0.91),
    line: "Wing",
    shadow: pigment("652d59", 0.74),
    shade: "Halo",
    blush: pigment("cb5261", 0.38),
    placement: "High",
    contour: 0.34,
    highlight: 0.46,
    lipstick: pigment("ae1635", 0.86),
    gloss: 0.54,
  },
  Dramatic: {
    ...plain,
    coverage: 0.68,
    correction: "Peach",
    mascara: pigment("100c11", 1),
    liner: pigment("120c18", 1),
    line: "Wing",
    shadow: pigment("39204b", 0.94),
    blush: pigment("c33f63", 0.47),
    contour: 0.52,
    highlight: 0.58,
    lipstick: pigment("aa0929", 0.97),
    lipFinish: "Vinyl",
    gloss: 0.75,
  },
  Gothic: {
    ...plain,
    coverage: 0.76,
    correction: "Lavender",
    finish: "Matte",
    mascara: pigment("0a080c", 1),
    liner: pigment("100e14", 1),
    line: "Smoky",
    shadow: pigment("211830", 0.92),
    blush: pigment("952f58", 0.22),
    placement: "High",
    contour: 0.62,
    lipstick: pigment("290c1a", 0.99),
    lipFinish: "Matte",
  },
};

const signatures = new Map(makeups.map((name) => [JSON.stringify(MAKEUP[name]), name]));
export function makeupName(value: Makeup | undefined) {
  if (!value) return "None";
  return signatures.get(JSON.stringify(value)) ?? "Custom";
}

/** Explicit products and removals only. A naturally rosy mouth or a facial
 * mark is anatomy and never an instruction to apply cosmetics. */
export function readMakeup(text: string): Partial<Makeup> | undefined {
  const products =
    /\b(?:(natural|subtle|professional|evening|dramatic|gothic|goth|light|heavy) )?make[- ]?up\b|\b(?:bare[- ]faced|lipstick|lip gloss|mascara|eye[- ]?liner|eye[- ]?shadow|rouge|face paint)\b/gi;
  const out: Partial<Makeup> = {};
  for (const match of text.matchAll(products)) {
    const state = wearingNow(text, match.index);
    if (!state) continue;
    const product = match[0].toLowerCase().replace(/[- ]/g, "");
    if (product === "barefaced" || state === "remove") {
      if (product === "barefaced" || product.endsWith("makeup")) Object.assign(out, plain);
      else if (product === "lipstick") out.lipstick = plain.lipstick;
      else if (product === "lipgloss") out.gloss = 0;
      else if (product === "mascara") out.mascara = plain.mascara;
      else if (product === "eyeliner") out.liner = plain.liner;
      else if (product === "eyeshadow") out.shadow = plain.shadow;
      else if (product === "rouge") out.blush = plain.blush;
      else if (product === "facepaint") out.paint = plain.paint;
      continue;
    }
    const phrase =
      text
        .slice(Math.max(0, match.index - 28), match.index)
        .toLowerCase()
        .split(/[,;.\n]/)
        .at(-1) ?? "";
    if (product.endsWith("makeup")) {
      const look = match[1]?.toLowerCase();
      const preset =
        makeups.find((k) => k.toLowerCase() === look) ??
        (look === "heavy" ? "Dramatic" : look === "goth" ? "Gothic" : "Subtle");
      Object.assign(out, MAKEUP[preset]);
    } else if (product === "lipstick") {
      const hue = /black/.test(phrase)
        ? "21121a"
        : /plum|purple|berry/.test(phrase)
          ? "752247"
          : /pink/.test(phrase)
            ? "de6083"
            : /nude/.test(phrase)
              ? "b16e60"
              : "ae1831";
      out.lipstick = pigment(hue, 0.84);
      if (/matte/.test(phrase)) out.lipFinish = "Matte";
      if (/glossy/.test(phrase)) out.gloss = 0.68;
    } else if (product === "lipgloss") out.gloss = 0.72;
    else if (product === "mascara") out.mascara = pigment("180e12", 0.86);
    else if (product === "eyeliner") {
      out.liner = pigment("161119", 0.92);
      out.line = /wing|cat[- ]eye/.test(phrase) ? "Wing" : "Defined";
    } else if (product === "eyeshadow")
      out.shadow = pigment(
        /blue/.test(phrase) ? "324f8c" : /smok/.test(phrase) ? "362d40" : "7d4849",
        0.75,
      );
    else if (product === "rouge") out.blush = pigment("d4535a", 0.44);
    else if (product === "facepaint") out.paint = pigment("793770", 0.85);
  }
  return Object.keys(out).length ? out : undefined;
}
