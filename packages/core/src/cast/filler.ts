import type { CastStateField } from "./register.ts";

/*
 * What models write where they should leave a field out: that it is not
 * known. Such a text is no fact. Kept, it would reach the narrator, stand as
 * a secret in the panel and hold the place of the detail the story brings
 * later, since a set anchor field is never rewritten.
 */

const SAID = "known|stated|specified|mentioned|given|described|disclosed|listed|noted|recorded";
const SHOWN = "established|provided|determined|applicable|seen|shown|revealed|discovered";

/** A piece that says only that nothing is known, with at most a word before it: "age unknown", "none stated yet". */
const NOT_KNOWN = new RegExp(
  `^(?:\\p{L}+ )?(?:unknown|unclear|unstated|unspecified|undisclosed|undetermined|n/a|(?:none|not|nothing|never)(?: (?:yet|explicitly|otherwise|further|currently))? (?:${SAID}|${SHOWN}))(?: (?:yet|so far|(?:in|on|by) the card))?$`,
  "iu",
);
/** A piece with neither a letter nor a digit: a dash, a question mark, dots. */
const BLANK = /^[^\p{L}\p{N}]*$/u;
/** A label a piece may open with: "nipples: not described". */
const LABEL = /^\s*[\p{L} ]+:\s*/u;
/** What may follow the words without saying more: an aside in brackets, closing marks. */
const TAIL = /\s*(?:\([^)]*\))?[\s.,!?]*$/u;

const saysNothing = (piece: string): boolean => {
  const said = piece.replace(LABEL, "").replace(TAIL, "").trim();
  return BLANK.test(said) || NOT_KNOWN.test(said);
};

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

/** A field's text as it counts: an anchor field without filler, a state field that says there is none as "". */
export const castText = (field: string, text: string): string =>
  (ONLY_WHILE as readonly string[]).includes(field) && NONE.test(text) ? "" : withoutFiller(text);
