import { isRecord } from "../json.ts";

/*
 * Saved cast details from before the body and the taboos had fields of
 * their own: one `intimate` text for breasts, genitals and ass, and one
 * `fetishes` text that opened its halves with "fetishes:" and "taboos:".
 * The step into the present shape loses no word (native-upgrade.ts).
 */

type BodyPart = "breasts" | "genitals" | "ass";

const PART_WORDS: Readonly<Record<BodyPart, RegExp>> = {
  breasts:
    /\b(?:breasts?|boobs?|tits?|titties|bust|bosom|chest|nipples?|areola[es]?|cleavage|cups?)\b/i,
  ass: /\b(?:ass|arse|asshole|anus|butt|buttocks?|bum|bottom|rear|backside)\b/i,
  genitals:
    /\b(?:pussy|vulva|vagina|labia|lips|clit|clitoris|slit|mound|cunt|bush|pubic|pubes|shaved|shaven|trimmed|waxed|cock|penis|dick|shaft|balls|testicles|scrotum|foreskin|glans|uncut|circumcised|genitals?)\b/i,
};
/** A cup size with its band, which names breasts without the word. */
const CUP = /\b\d{2,3}\s?[A-K]{1,3}\b/;

/** The part a piece speaks of: the one whose word comes first; null for a piece that names none. */
function partOf(piece: string): BodyPart | null {
  let found: { part: BodyPart; at: number } | null = null;
  for (const part of ["breasts", "genitals", "ass"] as const) {
    const at = Math.min(
      ...[PART_WORDS[part], ...(part === "breasts" ? [CUP] : [])].map((words) => {
        const index = piece.search(words);
        return index === -1 ? Number.POSITIVE_INFINITY : index;
      }),
    );
    if (at !== Number.POSITIVE_INFINITY && (found === null || at < found.at)) found = { part, at };
  }
  return found?.part ?? null;
}

const trimmed = (text: string): string => text.replace(/^[\s,;.]+|[\s,;]+$/g, "");

/**
 * One text about the body as a text per part. Each piece between commas,
 * semicolons and full stops goes to the part it names, and one that names
 * none stays with the piece before it, or with the first that names one. A
 * text that names no part at all is kept under `genitals`. Every part is made
 * of slices of the text in their order, so none is longer than it was.
 */
function bodyParts(text: string): Partial<Record<BodyPart, string>> {
  const pieces = text.match(/[^,;.]*[,;.]+\s*|[^,;.]+$/g) ?? [];
  const named = pieces.map(partOf);
  let part: BodyPart = named.find((found) => found !== null) ?? "genitals";
  const parts: Record<BodyPart, string> = { breasts: "", genitals: "", ass: "" };
  for (const [at, piece] of pieces.entries()) {
    part = named[at] ?? part;
    parts[part] += piece;
  }
  return Object.fromEntries(
    Object.entries(parts).flatMap(([key, value]) =>
      trimmed(value) === "" ? [] : [[key, trimmed(value)]],
    ),
  );
}

/** The two halves of a combined fetishes text; one without labels is all fetishes. */
function fetishHalves(text: string): { fetishes?: string; taboos?: string } {
  const halves = { fetishes: "", taboos: "" };
  let half: keyof typeof halves = "fetishes";
  for (const piece of text.split(/\b(fetish(?:es)?|taboos?)\s*:/i)) {
    if (/^fetish(?:es)?$/i.test(piece)) half = "fetishes";
    else if (/^taboos?$/i.test(piece)) half = "taboos";
    else halves[half] += piece;
  }
  return Object.fromEntries(
    Object.entries(halves).flatMap(([key, value]) =>
      trimmed(value) === "" ? [] : [[key, trimmed(value)]],
    ),
  );
}

/** Saved details by anchor field in the present fields; the same object when nothing was of the old shape. */
export function upgradeCastDetails(details: Record<string, unknown>): Record<string, unknown> {
  const { intimate, fetishes } = details;
  const combined =
    typeof fetishes === "string" && /\btaboos?\s*:|^\s*fetish(?:es)?\s*:/i.test(fetishes);
  if (typeof intimate !== "string" && !combined) return details;
  const { intimate: _intimate, ...rest } = details;
  return {
    ...rest,
    ...(typeof intimate === "string" ? bodyParts(intimate) : {}),
    ...(combined ? { fetishes: "", ...fetishHalves(fetishes) } : {}),
  };
}

/** A stored cast sheet's entries in the present shape: whole anchors, `known` only where it held something. */
export function upgradeCastEntries(entries: unknown): unknown {
  if (!Array.isArray(entries)) return entries;
  return entries.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.anchor) || !("intimate" in entry.anchor)) return entry;
    const anchor = { breasts: "", genitals: "", ass: "", taboos: "" };
    return {
      ...entry,
      anchor: { ...anchor, ...upgradeCastDetails(entry.anchor) },
      ...(isRecord(entry.known) ? { known: upgradeCastDetails(entry.known) } : {}),
    };
  });
}

/** A notebook's cast line in the present shape; one that is not a person's JSON object stays as written. */
export function upgradeCastLine(line: string): string {
  let details: unknown;
  try {
    details = JSON.parse(line);
  } catch {
    return line;
  }
  if (!isRecord(details)) return line;
  const upgraded = upgradeCastDetails(details);
  return upgraded === details
    ? line
    : JSON.stringify(
        Object.fromEntries(Object.entries(upgraded).filter(([, text]) => text !== "")),
      );
}
