import { z } from "zod";
import { castKey, sameDetail } from "../cast/key.ts";
import { CAST_LIMITS } from "../cast/limits.ts";
import type { CastAnchor, CastSheetEntry } from "../cast/register.ts";
import { readMemoryCastLine } from "../memory/cast.ts";
import type { MemoryNotebook } from "../memory/memory.ts";
import { accessoriesSchema, accessorySlots, readAccessories, wearing } from "./accessories.ts";
import { boundWeightForHeight } from "./anthropometry.ts";
import { appearanceCues, isNippleAppearanceNoun, REMOVED } from "./appearance.ts";
import {
  beforePhysicalChange,
  DEFAULT_IMPLANT_ML,
  physicalStatements,
  readPregnancy,
} from "./conditions.ts";
import { BEARINGS, readBearing } from "./gestures.ts";
import {
  changedHair,
  cutFor,
  dressingSchema,
  hairAtLength,
  isHairAttribute,
  wornLength,
} from "./hair.ts";
import { breastSplit, readBreasts } from "./intimate.ts";
import {
  MAKEUP,
  type Makeup,
  makeupField,
  makeupName,
  makeupSchema,
  readMakeup,
} from "./makeup.ts";
import {
  copyIris,
  describeEyes,
  eyePair,
  hairPigment,
  readEyeColour,
  readEyeSides,
  readHairColour,
  sameIris,
  sameRgb,
} from "./pigment.ts";
import { type FigureUserOverrides, hairSchema, irisSchema, toRgb } from "./profile.ts";
import {
  breastFromBustGirth,
  breastVolumes,
  cardMeasurements,
  currentMeasurements,
  estimatedBand,
  heldGirths,
  readBust,
  readWeight,
} from "./read.ts";
import { sculptValues } from "./sculpt.ts";
import {
  breastVolumeFor,
  breastVolumeLabel,
  canShowFigure,
  FIGURE_RANGE,
  type FigureSpec,
  type Iris,
  sideOf,
} from "./spec.ts";
import { castOwners, namedStatements } from "./statements.ts";
import { bustInWords } from "./words.ts";

// The notebook projection contains only bounded measurements, colours and named changes.
// Omission leaves an earlier layer alone. Null explicitly ends a change.
const measurement = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const implant = z.strictObject({ ml: measurement.exactOptional() }).nullable().exactOptional();
const canonicalCup = /^EU (?:\d{2,3}(?:AA|[A-Z])|(?:AA|[A-Z]) cup)$/;
const figureDevelopmentSchema = z.strictObject({
  bearing: z.enum(BEARINGS).exactOptional(),
  accessories: accessoriesSchema.exactOptional(),
  makeup: makeupSchema.partial().exactOptional(),
  eyes: z
    .strictObject({
      left: irisSchema.exactOptional(),
      right: irisSchema.exactOptional(),
    })
    .exactOptional(),
  hair: z
    .strictObject({
      style: hairSchema.shape.style,
      condition: hairSchema.shape.condition,
      length: hairSchema.shape.length.exactOptional(),
      sides: hairSchema.shape.sides.exactOptional(),
      tie: hairSchema.shape.tie.exactOptional(),
      curl: hairSchema.shape.curl.exactOptional(),
      parting: hairSchema.shape.parting.exactOptional(),
      fringe: hairSchema.shape.fringe.exactOptional(),
      root: hairSchema.shape.root.exactOptional(),
      tip: hairSchema.shape.tip.exactOptional(),
      dye: hairSchema.shape.dye,
      dressing: dressingSchema.pick({ diameter: true, oil: true, charge: true }).exactOptional(),
    })
    .exactOptional(),
  pregnancy: z
    .strictObject({
      weeks: z.number().int().min(1).max(42),
      estimated: z.boolean(),
      unspecified: z.literal(true).exactOptional(),
    })
    .nullable()
    .exactOptional(),
  chest: z
    .strictObject({
      augmented: z.boolean(),
      removed: z.literal(true).exactOptional(),
      addedMl: measurement.exactOptional(),
      sides: z.strictObject({ left: implant, right: implant }).exactOptional(),
      totalMl: measurement.exactOptional(),
      estimatedMl: measurement.exactOptional(),
      cup: z.string().regex(canonicalCup).exactOptional(),
      girth: measurement.exactOptional(),
    })
    .nullable()
    .exactOptional(),
  waist: measurement.exactOptional(),
  /** Stage of an earlier waist, including zero before a pregnancy. */
  waistAtWeek: z.number().int().min(0).max(42).exactOptional(),
  hips: measurement.exactOptional(),
  weight: measurement.exactOptional(),
});

export type FigureDevelopment = z.infer<typeof figureDevelopmentSchema>;

export const figureMemorySchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  sheetRevision: z.number().int(),
  changes: z.array(figureDevelopmentSchema.extend({ id: z.uuid() })).max(CAST_LIMITS.sheetEntries),
});

