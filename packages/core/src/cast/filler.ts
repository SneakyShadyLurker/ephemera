import type { CastStateField } from "./register.ts";

/*
 * What models write where they should leave a field out: that it is not
 * known. Such a text is no fact. Kept, it would reach the narrator, stand as
 * a secret in the panel and hold the place of the detail the story brings
 * later, since a set anchor field is never rewritten.
 */

const SAID = "known|stated|specified|mentioned|given|described|disclosed|listed|noted|recorded";
const SHOWN = "established|provided|determined|applicable|seen|shown|revealed|discovered";

/** Where a detail is missing from, or how long: what may stand after the words without saying more. */
const SOURCE =
  "yet|so far|(?:anywhere )?(?:in|on|by|from) (?:the |this |these |her |his |their )?(?:card|description|text|source|story|turns?|scene|profile|record|sheet|lore|canon)";
/** A piece that says only that nothing is known, with at most a word before it: "age unknown", "none stated yet". */
const NOT_KNOWN = new RegExp(
  `^(?:\\p{L}+ )?(?:unknown|unclear|unstated|unspecified|undisclosed|undetermined|n/a|(?:none|not|nothing|never)(?: (?:yet|explicitly|otherwise|further|currently))? (?:${SAID}|${SHOWN}))(?: (?:${SOURCE}))?$`,
  "iu",
);
const ONLY_SOURCE = new RegExp(`^(?:not )?(?:${SOURCE})$`, "iu");
/** A piece with neither a letter nor a digit: a dash, a question mark, dots. */
const BLANK = /^[^\p{L}\p{N}]*$/u;
/** A label a piece may open with: "nipples: not described". */
const LABEL = /^\s*[\p{L} ]+:\s*/u;
/** An aside in brackets at the end: "unknown (early thirties)" says something there, "(not in the card)" does not. */
const ASIDE = /^(.*?)\s*\(([^()]*)\)$/u;

function saysNothing(piece: string): boolean {
  const said = piece
    .replace(LABEL, "")
    .replace(/[\s.,!?]+$/u, "")
    .trim();
  if (BLANK.test(said) || NOT_KNOWN.test(said)) return true;
  const [, before = "", aside = ""] = ASIDE.exec(said) ?? [];
  return before !== "" && saysNothing(before) && (ONLY_SOURCE.test(aside) || saysNothing(aside));
}

/**
 * An anchor text without its pieces that say only that nothing is known, ""
 * when nothing else is left: each piece between semicolons is judged alone.
 * "none" by itself is an answer (someone without taboos) and stays, and a
 * text without such a piece comes back as it was.
 */
export function withoutFiller(text: string): string {
  const pieces = text.split(";");
  const said = pieces.filter((piece) => !saysNothing(piece));
  return said.length === pieces.length ? text : said.join(";").trim();
}

/** The state fields that hold something only while it is there, so "none" there is nothing. */
const ONLY_WHILE: readonly CastStateField[] = ["disarray", "arousal", "injuries", "intoxication"];
const NONE = /^(?:none|nothing)(?: (?:visible|apparent|shown))?[\s.]*$/i;

/** Whether a state field says that what it holds is not there, which ends it. */
export const saysGone = (field: string, text: string): boolean =>
  text.trim() === "" || ((ONLY_WHILE as readonly string[]).includes(field) && NONE.test(text));
