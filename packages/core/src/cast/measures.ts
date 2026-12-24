import { castKey } from "./key.ts";
import type { CastAnchor, CastAnchorField, CastDiscoveries } from "./register.ts";

/*
 * Exact measurements in what a player learns by looking. A model that reads
 * the whole anchor copies "80E" or "178cm" into a discovery although the
 * scene only shows a full bust or a tall woman. Digits and units are the
 * same in every language, so this much can be checked without a model.
 */

/** A cup size, with its band or as letters before "cup", a height or a weight, with the words that only belong to it. */
const MEASURE =
  /(?:\bEU\s+)?\b(?:(\d{2,3})\s?(cm|kg|[A-K]{1,3})\b(?:[- ]?cups?\b)?|([A-K]{1,3})[- ]?cups?\b)/g;
/** The fields a measurement is copied into. */
const MEASURED: readonly CastAnchorField[] = ["height", "weight", "build", "breasts"];

/** What a measurement says: its number with the unit, or for a cup size its letters, which tell the size with or without a band. */
const saidBy = (digits: string | undefined, unit: string | undefined, cup: string | undefined) =>
  cup ?? (unit === "cm" || unit === "kg" ? `${digits}${unit}` : (unit ?? ""));
const measuresOf = (text: string): string[] =>
  [...text.matchAll(MEASURE)].map(([, digits, unit, cup]) => saidBy(digits, unit, cup));

/** Whether a turn writes the measurement: the size itself, or a height's or weight's number in another unit's form. */
function written(measure: string, shown: readonly string[]): boolean {
  const digits = /^\d+/.exec(measure)?.[0];
  if (digits === undefined) return shown.some((text) => measuresOf(text).includes(measure));
  const number = new RegExp(`(?<!\\d)${digits}(?!\\d)`);
  // "1.78 m" writes 178 as well.
  return shown.some((text) => number.test(text.replace(/(?<=\d)[.,](?=\d)/g, "")));
}

/** What is left of a text around a measurement taken out: no doubled spaces, no stray marks at its ends. */
const tidy = (text: string): string =>
  text
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+(?=[,;.])/g, "")
    .replace(/^[\s,;.]+|[\s,;]+$/g, "");

/**
 * The discoveries made by sight without the exact measurements only canon
 * could have supplied: ones `truth` (the anchor before this batch) holds, no
 * shown turn writes and the player did not know. A value that was nothing
 * else is no discovery. What someone said, or conduct showed, stays as it is.
 */
export function withoutUnseenMeasures(
  discovered: CastDiscoveries,
  truth: CastAnchor,
  before: CastAnchor,
  shown: readonly string[],
): CastDiscoveries {
  const canon = new Set(MEASURED.flatMap((field) => measuresOf(truth[field])));
  if (canon.size === 0) return discovered;
  const known = new Set(MEASURED.flatMap((field) => measuresOf(before[field])));
  const unseen = (measure: string) =>
    canon.has(measure) && !known.has(measure) && !written(measure, shown);
  const kept = { ...discovered };
  for (const field of MEASURED) {
    const item = kept[field];
    if (item === undefined || item.basis !== "seen") continue;
    if (!measuresOf(item.value).some(unseen)) continue;
    const value = tidy(
      item.value.replace(MEASURE, (match, digits?: string, unit?: string, cup?: string) =>
        unseen(saidBy(digits, unit, cup)) ? "" : match,
      ),
    );
    if (castKey(value) === "") delete kept[field];
    else kept[field] = { ...item, value };
  }
  return kept;
}