type Chest = NonNullable<FigureDevelopment["chest"]>;

/** Project only procedure state and quantities. A missing dose is distinct
 * from a removal, even when the previous dose is known. */
function implantChange({
  sideImplants,
  augmented,
  implantMl,
}: ReturnType<typeof breastVolumes>): FigureDevelopment["chest"] {
  if (sideImplants) {
    const sides: NonNullable<Chest["sides"]> = {};
    for (const side of ["left", "right"] as const) {
      const current = sideImplants[side];
      if (current !== undefined)
        sides[side] = current === null ? null : current.ml === undefined ? {} : { ml: current.ml };
    }
    return { augmented: !!(sides.left || sides.right), sides };
  }
  if (augmented === false) return null;
  if (augmented) return { augmented, ...(implantMl === undefined ? {} : { addedMl: implantMl }) };
}

function implantAt(chest: FigureDevelopment["chest"], side: "left" | "right") {
  if (chest === null || chest?.removed) return null;
  if (chest?.sides) return chest.sides[side];
  if (chest?.augmented) return chest.addedMl === undefined ? {} : { ml: chest.addedMl };
}

function measuredChest(chest: Chest) {
  return (
    chest.cup !== undefined ||
    chest.girth !== undefined ||
    chest.totalMl !== undefined ||
    chest.addedMl !== undefined
  );
}

function mergeChest(previous: FigureDevelopment["chest"], next: Chest | null) {
  if (!next || next.removed) return next;
  if (next.sides) {
    const sides = { ...next.sides };
    for (const side of ["left", "right"] as const) {
      const prior = implantAt(previous, side);
      const update = sides[side];
      if (
        prior !== undefined &&
        (update === undefined || (prior && update && update.ml === undefined))
      )
        sides[side] = prior;
    }
    return { ...next, sides, augmented: !!(sides.left || sides.right) };
  }
  if (!next.augmented && previous?.sides)
    return { ...next, sides: previous.sides, augmented: previous.augmented };
  if (!next.augmented && (previous === null || previous?.removed))
    return { ...next, removed: true as const };
  if (!previous?.augmented) return next;
  if (measuredChest(next) || (next.estimatedMl !== undefined && !measuredChest(previous)))
    return { ...next, augmented: true };
  return previous;
}

/** A later measurement replaces a size, without undoing a procedure.
 * Repeating an existing condition without detail must not reset its stage
 * or its known implant size. A recorded end clears it explicitly. */
export function mergeFigureChanges(
  ...sources: (FigureDevelopment | undefined)[]
): FigureDevelopment {
  const result: FigureDevelopment = {};
  for (const change of sources) {
    if (!change) continue;
    const { pregnancy, chest, waist, hips, weight } = change;
    if (pregnancy !== undefined && !(pregnancy?.unspecified && result.pregnancy)) {
      const previous = result.pregnancy?.weeks ?? 0;
      const next = pregnancy?.weeks ?? 0;
      if (result.waist !== undefined && previous !== next) {
        const measured = result.waistAtWeek ?? previous;
        // Never relabel a pre-existing tape as a new measurement. If the
        // stage that produced it is past, release it on a reset or birth.
        if (measured > next) delete result.waist;
        if (measured < next) result.waistAtWeek = measured;
        else delete result.waistAtWeek;
      }
      result.pregnancy = pregnancy;
    }
    if (chest !== undefined) result.chest = mergeChest(result.chest, chest);
    if (waist !== undefined) {
      result.waist = waist;
      if (change.waistAtWeek === undefined) delete result.waistAtWeek;
      else result.waistAtWeek = change.waistAtWeek;
    }
    if (change.bearing) result.bearing = change.bearing;
    if (change.accessories) result.accessories = { ...result.accessories, ...change.accessories };
    if (change.makeup) result.makeup = { ...result.makeup, ...change.makeup };
    if (change.eyes) result.eyes = { ...result.eyes, ...change.eyes };
    if (change.hair) {
      // Keep a previous dye through a haircut. Start new cuts at their own measurements.
      let prior = result.hair;
      const { style, length } = change.hair;
      if (prior && (length !== undefined || (style && !isHairAttribute(style)))) {
        const { root, tip, dye } = prior;
        prior = { ...(root && { root }), ...(tip && { tip }), ...(dye && { dye }) };
      }
      const hair = { ...prior, ...change.hair };
      if (change.hair.tip && !change.hair.dye) delete hair.dye;
      if (change.hair.dressing && prior?.dressing)
        hair.dressing = { ...prior.dressing, ...change.hair.dressing };
      if (
        !change.hair.style &&
        change.hair.tie &&
        hair.style &&
        change.hair.tie !== cutFor(hair.style).tie
      )
        delete hair.style;
      result.hair = hair;
    }
    if (hips !== undefined) result.hips = hips;
    if (weight !== undefined) result.weight = weight;
  }
  return result;
}

