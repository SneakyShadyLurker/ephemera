import { z } from "zod";
import { wearingNow } from "./appearance.ts";
import { paletteColour, rgbSchema } from "./pigment.ts";

const ear = ["Stud", "Hoop", "Drop"] as const;
const nose = ["Stud", "Hoop"] as const;
const brow = ["Bar", "Hoop"] as const;
const wrist = ["Bracelet", "Watch"] as const;
const hair = ["Hairpin", "Barrette", "Ribbon", "Scrunchie"] as const;
export const ornaments = {
  Glasses: ["Prescription", "Readers", "Sunglasses"],
  "Left ear": ear,
  "Right ear": ear,
  "Left nose": nose,
  "Right nose": nose,
  "Left brow": brow,
  "Right brow": brow,
  Neck: ["Chain", "Pendant"],
  "Left wrist": wrist,
  "Right wrist": wrist,
  "Left ring": ["Ring"],
  "Right ring": ["Ring"],
  "Left hair": hair,
  "Right hair": hair,
  Headband: ["Headband"],
} as const;
export type AccessorySlot = keyof typeof ornaments;
export const accessorySlots = Object.keys(ornaments) as AccessorySlot[];
export const ACCESSORY_LIMITS = { size: { min: 80, max: 125 }, offset: 16 } as const;
const piece = z.strictObject({
  kind: z.enum(Object.values(ornaments).flat()),
  colour: rgbSchema,
  size: z
    .number()
    .min(ACCESSORY_LIMITS.size.min / 100)
    .max(ACCESSORY_LIMITS.size.max / 100),
  /** Millimetres along the fitted surface, not a world-space translation. */
  offset: z.number().min(-ACCESSORY_LIMITS.offset).max(ACCESSORY_LIMITS.offset),
});
export type Accessory = z.infer<typeof piece>;
/** A missing slot follows the card. Null removes just that piece. */
export const accessoriesSchema = z
  .partialRecord(z.enum(accessorySlots), piece.nullable())
  .refine((value) =>
    accessorySlots.every((slot) => {
      const item = value[slot];
      return !item || ornaments[slot].some((kind) => item.kind === kind);
    }),
  );
export type Accessories = z.infer<typeof accessoriesSchema>;

export function accessory(kind: Accessory["kind"], tint?: string): Accessory {
  const hex =
    tint ??
    (ornaments.Glasses.some((k) => k === kind)
      ? "443338"
      : hair.some((k) => k === kind) || kind === "Headband"
        ? "98394e"
        : "e4ba78");
  return { kind, colour: paletteColour(hex), size: 1, offset: 0 };
}

export function paired(slot: AccessorySlot): AccessorySlot | undefined {
  if (slot.includes(" "))
    return slot.replace(/Left|Right/, (s) => (s === "Left" ? "Right" : "Left")) as AccessorySlot;
}

export function wearing(base?: Accessories, changes?: Accessories | null) {
  const out = { ...base };
  for (const slot of accessorySlots) {
    const item = changes?.[slot];
    if (item === null) delete out[slot];
    else if (item) out[slot] = item;
  }
  return out;
}

const words: [AccessorySlot, Accessory["kind"], RegExp][] = [
  ["Glasses", "Sunglasses", /\bsun[- ]?glasses\b/i],
  ["Glasses", "Readers", /\b(?:reading glasses|a pair of readers)\b/i],
  ["Glasses", "Prescription", /\b(?:eyeglasses|glasses(?! of)|spectacles)\b/i],
  [
    "Left ear",
    "Hoop",
    /\b(?:hoop earrings?|(?<!nose |nostril |brow )hoops|rings? in (?:her |his |their )?(?:(?:left|right) )?ears?)\b/i,
  ],
  ["Left ear", "Drop", /\b(?:dangl(?:e|ing)|drop|chandelier) earrings?\b/i],
  ["Left ear", "Stud", /\b(?:earrings?|ear studs?|pierced ears?)\b/i],
  [
    "Left nose",
    "Hoop",
    /\b(?:(?:nose|nostril) (?:rings?|hoops?)|ring in (?:her |his |their )?(?:nose|nostril))\b/i,
  ],
  ["Left nose", "Stud", /\b(?:nose|nostril) (?:studs?|piercings?)\b/i],
  ["Left brow", "Bar", /\b(?:eye)?brow (?:piercings?|bars?|studs?)\b/i],
  ["Left brow", "Hoop", /\b(?:eye)?brow (?:rings?|hoops?)\b/i],
  ["Neck", "Pendant", /\b(?:pendant|locket)\b/i],
  ["Neck", "Chain", /\b(?:necklace|neck chain|choker)\b/i],
  ["Left wrist", "Bracelet", /\b(?:bracelet|bangle)\b/i],
  [
    "Left wrist",
    "Watch",
    /\b(?:wristwatch|(?:gold|silver|black|leather) watch|watch(?= on (?:her |his |their )?(?:(?:left|right) )?wrist)|(?<=(?:wears?|wearing|put on|took off|removed) (?:a|her|his|their) )watch)\b/i,
  ],
  [
    "Left ring",
    "Ring",
    /\b(?:wedding|engagement|finger|gold|silver|diamond|her|his|their) ring(?! tone)\b/i,
  ],
  ["Left hair", "Barrette", /\b(?:barrette|hair ?clip)\b/i],
  ["Left hair", "Hairpin", /\bhair ?pin\b/i],
  ["Left hair", "Ribbon", /\b(?:hair (?:ribbon|bow)|ribbon (?:in|on) (?:her|his|their) hair)\b/i],
  ["Left hair", "Scrunchie", /\bscrunchie\b/i],
  ["Headband", "Headband", /\bheadband\b/i],
];
const tints: Record<string, string> = {
  gold: "e4ba78",
  silver: "ced1d6",
  black: "25232a",
  red: "a72c44",
  pearl: "f4e5cf",
  blue: "375581",
};

/** Read the accessory in its own clause so a silver watch doesn't colour
 * the adjacent gold hoops. One-sided jewellery stays one-sided. */
export function readAccessories(text: string): Accessories | undefined {
  const out: Accessories = {};
  // Keep the original position so "took off" or "used to wear" can
  // govern the entire list, while each piece has its own side and tint.
  for (const { 0: phrase, index } of text.matchAll(/(?:(?!\band\b)[^,;.\n])+/gi)) {
    const seen = new Set<AccessorySlot>();
    for (const [site, kind, pattern] of words) {
      const match = pattern.exec(phrase);
      if (!match || seen.has(site)) continue;
      if (
        kind === "Ring" &&
        /\b(?:eyes?|iris(?:es)?|pupils?|limbal|ears?|nose|nostril|brow)\b/i.test(phrase) &&
        !/\b(?:wedding|engagement|finger)\b/i.test(phrase)
      )
        continue;
      const state = wearingNow(text, index + match.index);
      if (!state) continue;
      seen.add(site);
      const tint = phrase.match(/\b(gold|silver|black|red|pearl|blue)\b/i)?.[0].toLowerCase();
      const item = state === "remove" ? null : accessory(kind, tint ? tints[tint] : undefined);
      const other = paired(site);
      const side = phrase.match(/\b(left|right)\b/i)?.[0].toLowerCase();
      if (other && side === "right") out[other] = item;
      else {
        out[site] = item;
        if (other && !side && site === "Left ear") out[other] = item;
      }
    }
  }
  return Object.keys(out).length ? out : undefined;
}
