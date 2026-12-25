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

/** What stands between two spans of a text: marks, or a word that joins them. */
const BETWEEN = /(\s*[,;.]+\s*|\s+(?:and|with|plus|&)\s+)/i;
/** A span that opens a phrase the next one ends: "a small" before "round ass". */
const OPENS = /^(?:an?|the|her|his)\s(?!(?:little|bit|touch)\b)/i;
/** What such a phrase is whole with: "a scar" waits for no other part. */
const MARK =
  /\b(?:scars?|tattoos?|piercings?|moles?|birthmarks?|rings?|studs?|barbells?|freckles?)\b/i;

/**
 * One text about the body as a text per part. Each span between commas,
 * semicolons, full stops and "and" goes to the part it names. One that names
 * none stays with the span before it, unless it opens a phrase that leads to
 * the next part ("full breasts and a small, round ass"), or none before it
 * names one. A text that names no part at all is kept under `genitals`. No
 * word is lost but the "and" between two parts, and no part is longer than
 * the text was.
 */
function bodyParts(text: string): Partial<Record<BodyPart, string>> {
  // Spans and what stands between them, in turn.
  const cut = text.split(BETWEEN);
  const spans = cut.flatMap((span, at) =>
    at % 2 === 1 ? [] : [{ span, before: cut[at - 1] ?? "", part: partOf(span) }],
  );
  let part: BodyPart = spans.find((span) => span.part !== null)?.part ?? "genitals";
  let leads = false;
  let previous: BodyPart | null = null;
  const parts: Record<BodyPart, string> = { breasts: "", genitals: "", ass: "" };
  for (const [at, { span, before, part: named }] of spans.entries()) {
    leads = named === null && (leads || (OPENS.test(span) && !MARK.test(span)));
    const next = leads ? spans.slice(at).find((later) => later.part !== null)?.part : null;
    part = named ?? next ?? part;
    // Within a part the text runs on as it was; one taken up later or again starts anew.
    const joint = parts[part] === "" ? "" : ", ";
    parts[part] += `${previous === part ? before : joint}${span}`;
    previous = part;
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
  // Every other piece is a label: a value may be the same word.
  for (const [at, piece] of text.split(/\b(fetish(?:es)?|taboos?)\s*:/i).entries()) {
    if (at % 2 === 1) half = /^t/i.test(piece) ? "taboos" : "fetishes";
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
  const { intimate: _intimate, fetishes: _fetishes, ...rest } = details;
  return {
    ...rest,
    ...(typeof fetishes === "string" && !combined ? { fetishes } : {}),
    ...(typeof intimate === "string" ? bodyParts(intimate) : {}),
    ...(combined ? fetishHalves(fetishes) : {}),
  };
}

/** A stored cast sheet's entries in the present shape: whole anchors, `known` only where it held something. */
export function upgradeCastEntries(entries: unknown): unknown {
  if (!Array.isArray(entries)) return entries;
  return entries.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.anchor) || !("intimate" in entry.anchor)) return entry;
    const anchor = { breasts: "", genitals: "", ass: "", fetishes: "", taboos: "" };
    return {
      ...entry,
      anchor: { ...anchor, ...upgradeCastDetails(entry.anchor) },
      ...(isRecord(entry.known) ? { known: upgradeCastDetails(entry.known) } : {}),
    };
  });
}

/** What a notebook's cast line could hold before, with the characters each text had room for. */
const OLD_LINE: Readonly<Record<string, number>> = {
  name: 80,
  gender: 6,
  ...Object.fromEntries(
    [
      ...["age", "ethnicity", "skin", "face", "experience", "relationship", "height", "weight"],
      ...["build", "hair", "eyes", "personality", "fetishes"],
    ].map((field) => [field, 240]),
  ),
  intimate: 480,
};

/** Whether a parsed line read as a remembered person before: nothing else brought anyone into a chat. */
const wasPerson = (value: unknown): value is Record<string, string> =>
  isRecord(value) &&
  Object.entries(value).every(
    ([key, text]) =>
      Object.hasOwn(OLD_LINE, key) &&
      typeof text === "string" &&
      text.trim().length <= (OLD_LINE[key] ?? 0),
  ) &&
  typeof value.name === "string" &&
  value.name.trim() !== "" &&
  ["female", "male", "other"].includes(String(value.gender));

/**
 * A notebook's cast line in the present shape. Any other text, a JSON object
 * with keys of the owner's own included, stays as they wrote it.
 */
export function upgradeCastLine(line: string): string {
  let person: unknown;
  try {
    person = JSON.parse(line);
  } catch {
    return line;
  }
  if (!wasPerson(person)) return line;
  const upgraded = upgradeCastDetails(person);
  return upgraded === person ? line : JSON.stringify(upgraded);
}