const lookFields = ["hair", "eyes", "face", "skin", "personality"] as const;
const measurements = ["build", "weight", "breasts"] as const;
export const FIGURE_CHANGE_FIELDS = [...lookFields, ...measurements] as const;
type PhysicalFields = Partial<Pick<CastAnchor, (typeof FIGURE_CHANGE_FIELDS)[number]>>;

function readChange(
  text: string,
  gender: CastAnchor["gender"],
  field?: keyof PhysicalFields,
): FigureDevelopment {
  const result: FigureDevelopment = {};
  const accessories = readAccessories(text);
  if (accessories) result.accessories = accessories;
  const makeup = readMakeup(text);
  if (makeup) result.makeup = makeup;
  const condition = readPregnancy(text, gender);
  if (condition !== undefined) result.pregnancy = condition?.stage ?? null;
  for (const clause of physicalStatements(text)) {
    const resized =
      condition !== undefined ||
      /^has (?:an? )?\d/i.test(clause) ||
      /^(?:waist|hips|bust|bra|breasts?|chest)\s*(?:(?:is|are|measures?)\b|[:=])/i.test(clause) ||
      /\b(?:now|changed|grew|grown to|(?:went|gone) from|increased|reduced|down|up|new|larger|smaller|current(?:ly)?|weighs?|weight (?:is|of))\b/i.test(
        clause,
      );
    const current = currentMeasurements(clause);
    const measures = cardMeasurements(current, field === "breasts" ? "field" : "prose");
    const { volume } = measures;
    const procedure = implantChange(measures);
    if (procedure === undefined && !resized && !field) continue;
    if (procedure === null) result.chest = null;
    if (
      procedure ||
      field === "breasts" ||
      (resized &&
        (/\b(?:bust|breasts?|chest|bra|cups?)\b/i.test(clause) || readBust(current, 75, "prose")))
    ) {
      // A replacement field can say "from ... to ...". Read the destination.
      const destination =
        current.split(/\b(?:now|resulting in|final size|increased to)\b/i).at(-1) ?? current;
      const size = readBust(destination, 75, field === "breasts" || procedure ? "field" : "prose");
      const cup = size?.eu && canonicalCup.test(size.eu) ? size.eu : undefined;
      if (procedure || cup || volume !== undefined || measures.bustGirth !== null) {
        const estimatedMl =
          procedure?.augmented &&
          !procedure.sides &&
          !cup &&
          volume === undefined &&
          procedure.addedMl === undefined &&
          measures.bustGirth === null
            ? bustInWords(
                appearanceCues(destination)
                  .filter(({ field, noun }) => field === "breasts" && !isNippleAppearanceNoun(noun))
                  .map(({ phrase }) => phrase)
                  .join(", "),
              )
            : undefined;
        result.chest = mergeChest(result.chest, {
          ...(procedure ?? { augmented: false }),
          ...(cup ? { cup } : {}),
          ...(volume === undefined ? {} : { totalMl: volume }),
          ...(estimatedMl === undefined ? {} : { estimatedMl }),
          ...(measures.bustGirth === null ? {} : { girth: measures.bustGirth }),
        });
      }
    }
    const recent =
      /\b(?:now|currently)\s+(?:at |down to |up to )?(\d{2,3}(?:[.,]\d+)?[- ]?(?:kg|kilo(?:gram)?s?|pounds?|lbs?)\b.*)/i.exec(
        current,
      )?.[1];
    const weight =
      measures.weight ??
      (recent && !/\b(?:heavier|lighter|more|less|gained|lost|bag|lift)\b/i.test(recent)
        ? readWeight(recent)
        : field === "weight"
          ? readWeight(current)
          : undefined);
    if (
      weight !== undefined &&
      (field === "weight" || /\b(?:weighs?|weight|weighing|now|currently)\b/i.test(clause))
    )
      result.weight = weight;
    if (measures.waist !== undefined) result.waist = measures.waist;
    if (measures.hips !== undefined) result.hips = measures.hips;
  }
  // Bad quantities in a notebook or a cast field cannot poison a valid
  // profile response or reach the renderer.
  return figureDevelopmentSchema.safeParse(result).data ?? {};
}

/** The cast keeper writes a complete replacement field. A discovery without
 * a change cue can be a rough description of the same original measurement. */
