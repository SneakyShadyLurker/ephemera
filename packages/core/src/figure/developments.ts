import { z } from "zod";
import { castKey, firstWordKey } from "../cast/key.ts";
import { CAST_LIMITS } from "../cast/limits.ts";
import type { CastAnchor, CastSheetEntry } from "../cast/register.ts";
import { readMemoryCastLine } from "../memory/cast.ts";
import type { MemoryNotebook } from "../memory/memory.ts";
import { boundWeightForHeight } from "./anthropometry.ts";
import { appearanceCues, isNippleAppearanceNoun } from "./appearance.ts";
import {
  beforePhysicalChange,
  DEFAULT_IMPLANT_ML,
  physicalStatements,
  readPregnancy,
} from "./conditions.ts";
import { breastSplit, readBreasts } from "./intimate.ts";
import type { FigureUserOverrides } from "./profile.ts";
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
  sideOf,
} from "./spec.ts";
import { bustInWords } from "./words.ts";

// The notebook projection contains only measured values and change types.
// Omission leaves an earlier layer alone. Null explicitly ends a change.
const measurement = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const implant = z.strictObject({ ml: measurement.exactOptional() }).nullable().exactOptional();
const canonicalCup = /^EU (?:\d{2,3}(?:AA|[A-Z])|(?:AA|[A-Z]) cup)$/;
const figureDevelopmentSchema = z.strictObject({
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
    if (hips !== undefined) result.hips = hips;
    if (weight !== undefined) result.weight = weight;
  }
  return result;
}

type PhysicalFields = Partial<Pick<CastAnchor, "build" | "breasts" | "weight">>;

function readChange(
  text: string,
  gender: CastAnchor["gender"],
  field?: keyof PhysicalFields,
): FigureDevelopment {
  const result: FigureDevelopment = {};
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
): FigureDevelopment {
  return mergeFigureChanges(
    ...(["build", "weight", "breasts"] as const).map((key) => {
      const text = fields[key];
      return text
        ? readChange(text, fields.gender ?? "other", replacement ? key : undefined)
        : undefined;
    }),
  );
}

/** Consume a person's full name before looking for the end of the sentence.
 * A period can belong to a title or initial as well as a decimal number. */
function* namedStatements(text: string, names: readonly string[]) {
  const phrase = text
    .replace(/cm³/gi, "cc")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\S\n]+/g, " ");
  const key = phrase.toLowerCase();
  const ownerAt = (at: number) =>
    names.find(
      (name) => key.startsWith(name, at) && /^(?:\s|['’]s\b|:|,)/.test(key.slice(at + name.length)),
    );
  const boundary =
    /[;!\n]|\.(?!\d)|, *(?:(?:and|while|but|whereas) +)?| +(?:and|while|but|whereas) +/gi;
  const otherPerson =
    /^(?!(?:now|currently|still|also|just|but|and)\b)[\p{L}'’ -]{1,60} (?:is|has|had|got|underwent|weighs?|gave|received|was|will) /iu;
  for (let at = 0; at < phrase.length; ) {
    while (at < phrase.length && /\s/.test(phrase[at] ?? "")) at++;
    const owner = ownerAt(at);
    const start = at + (owner?.length ?? 0);
    boundary.lastIndex = start;
    // A comma can continue the same thought ("pregnant, due in three
    // weeks"). Only split a list when the next part names another actor.
    let end = boundary.exec(phrase);
    while (end && !/^[;!\n.]$/.test(end[0])) {
      if (ownerAt(boundary.lastIndex) || otherPerson.test(phrase.slice(boundary.lastIndex))) break;
      end = boundary.exec(phrase);
    }
    at = end ? boundary.lastIndex : phrase.length;
    if (owner) {
      const predicate = phrase.slice(start, end?.index).replace(/^(?:['’]s)?[,: ]*/i, "");
      yield { owner, predicate };
    }
  }
}

/** Read the current notebook only. Historical summaries, plans and relationship
 * lines can mention a condition long after it ends. Resolve against the full
 * cast before excluding hidden people, so an ambiguous first name stays so. */
export function notebookFigureChanges(
  entries: readonly CastSheetEntry[],
  notebook: MemoryNotebook,
) {
  const owners = new Map<string, CastSheetEntry | null>();
  for (const entry of entries) {
    for (const name of [entry.anchor.name, ...entry.aka]) {
      for (const key of [castKey(name), firstWordKey(name)]) {
        if (key)
          owners.set(key, owners.has(key) && owners.get(key)?.id !== entry.id ? null : entry);
      }
    }
  }
  if (entries.length === 1 && entries[0]) owners.set("{{char}}", entries[0]);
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
    for (const key of ["build", "weight", "breasts"] as const) {
      const known = saved.known?.[key];
      const text = known === true ? saved[key] : known;
      if (text) fields[key] = text;
    }
    merge(entry.id, castFigureChanges({ ...fields, gender: entry.anchor.gender }));
  }
  const names = [...owners.keys()].sort((a, b) => b.length - a.length);
  for (const text of [...notebook.facts, notebook.situation]) {
    for (const { owner, predicate } of namedStatements(text, names)) {
      const entry = owners.get(owner);
      if (!entry) continue;
      // Require a direct statement about this person, not someone they
      // mentioned, met or speculated about.
      if (
        !/^(?:(?:is|was(?=.*\b(?:now|(?:but|and) (?:has|gave|delivered|miscarried))\b)|has|had|got|underwent|received|recently|now|currently|just|gave|delivered|miscarried|terminated|suffered|experienced|ended|no longer|postpartum|pregnant|pregnancy|expecting|entered (?=(?:(?:the|her|their) )?\w+ trimester\b)|weighs?|weight|body|waist|hips|bra|bust|chest|breasts?|implants?|augmented|removed|in her|breast augmentation)\b|\d+[- ](?:weeks?|months?))/i.test(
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
): { spec: FigureSpec; current: string } | undefined {
  if (!canShowFigure(base)) return;
  const notes: string[] = [];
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
  return { spec, current: notes.join(" · ") };
}
