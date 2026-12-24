import { type MemoryCastContext, namedInTurns } from "../cast/effective.ts";
import { withoutFiller } from "../cast/filler.ts";
import { castKey, saysMore } from "../cast/key.ts";
import { CAST_LIMITS, castFieldLimit } from "../cast/limits.ts";
import {
  CAST_ANCHOR_FIELDS,
  type CastAnchorField,
  type CastKnown,
  type CastSeedEntry,
  clampCastKnown,
  emptyCastAnchor,
  type RememberedCast,
  rememberedCastSchema,
  setAnchorFields,
} from "../cast/register.ts";
import { isRecord } from "../json.ts";
import { cutText } from "./clamp.ts";
import { MEMORY_LIMITS } from "./limits.ts";
import { fillUserPlaceholder } from "./placeholder.ts";

/** Invalid owner lines remain editable, but lend no identity to a chat. */
export function readMemoryCastLine(line: string): RememberedCast | null {
  try {
    const parsed = rememberedCastSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * A model's cast line with what it says of the player's knowledge read as
 * loosely as a sheet's (`clampCastKnown`), so a stray word there does not
 * cost the person. Any other fault still refuses the line whole.
 */
export function clampMemoryCastLine(line: unknown): unknown {
  if (typeof line !== "string") return line;
  try {
    const person: unknown = JSON.parse(line);
    if (!isRecord(person) || !("known" in person)) return line;
    const { known, ...rest } = person;
    const usable = clampCastKnown(known);
    return JSON.stringify(Object.keys(usable).length === 0 ? rest : { ...rest, known: usable });
  } catch {
    return line;
  }
}

/** What a person's `known` says of a field as text: `true` is the value it stands beside. */
const knownText = (
  person: Partial<Record<CastAnchorField, string | undefined>> & {
    known?: CastKnown | undefined;
  },
  field: CastAnchorField,
): string => {
  const said = person.known?.[field];
  return (said === true ? person[field] : said) ?? "";
};

/** What the context has the player know that the line does not say yet, by field. */
function newsOf(item: MemoryCastContext[number], line: RememberedCast | null): CastKnown {
  return Object.fromEntries(
    CAST_ANCHOR_FIELDS.flatMap((field) => {
      const said = item.known?.[field];
      if (said === undefined) return [];
      const text = knownText({ ...item.anchor, known: item.known }, field);
      return line !== null && castKey(knownText(line, field)) === castKey(text)
        ? []
        : [[field, said]];
    }),
  );
}

/**
 * Span-end identities only: the people the span names, or the only one there
 * is, since a span may say "she" throughout. Someone the player learned
 * something of goes too, named or not, after them: nothing else would carry
 * it to the next chat.
 */
export function fitMemoryCast(
  context: MemoryCastContext,
  lines: readonly string[],
  shown: readonly string[],
  player: string,
  budget: number,
  count: (text: string) => number,
): MemoryCastContext {
  if (context.length === 0 || budget <= 0) return [];
  const named = namedInTurns(context, shown, player);
  const recorded = lines.map(readMemoryCastLine);
  const candidates = context.map((item, at) => {
    const matches = recorded.filter((known) => known?.name === item.anchor.name);
    const line = matches.length === 1 ? (matches[0] ?? null) : null;
    return { item, line, news: newsOf(item, line), told: context.length === 1 || named.has(at) };
  });
  const selected: MemoryCastContext = [];
  let room = budget - count("[]");
  for (const { item, line, news, told } of [
    ...candidates.filter((one) => one.told),
    ...candidates.filter((one) => !one.told && Object.keys(one.news).length > 0),
  ]) {
    const { known: _known, ...rest } = item;
    const anchor = { ...item.anchor };
    if (line && line.gender === anchor.gender) {
      for (const field of CAST_ANCHOR_FIELDS) {
        if (anchor[field] === line[field]) delete anchor[field];
      }
    }
    const learned = Object.keys(news).length > 0;
    const plain = Object.keys(anchor).length === 2 && item.continuity === undefined;
    if (line && line.gender === anchor.gender && plain && !learned) continue;
    const candidate = {
      ...rest,
      // Not in the span: only what the player learned is asked about, with the values `true` names.
      anchor: told
        ? anchor
        : {
            name: anchor.name,
            gender: anchor.gender,
            ...Object.fromEntries(
              Object.entries(setAnchorFields(anchor)).filter(
                ([field]) => news[field as CastAnchorField] === true,
              ),
            ),
          },
      ...(learned ? { known: news } : {}),
    };
    const tokens = count(JSON.stringify(candidate)) + count(",");
    if (tokens > room) continue;
    room -= tokens;
    selected.push(candidate);
  }
  return selected;
}

/** How one answer changes the notebook's cast lines (`listEditsSchema`). */
interface CastEdits {
  change: { line: number; text: string }[];
  drop: number[];
  add: string[];
}

/**
 * A line as the notebook takes it from the archivist, over the person's
 * earlier one, or null when it does not read or outgrows a line's bound.
 *
 * A detail the answer leaves out stays as the earlier line has it, and ""
 * removes one. What the player knows is taken from the answer only so far as
 * the chat's own cast (`heard`) or the earlier line says they know it: the
 * archivist reads the whole anchor too, and what it adds from there would
 * show in the next chat's record as something the player found out.
 */
function settledLine(
  text: string,
  earlier: RememberedCast | null,
  heard: MemoryCastContext[number] | undefined,
): string | null {
  const said = readMemoryCastLine(text);
  if (said === null) return null;
  const details: Partial<Record<CastAnchorField, string>> = {};
  const known: CastKnown = {};
  for (const field of CAST_ANCHOR_FIELDS) {
    const value = said[field] === undefined ? earlier?.[field] : withoutFiller(said[field]);
    if (value !== undefined && value !== "") details[field] = value;
    const before = earlier === null ? "" : knownText(earlier, field);
    const told =
      heard === undefined ? "" : knownText({ ...heard.anchor, known: heard.known }, field);
    const claim = said.known?.[field];
    const now = claim === true ? (details[field] ?? "") : (claim ?? "");
    // `true` for `true` is the same detail, however the line words it.
    const agreed = claim === true && heard?.known?.[field] === true;
    const learned = now !== "" && (agreed || !saysMore(now, `${told} ${before}`)) ? now : before;
    if (learned !== "") known[field] = learned === details[field] ? true : learned;
  }
  const line = JSON.stringify({
    name: said.name,
    gender: said.gender,
    ...details,
    ...(Object.keys(known).length === 0 ? {} : { known }),
  });
  return line.length <= MEMORY_LIMITS.castLine ? line : null;
}

/**
 * The archivist's cast edits as the notebook takes them (`settledLine`). A
 * new line for someone the notebook has is a change of theirs, since a chat
 * reads one line per person; a change that cannot stand leaves the old line.
 */
export function settledCastEdits(
  { change, drop, add }: CastEdits,
  lines: readonly string[],
  context: MemoryCastContext,
): CastEdits {
  const people = lines.map(readMemoryCastLine);
  const keyOf = (text: string) => castKey(readMemoryCastLine(text)?.name ?? "");
  const heard = (key: string) => context.find((item) => castKey(item.anchor.name) === key);
  const changes = new Map(change.map(({ line, text }) => [line, text]));
  const added: string[] = [];
  for (const text of add) {
    const key = keyOf(text);
    const line = people.findIndex((person) => person !== null && castKey(person.name) === key) + 1;
    if (line > 0 && !drop.includes(line)) {
      if (!changes.has(line)) changes.set(line, text);
      continue;
    }
    const settled = settledLine(text, null, heard(key));
    if (settled !== null) added.push(settled);
  }
  return {
    change: [...changes].flatMap(([line, text]) => {
      const key = keyOf(text);
      const earlier = people[line - 1] ?? null;
      const same = earlier !== null && castKey(earlier.name) === key;
      const settled = settledLine(text, same ? earlier : null, heard(key));
      return settled === null ? [] : [{ line, text: settled }];
    }),
    drop,
    add: added,
  };
}

/**
 * Chat-local ids, minor roles and empty missing fields; admission belongs to
 * `withSheet`. What the player learned of them comes along (`recalled`), and
 * a saved text that only says nothing is known counts for nothing here.
 */
export function memoryCastEntries(
  lines: readonly string[],
  newId: (name: string) => string,
): CastSeedEntry[] {
  const seen = new Set<string>();
  return lines.flatMap((line) => {
    const anchor = readMemoryCastLine(line);
    if (anchor === null || seen.has(castKey(anchor.name))) return [];
    seen.add(castKey(anchor.name));
    const fields = Object.fromEntries(
      Object.entries(setAnchorFields(anchor)).map(([field, text]) => [field, withoutFiller(text)]),
    );
    const recalled = setAnchorFields(
      Object.fromEntries(
        CAST_ANCHOR_FIELDS.map((field) => [field, withoutFiller(knownText(anchor, field))]),
      ),
    );
    return [
      {
        id: newId(anchor.name),
        role: "minor" as const,
        aka: [],
        anchor: { ...emptyCastAnchor(anchor.name, anchor.gender), ...fields },
        ...(Object.keys(recalled).length === 0 ? {} : { recalled }),
      },
    ];
  });
}

/** Fill only the persona placeholder of remembered or sheet entries after parsing, preserving ids. */
export function fillCastEntries<T extends CastSeedEntry>(entries: readonly T[], user: string): T[] {
  type Fields = Partial<Record<CastAnchorField, string | undefined>>;
  const filled = <F extends Fields>(fields: F): F => {
    const next: Fields = { ...fields };
    for (const field of CAST_ANCHOR_FIELDS) {
      const text = next[field];
      if (text !== undefined)
        next[field] = cutText(fillUserPlaceholder(text, user), castFieldLimit(field));
    }
    return next as F;
  };
  return entries.map((entry) => ({
    ...entry,
    anchor: {
      ...filled(entry.anchor),
      name: cutText(fillUserPlaceholder(entry.anchor.name, user), CAST_LIMITS.name),
    },
    ...(entry.known === undefined ? {} : { known: filled(entry.known) }),
    ...(entry.recalled === undefined ? {} : { recalled: filled(entry.recalled) }),
  }));
}