export function castFigureChanges(
  fields: PhysicalFields & { gender?: CastAnchor["gender"] },
  replacement = false,
  card?: Pick<CastAnchor, "hair" | "eyes">,
): FigureDevelopment {
  const look: FigureDevelopment = {};
  // A routine sighting of "brown hair" must not repaint a fitted portrait.
  // Read only a confirmed replacement or an explicit present change.
  const changed = (text?: string, worn = false) => {
    if (
      !text ||
      /\b(?:hidden|covered|concealed)\b/i.test(text) ||
      (!worn && /\b(?:wants?|plans?|might|could|would|will|not)\b/i.test(text))
    )
      return;
    if (
      !replacement &&
      !/\b(?:now|changed to|freshly (?:dyed|cut)|newly (?:dyed|cut))\b/i.test(text) &&
      !(worn && REMOVED.test(text))
    )
      return;
    // Drop the former attribute, keeping the side in "right eye was blue,
    // now green" and the cut in "wet French braid, now dyed copper".
    return text
      .replace(
        /\b(?:previously|formerly|used to|was|were)\b[^,;()]*?(?:[,;]\s*)?(?=\b(?:now|changed to|(?:freshly|newly) (?:dyed|cut))\b|[,;()]|$)/gi,
        " ",
      )
      .trim();
  };
  const bearing = readBearing(changed(fields.personality) ?? "");
  if (bearing) look.bearing = bearing;
  // Cosmetics and jewellery read negation per product. A phrase like
  // "not wearing lipstick" must never change iris or hair pigment.
  const face = [fields.face, fields.skin, fields.eyes]
    .map((text) => changed(text, true))
    .join("\n");
  const makeup = readMakeup(face);
  if (makeup) look.makeup = makeup;
  const hair = changed(fields.hair);
  const accessories = readAccessories([face, changed(fields.hair, true)].join("\n"));
  if (accessories) look.accessories = accessories;
  if (hair) {
    const { root, tip, dye } = readHairColour(hair);
    // A sighting that repeats the roots can omit the coloured ends.
    const original = card?.hair && root ? readHairColour(card.hair) : undefined;
    const ends =
      tip ??
      (root && original?.root && sameRgb(root, original.root) ? original.tip : undefined) ??
      root;
    const update = {
      ...changedHair(hair),
      ...(root ? { root: toRgb(root) } : {}),
      ...(ends ? { tip: toRgb(ends) } : {}),
      ...(dye ? { dye } : {}),
    };
    if (Object.keys(update).length) look.hair = update;
  }
  const eyes = changed(fields.eyes);
  if (eyes) {
    const { left, right } = readEyeSides(eyes);
    const original = card?.eyes ? readEyeColour(card.eyes) : undefined;
    // Keep an unmentioned outer rim when the centre is unchanged.
    const iris = (next: Iris, prior?: Iris) =>
      copyIris(
        prior && sameRgb(prior.inner, next.inner) && !/\b(?:rim|ring)s?\b/i.test(eyes)
          ? prior
          : next,
      );
    if (left || right)
      look.eyes = {
        ...(left && { left: iris(left, original) }),
        ...(right && { right: iris(right, original?.right ?? original) }),
      };
    else if (!original?.right || /\bboth\b/i.test(eyes)) {
      // A single colour in a shorter account cannot replace a known pair
      // unless the change explicitly covers both eyes.
      const both = readEyeColour(eyes);
      if (both)
        look.eyes = { left: iris(both, original), right: iris(both, original?.right ?? original) };
    }
  }
  return mergeFigureChanges(
    look,
    ...measurements.map((key) => {
      const text = fields[key];
      return text
        ? readChange(text, fields.gender ?? "other", replacement ? key : undefined)
        : undefined;
    }),
  );
}

function dropRepeated<T extends object>(details: T, card: T) {
  for (const part of Object.keys(details) as (keyof T)[]) {
    if (JSON.stringify(details[part]) === JSON.stringify(card[part])) delete details[part];
  }
  return Object.keys(details).length === 0;
}

/** A whole field can restore the card over an earlier notebook look.
 * A detail such as "copper tips" changes just that part of the look. */
