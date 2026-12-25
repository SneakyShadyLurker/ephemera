import { type MemoryCastContext, namedInTurns } from "../cast/effective.ts";
import { withoutFiller } from "../cast/filler.ts";
import { castKey, firstNameOf } from "../cast/key.ts";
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

/** Whether two texts are one detail told in the same words. */
const told = (text: string, other: string): boolean =>
  text !== "" && castKey(text) === castKey(other);

/**
 * A person as the notebook takes them from the archivist, over their earlier
 * line. A detail the answer leaves out, or only calls unknown, stays as the
 * earlier line has it, and "" removes one. What the player knows is taken
 * only in the words the chat's own cast (`heard`) or the earlier line has
 * them know it: the archivist reads the whole anchor too, and a word more,
 * or a "not" or an "about" less, would show in the next chat's record as
 * something the player found out.
 */
function settledPerson(
  said: RememberedCast,
  earlier: RememberedCast | null,
  heard: MemoryCastContext[number] | undefined,
): RememberedCast {
  const details: Partial<Record<CastAnchorField, string>> = {};
  const known: CastKnown = {};
  for (const field of CAST_ANCHOR_FIELDS) {
    const raw = said[field];
    // Only "" removes a detail: that it is unknown says nothing of the one the line has.
    const given = raw === "" ? "" : withoutFiller(raw ?? "") || undefined;
    const value = given ?? earlier?.[field] ?? "";
    if (value !== "") details[field] = value;
    const before = earlier === null ? "" : knownText(earlier, field);
    const now =
      heard === undefined ? "" : knownText({ ...heard.anchor, known: heard.known }, field);
    const claim = said.known?.[field];
    const text = claim === true ? value : (claim ?? "");
    const learned = told(text, now) || told(text, before) ? text : before;
    if (learned !== "") known[field] = learned === value ? true : learned;
  }
  return {
    // The fuller name stays when the answer calls them by the first.
    name: earlier !== null && firstNameOf(said.name, earlier.name) ? earlier.name : said.name,
    gender: said.gender,
    ...details,
    ...(Object.keys(known).length === 0 ? {} : { known }),
  };
}

/** The one of `names` that is `name`: the same, else the only one a first name joins it to; -1 without one. */
function whoIs(names: readonly (string | null)[], name: string): number {
  const same = names.findIndex((other) => other !== null && castKey(other) === castKey(name));
  if (same !== -1) return same;
  const near = names.flatMap((other, at) =>
    other !== null && (firstNameOf(other, name) || firstNameOf(name, other)) ? [at] : [],
  );
  return near.length === 1 ? (near[0] ?? -1) : -1;
}

/**
 * Settled cast edits (`settledCastEdits`) beside the lines the owner wrote
 * themselves during the call (`own`): who those name is theirs, so no edit
 * adds them again and none takes their name for another line.
 */
export function besideOwnCast({ change, drop, add }: CastEdits, own: readonly string[]): CastEdits {
  const names = own.map((line) => readMemoryCastLine(line)?.name ?? null);
  const keys = new Set(names.flatMap((name) => (name === null ? [] : [castKey(name)])));
  const named = (line: string) => readMemoryCastLine(line)?.name ?? "";
  return {
    change: change.filter(({ text }) => !keys.has(castKey(named(text)))),
    drop,
    add: add.filter((line) => whoIs(names, named(line)) === -1),
  };
}

/**
 * The archivist's cast edits as the notebook takes them: one line per person
 * (`settledPerson`), whoever an edit numbers, since a chat reads one line per
 * name. An edit goes to the line of the person it names, a new line for
 * someone the list has included, and several for one person add up. A line
 * that numbers someone else, or an owner's own text, is left as it stands,
 * and so is one its change would grow past a line's bound.
 */
export function settledCastEdits(
  { change, drop, add }: CastEdits,
  lines: readonly string[],
  context: MemoryCastContext,
): CastEdits {
  const people: (RememberedCast | null)[] = lines.map(readMemoryCastLine);
  const dropped = new Set(drop);
  const changed = new Set<number>();
  /** The list's people, then the new ones: a place past the list is a new line. */
  const take = (text: string, numbered = false) => {
    const said = readMemoryCastLine(text);
    if (said === null) return;
    const at = whoIs(
      people.map((person) => person?.name ?? null),
      said.name,
    );
    // Dropped and changed at once, a line goes; dropped and written anew, it is a change of theirs.
    if (numbered && dropped.has(at + 1)) return;
    const heard =
      context[
        whoIs(
          context.map((item) => item.anchor.name),
          said.name,
        )
      ];
    // Written anew, they stay on the list, whether or not the change fits.
    dropped.delete(at + 1);
    const settled = settledPerson(said, people[at] ?? null, heard);
    if (JSON.stringify(settled).length > MEMORY_LIMITS.castLine) return;
    if (at === -1) people.push(settled);
    else {
      people[at] = settled;
      if (at < lines.length) changed.add(at);
    }
  };
  for (const { text } of change) take(text, true);
  for (const text of add) take(text);
  return {
    change: [...changed]
      .toSorted((a, b) => a - b)
      .map((at) => ({ line: at + 1, text: JSON.stringify(people[at]) })),
    drop: [...dropped],
    add: people.slice(lines.length).map((person) => JSON.stringify(person)),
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
