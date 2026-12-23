import { type MemoryCastContext, namedInTurns } from "../cast/effective.ts";
import { castKey } from "../cast/key.ts";
import { CAST_LIMITS, castFieldLimit } from "../cast/limits.ts";
import {
  CAST_ANCHOR_FIELDS,
  type CastAnchorField,
  type CastSheetEntry,
  emptyCastAnchor,
  PLAIN_LOOKS,
  type RememberedCastAnchor,
  rememberedCastAnchorSchema,
  setAnchorFields,
} from "../cast/register.ts";
import { cutText } from "./clamp.ts";
import { fillUserPlaceholder } from "./placeholder.ts";

/** Invalid owner lines remain editable, but lend no identity to a chat. */
export function readMemoryCastLine(line: string): RememberedCastAnchor | null {
  try {
    const parsed = rememberedCastAnchorSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Span-end identities only. A single candidate remains useful for pronoun-only spans. */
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
  const selected: MemoryCastContext = [];
  let room = budget - count("[]");
  for (const [at, item] of context.entries()) {
    if (context.length > 1 && !named.has(at)) continue;
    const anchor = { ...item.anchor };
    const matches = recorded.filter((known) => known?.name === anchor.name);
    const known = matches.length === 1 ? matches[0] : null;
    if (known && known.gender === anchor.gender) {
      for (const field of CAST_ANCHOR_FIELDS) {
        if (anchor[field] === known[field]) delete anchor[field];
      }
      if (item.continuity === undefined && Object.keys(anchor).length === 2) continue;
    }
    const candidate = { ...item, anchor };
    const tokens = count(JSON.stringify(candidate)) + count(",");
    if (tokens > room) continue;
    room -= tokens;
    selected.push(candidate);
  }
  return selected;
}

/**
 * What the player remembers of someone met in an earlier chat: how they look.
 * A notebook line holds the person's whole record, so a kind, a trait or a tie
 * in it may be one the player never learned.
 */
const REMEMBERED: readonly CastAnchorField[] = ["age", ...PLAIN_LOOKS];

/**
 * Chat-local ids, minor roles and empty missing fields; admission belongs to
 * `withSheet`. The player met them in an earlier chat, so the record shows
 * what they remember as soon as the story names them.
 */
export function memoryCastEntries(
  lines: readonly string[],
  newId: (name: string) => string,
): CastSheetEntry[] {
  const seen = new Set<string>();
  return lines.flatMap((line) => {
    const anchor = readMemoryCastLine(line);
    if (anchor === null || seen.has(castKey(anchor.name))) return [];
    seen.add(castKey(anchor.name));
    const known = Object.fromEntries(
      REMEMBERED.flatMap((field) => {
        const value = anchor[field] ?? "";
        return value === "" ? [] : [[field, value]];
      }),
    );
    return [
      {
        id: newId(anchor.name),
        role: "minor" as const,
        aka: [],
        anchor: { ...emptyCastAnchor(anchor.name, anchor.gender), ...setAnchorFields(anchor) },
        ...(Object.keys(known).length === 0 ? {} : { known }),
        met: true,
      },
    ];
  });
}

/** Fill only the persona placeholder of remembered or sheet entries after parsing, preserving ids. */
export function fillCastEntries(
  entries: readonly CastSheetEntry[],
  user: string,
): CastSheetEntry[] {
  return entries.map((entry) => {
    const anchor = {
      ...entry.anchor,
      name: cutText(fillUserPlaceholder(entry.anchor.name, user), CAST_LIMITS.name),
    };
    const known = { ...entry.known };
    for (const field of CAST_ANCHOR_FIELDS) {
      const fill = (text: string) =>
        cutText(fillUserPlaceholder(text, user), castFieldLimit(field));
      anchor[field] = fill(anchor[field]);
      if (known[field] !== undefined) known[field] = fill(known[field]);
    }
    return { ...entry, anchor, ...(entry.known === undefined ? {} : { known }) };
  });
}