export function changesFromCard(
  anchor: CastAnchor,
  sightings: PhysicalFields,
  replacements: PhysicalFields,
  previous: FigureDevelopment = {},
) {
  const prior = mergeFigureChanges(previous);
  const fields = { ...replacements };
  // Remove a restored field before reading the other replacements so a
  // fresh product in another field still wins in the same update.
  for (const key of lookFields) {
    const text = fields[key];
    if (!text || !sameDetail(text, anchor[key])) continue;
    delete fields[key];
    if (key === "personality") delete prior.bearing;
    if (key === "hair" || key === "eyes") delete prior[key];
    if (prior.makeup && (key === "face" || key === "skin" || key === "eyes")) {
      const stated = readMakeup(text);
      for (const product of Object.keys(prior.makeup) as (keyof Makeup)[]) {
        if (makeupField(product) === key || stated?.[product] !== undefined)
          delete prior.makeup[product];
      }
      if (!Object.keys(prior.makeup).length) delete prior.makeup;
    }
    // Restoring a face must not take off a watch or undo a new hair clip.
    if (prior.accessories && key !== "personality") {
      const stated = readAccessories(text);
      for (const slot of accessorySlots) {
        if (
          stated?.[slot] !== undefined ||
          (key === "face" && /Glasses| ear| nose| brow/.test(slot)) ||
          (key === "hair" && (slot === "Headband" || slot.endsWith(" hair")))
        )
          delete prior.accessories[slot];
      }
      if (!Object.keys(prior.accessories).length) delete prior.accessories;
    }
  }
  const change = mergeFigureChanges(
    prior,
    castFigureChanges({ ...sightings, gender: anchor.gender }, false, anchor),
    castFigureChanges({ ...fields, gender: anchor.gender }, true, anchor),
  );
  // Diff after layering so a correction can cancel a single remembered
  // colour without repainting a portrait with the card's words.
  const { hair, eyes, makeup, accessories, bearing } = change;
  const before =
    hair || eyes || makeup || accessories || bearing
      ? castFigureChanges(Object.fromEntries(lookFields.map((key) => [key, anchor[key]])), true)
      : {};
  if (bearing && before.bearing === bearing) delete change.bearing;
  if (makeup && before.makeup && dropRepeated(makeup, before.makeup)) delete change.makeup;
  if (accessories && before.accessories && dropRepeated(accessories, before.accessories))
    delete change.accessories;
  if (hair && before.hair) {
    // A replacement cut supplies new defaults. Retain every stated shape
    // detail, even a trim or tie that happens to match the original.
    const recut =
      (hair.length !== undefined && hair.length !== before.hair.length) ||
      (hair.style && !isHairAttribute(hair.style) && hair.style !== before.hair.style);
    for (const key of Object.keys(hair) as (keyof typeof hair)[]) {
      if (recut && !["root", "tip", "dye", "condition", "dressing"].includes(key)) continue;
      if (JSON.stringify(hair[key]) === JSON.stringify(before.hair[key])) delete hair[key];
    }
    if (!Object.keys(hair).length) delete change.hair;
  }
  if (eyes && before.eyes) {
    const { left, right } = before.eyes;
    if (left && eyes.left && sameIris(left, eyes.left)) delete eyes.left;
    if (right && eyes.right && sameIris(right, eyes.right)) delete eyes.right;
    if (!eyes.left && !eyes.right) delete change.eyes;
  }
  return { change, fromCast: JSON.stringify(change) !== JSON.stringify(previous) };
}

/** Read the current notebook only. Historical summaries, plans and relationship
 * lines can mention a condition long after it ends. Resolve against the full
 * cast before excluding hidden people, so an ambiguous first name stays so. */
export function notebookFigureChanges(
  entries: readonly CastSheetEntry[],
  notebook: MemoryNotebook,
) {
  const owners = castOwners(entries, (entry) => [entry.anchor.name, ...entry.aka]);
  const changes = new Map<string, FigureDevelopment>();
  const merge = (id: string, change: FigureDevelopment) => {
    if (Object.keys(change).length) changes.set(id, mergeFigureChanges(changes.get(id), change));
  };
  for (const line of notebook.cast) {
    const saved = readMemoryCastLine(line);
    if (!saved) continue;
    const entry = owners.get(castKey(saved.name));
    if (!entry) continue;
    const fields: PhysicalFields = {};
    const replacements: PhysicalFields = {};
    for (const key of FIGURE_CHANGE_FIELDS) {
      const known = saved.known?.[key];
      const text = known === true ? saved[key] : known;
      if (!text) continue;
      // The archivist writes a card subject's known look as text. True
      // means the same thing when the line also contains the anchor.
      if (lookFields.some((field) => field === key)) replacements[key] = text;
      else fields[key] = text;
    }
    merge(entry.id, changesFromCard(entry.anchor, fields, replacements).change);
  }
  const names = [...owners.keys()].sort((a, b) => b.length - a.length);
  for (const text of [...notebook.facts, notebook.situation]) {
    for (const { owner, predicate } of namedStatements(text, names)) {
      const entry = owners.get(owner);
      if (!entry) continue;
      // Require a direct statement about this person, not someone they
      // mentioned, met or speculated about.
      if (
        !/^(?:(?:wears|put on|took off|washed off|is|was(?=.*\b(?:now|(?:but|and) (?:has|gave|delivered|miscarried))\b)|has|had|got|underwent|received|recently|now|currently|just|gave|delivered|miscarried|terminated|suffered|experienced|ended|no longer|postpartum|pregnant|pregnancy|expecting|entered (?=(?:(?:the|her|their) )?\w+ trimester\b)|weighs?|weight|body|waist|hips|bra|bust|chest|breasts?|implants?|augmented|removed|in her|breast augmentation)\b|\d+[- ](?:weeks?|months?))/i.test(
          predicate,
        )
      )
        continue;
      const lead = beforePhysicalChange(predicate);
      if (
        /\b(?:friend|mother(?! of\b)|daughter|partner|sister|wife|girlfriend|another|someone|who|whose|that|told|asked|about(?!\s+(?:\d|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty))|with|knows|learned|helping|assist(?:s|ed|ing)?|perform(?:s|ed|ing)?|operat(?:es|ed|ing)|recommend(?:s|ed|ing)?|caring|seeing|heard|treating|visiting|dating|her own|says?|said|met)\b|\{\{user\}\}/i.test(
          lead,
        )
      )
        continue;
      merge(entry.id, readChange(predicate, entry.anchor.gender));
    }
  }
  return Array.from(changes, ([id, change]) => ({ id, ...change }));
}

/** A card can itself describe a current pregnancy. Its sizes, including any
 * augmentation, already contributed to the base reading. */
export function cardFigureChanges(entry: CastSheetEntry, appearance: string): FigureDevelopment {
  const card = readPregnancy(appearance, entry.anchor.gender);
  const sheet = readPregnancy(entry.anchor.build, entry.anchor.gender);
  const current =
    card === undefined || (card && "unspecified" in card.stage && sheet) ? sheet : card;
  const result: FigureDevelopment = current ? { pregnancy: current.stage } : {};
  const measured = breastVolumes(appearance);
  const chest =
    measured.augmented === undefined && !measured.sideImplants
      ? breastVolumes(entry.anchor.breasts, "field")
      : measured;
  const procedure = implantChange(chest);
  if (procedure?.augmented) result.chest = procedure;
  return result;
}

/**
 * Always project from the same saved reading. No value here is an edit or
 * part of the stored figure. Only the renderer and its facts see this copy.
 */
export function developFigure(
  base: FigureSpec,
  change: FigureDevelopment,
  locks: FigureUserOverrides = {},
  card: FigureDevelopment = {},
):
  | {
      spec: FigureSpec;
      current: string;
      currentColours: { eyes: boolean; hair: boolean };
    }
  | undefined {
  if (!canShowFigure(base)) return;
  const notes: string[] = [];
  const currentColours = { eyes: false, hair: false };
  const hide = new Set<string>();
  const { pregnancy, chest } = change;
  const waist = locks.waist === undefined && locks.waistCm === undefined ? change.waist : undefined;
  const hips = locks.hips === undefined && locks.hipsCm === undefined ? change.hips : undefined;
  const cardWeeks = card.pregnancy?.weeks ?? 0;
  const ended = cardWeeks > 0 && pregnancy === null;
  const changedStage = cardWeeks > 0 && pregnancy !== undefined && pregnancy?.weeks !== cardWeeks;
  const unlocked = locks.waist === undefined && locks.proportions?.belly === undefined;
  const fixedWaist = locks.waistCm !== undefined;
  // A stated waist already includes the pregnancy on the card. Grow from
  // there, or release that measurement when the stage no longer applies.
  const cardWaistStage = base.girths?.waist === undefined ? 0 : cardWeeks;
  const releaseWaist =
    !fixedWaist && unlocked && changedStage && (pregnancy?.weeks ?? 0) < cardWaistStage;
  // A manual circumference is the target at every stage, including after birth.
  const measured = fixedWaist
    ? pregnancy?.weeks
    : waist !== undefined
      ? (change.waistAtWeek ?? pregnancy?.weeks)
      : releaseWaist
        ? undefined
        : cardWaistStage;
  // Even an exact tape needs the right contour. Tell the rest fitter at
  // which stage it was measured, so it only adds subsequent growth.
  const grow = pregnancy && unlocked;
  const spec: FigureSpec = {
    ...base,
    ...(grow ? { pregnancyWeeks: pregnancy.weeks } : {}),
    ...(grow && measured ? { measuredPregnancyWeeks: measured } : {}),
  };
  if (change.bearing && !locks.bearing && change.bearing !== (base.bearing ?? "Neutral")) {
    spec.bearing = change.bearing;
    notes.push(`${change.bearing} posture`);
  }
  if (change.accessories) {
    const changes = { ...change.accessories };
    for (const slot of accessorySlots)
      if (locks.accessories?.[slot] !== undefined) delete changes[slot];
    const current = wearing(base.accessories, changes);
    if (JSON.stringify(current) !== JSON.stringify(base.accessories ?? {})) {
      spec.accessories = current;
      for (const slot of accessorySlots) {
        const item = changes[slot];
        if (item || (item === null && base.accessories?.[slot]))
          notes.push(item ? `${slot} · ${item.kind}` : `Removed ${slot.toLowerCase()}`);
      }
    }
  }
  if (change.makeup && !locks.makeup) {
    const makeup = makeupSchema.parse({ ...MAKEUP.None, ...base.makeup, ...change.makeup });
    if (JSON.stringify(makeup) !== JSON.stringify(base.makeup ?? MAKEUP.None)) {
      spec.makeup = makeup;
      const name = makeupName(makeup);
      notes.push(name === "None" ? "No makeup" : `${name} makeup`);
    }
  }
  if ((change.eyes?.left || change.eyes?.right) && !locks.eyeColour) {
    const left = change.eyes.left ?? base.eyes;
    const right = change.eyes.right ?? base.eyes.right ?? base.eyes;
    if (!sameIris(left, base.eyes) || !sameIris(right, base.eyes.right ?? base.eyes)) {
      spec.eyes = eyePair(left, right);
      currentColours.eyes = true;
      notes.push(`Eyes · ${describeEyes(spec.eyes)}`);
    }
  }
  if (change.hair) {
    const { style, root, tip, dye, condition, dressing, ...shape } = change.hair;
    const cut =
      style && !locks.hairstyle
        ? { style, ...(!isHairAttribute(style) && cutFor(style)) }
        : undefined;
    const tying = !locks.hairstyle && shape.tie !== undefined && shape.tie !== base.hair.tie;
    // A length alone describes a fresh loose cut. Do not copy a shaved
    // nape, braids or the old style name onto it. Explicit trims win below.
    const named = cut?.length !== undefined;
    const recut =
      !locks.hairstyle && !named && shape.length !== undefined && locks.hair?.length === undefined;
    const uniform = named && cut.sides === cut.length;
    const hair = hairAtLength({
      ...base.hair,
      ...cut,
      ...(recut || (uniform && shape.length !== undefined) ? { sides: shape.length } : {}),
      ...(recut ? { locks: false, tie: "loose" as const } : {}),
      ...(tying && shape.tie && !named ? { length: wornLength(base.hair.length, shape.tie) } : {}),
      ...(!locks.hairstyle ? shape : {}),
      ...(condition && !locks.hairCondition ? { condition } : {}),
      ...(root && !locks.hairColour ? { root } : {}),
      ...(tip && !locks.hairColour ? { tip } : {}),
      ...(dye && !locks.hairColour ? { dye } : {}),
      ...locks.hair,
      ...(base.hair.dressing || dressing
        ? { dressing: { ...base.hair.dressing, ...dressing, ...locks.hair?.dressing } }
        : {}),
    });
    if (!locks.hairColour && !dye && tip && !sameRgb(tip, base.hair.tip)) delete hair.dye;
    // A shaved head or a locked length can prevent the requested tie.
    // Retire the old style only when the fitted hair actually changed.
    const retied = tying && !named && hair.tie !== base.hair.tie;
    if (retied) hair.locks = false;
    if ((retied && !cut) || (recut && hair.style && !isHairAttribute(hair.style)))
      delete hair.style;
    if (JSON.stringify(hair) !== JSON.stringify(base.hair)) {
      currentColours.hair =
        !sameRgb(hair.root, base.hair.root) ||
        !sameRgb(hair.tip, base.hair.tip) ||
        JSON.stringify(hair.dye) !== JSON.stringify(base.hair.dye);
      if (!sameRgb(hair.root, base.hair.root))
        spec.naturalHair = base.naturalHair ?? base.hair.root;
      spec.hair = hair;
      notes.push(
        hair.length === 0
          ? "Shaved"
          : [
              hair.style ?? "Hair",
              hairPigment(hair),
              hair.condition && hair.condition !== "Dry" ? hair.condition.toLowerCase() : undefined,
            ]
              .filter(Boolean)
              .join(", "),
      );
    }
  }
  if (changedStage) hide.add("build");
  if (ended) notes.push("Pregnancy ended");
  if (change.weight !== undefined && locks.weight === undefined) {
    const { weight, clamped } = boundWeightForHeight(change.weight, base.height);
    if (weight !== base.weight) {
      spec.weight = weight;
      notes.push(`${weight} kg${clamped ? " (estimated)" : ""}`);
      hide.add("weight");
    }
  }
  if (waist !== undefined || hips !== undefined || releaseWaist) {
    spec.girths = heldGirths(
      waist ?? (releaseWaist ? undefined : base.girths?.waist),
      hips ?? base.girths?.hips,
    );
    hide.add("build");
    if (waist !== undefined || hips !== undefined) notes.push("Updated measurements");
  }
  if (pregnancy) {
    if (grow && !measured) hide.add("build");
    notes.push(`Pregnancy · ${pregnancy.estimated ? "about " : ""}${pregnancy.weeks} weeks`);
    if (!unlocked) notes.push("abdomen locked");
  }
  const original = base.intimate.breasts;
  const procedure = (side: "left" | "right") => {
    const prior = implantAt(card.chest, side);
    const current = implantAt(chest, side);
    const profile = sideOf(original, side === "left" ? 1 : -1);
    const present =
      prior !== undefined
        ? prior !== null
        : profile.shape === "augmented" && locks.intimate?.breastShape === undefined;
    const removed = present && current === null;
    const added = !present && !!current;
    const previousMl = present ? (prior?.ml ?? DEFAULT_IMPLANT_ML) : 0;
    const nextMl = removed ? 0 : (current?.ml ?? (added ? DEFAULT_IMPLANT_ML : previousMl));
    return {
      side,
      added,
      removed,
      delta: nextMl - previousMl,
      estimated: added && current?.ml === undefined,
    };
  };
  const left = procedure("left");
  const right = procedure("right");
  const removed = left.removed || right.removed;
  const added = left.added || right.added;
  const hasBust = base.male < 0.75;
  const girth =
    chest?.girth === undefined ? null : Math.max(FIGURE_RANGE.bustGirth[0], chest.girth);
  // A chest tape still constrains the torso when the profile has no
  // breast volume. Apply the same body threshold as the editor.
  if (
    !hasBust &&
    girth !== null &&
    locks.proportions?.bustGirth === undefined &&
    girth !== base.proportions.bustGirth
  ) {
    spec.proportions = { ...base.proportions, bustGirth: girth };
    hide.add("build");
    notes.push(
      `Chest ${Number(girth.toFixed(2))} cm${girth === chest?.girth ? "" : " (estimated)"}`,
    );
  }
  if (
    hasBust &&
    (pregnancy || ended || chest || removed) &&
    locks.breast === undefined &&
    locks.proportions?.bustGirth === undefined
  ) {
    const band =
      spec.proportions.underbustGirth ?? estimatedBand(spec.weight / (spec.height / 100) ** 2);
    const cup = chest?.cup ? readBust(chest.cup, band) : undefined;
    // A stated final size includes the implant. An implant volume by
    // itself is additive. Never stack it on an already augmented baseline.
    const final =
      chest?.totalMl ??
      cup?.ml ??
      (girth === null ? chest?.estimatedMl : breastFromBustGirth(girth, band));
    // A card measurement includes growth up to that stage. When the
    // pregnancy ends, estimate the earlier size from the same curve.
    const measuredOnCard =
      base.facts.some(({ key, from }) => key === "bust" && from === "card") ||
      base.proportions.bustGirth !== null;
    const start = measuredOnCard ? Math.min(40, cardWeeks) : 0;
    const growth =
      pregnancy || ended
        ? Math.round((96 * (Math.min(40, pregnancy?.weeks ?? 0) - start)) / 40)
        : 0;
    const minimum = Math.min(FIGURE_RANGE.breast[0], base.breast);
    // Apply each dose to its own baseline before taking the editable mean.
    // A replacement can change the split without changing that mean.
    const split =
      final === undefined &&
      (left.delta !== right.delta ||
        (original.measuredLeftShare !== undefined && left.delta !== 0));
    const leftMl = Math.max(0, breastVolumeFor(base.breast, original, 1) + left.delta + growth);
    const rightMl = Math.max(0, breastVolumeFor(base.breast, original, -1) + right.delta + growth);
    const mean = split ? (leftMl + rightMl) / 2 : base.breast + left.delta + growth;
    const breast = Math.min(FIGURE_RANGE.breast[1], final ?? Math.max(minimum, mean));
    if (split && locks.intimate?.breastLeftShare === undefined && leftMl + rightMl > 0)
      spec.intimate = {
        ...base.intimate,
        breasts: { ...original, ...breastSplit(leftMl, rightMl) },
      };
    if (breast !== base.breast || girth !== null || split) {
      spec.breast = breast;
      spec.proportions = { ...base.proportions, bustGirth: girth };
      hide.add("bust");
      const estimated =
        chest?.estimatedMl !== undefined ||
        (final === undefined && (growth !== 0 || removed || left.estimated || right.estimated)) ||
        (girth !== null && !cup && !chest?.totalMl);
      const size = breastVolumeLabel(breast, spec.intimate.breasts, 1);
      notes.push(`${cup ? `${cup.eu} · ` : ""}${size}${estimated ? " (estimated)" : ""}`);
    }
  }
  if (hasBust && (removed || added) && locks.intimate?.breastShape === undefined) {
    const breasts = { ...spec.intimate.breasts };
    const changedProfile = (remove: boolean, ml: number) => {
      const { asymmetry: _split, ...next } = readBreasts(
        remove ? "" : "augmented",
        ml,
        spec.age,
        spec.activity,
        spec.seed,
      );
      return { ...next, ...sculptValues("breasts", locks.intimate) };
    };
    if ((left.added && right.added) || (left.removed && right.removed)) {
      Object.assign(breasts, changedProfile(removed, spec.breast));
      delete breasts.left;
      delete breasts.right;
    } else {
      for (const change of [left, right]) {
        if (change.removed && original.shape !== "augmented") delete breasts[change.side];
        else if (change.added || change.removed) {
          const ml = breastVolumeFor(spec.breast, breasts, change.side === "left" ? 1 : -1);
          breasts[change.side] = changedProfile(change.removed, ml);
        }
      }
    }
    spec.intimate = { ...base.intimate, breasts };
    if (removed)
      notes.unshift(left.removed && right.removed ? "Implants removed" : "Implant removed");
    if (added) notes.unshift("Breast augmentation");
  }
  if (notes.length === 0) return;
  spec.facts = base.facts.filter(({ key }) => !hide.has(key));
  return { spec, current: notes.join(" · "), currentColours };
}
