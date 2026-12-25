/**
 * A name as the cast matches it: compatibility-decomposed, marks stripped,
 * lower case, whitespace collapsed. For name matching only (resolution, the
 * player exclusion, the sheet overlay's fallback), never an id.
 */
export const castKey = (name: string): string =>
  name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** A text's words as names are compared, whatever stands between them. */
export const castWords = (text: string): string[] => castKey(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Words that only name what a field holds, or join its words: "full-figured" is "a full-figured build". */
const FRAME = new Set(
  "a an the and with of her his their is are build body figure frame skin face hair eyes breasts ass".split(
    " ",
  ),
);
/** What makes a detail an estimate. */
const ESTIMATE = /[~≈]|\b(?:about|around|roughly|nearly|almost|circa|approximately)\b/i;

/**
 * Whether two texts say the same detail: the same phrases between commas and
 * "and"s in any order, each of the same words in the same order but for the
 * ones that only frame them, and an estimate only the same as an estimate.
 * Any other word sets them apart, a "not" above all.
 */
export function sameDetail(one: string, other: string): boolean {
  if (castKey(one) === castKey(other)) return true;
  const said = (text: string): string =>
    text
      .split(/[,;]|\band\b/i)
      .map((phrase) =>
        castWords(phrase)
          .filter((word) => !FRAME.has(word) && !ESTIMATE.test(word))
          .join(" "),
      )
      .filter((phrase) => phrase !== "")
      .toSorted()
      .join(",");
  return (
    ESTIMATE.test(one) === ESTIMATE.test(other) && said(one) !== "" && said(one) === said(other)
  );
}

/** The first word of a name's key. */
export const firstWordKey = (name: string): string => castKey(name).split(" ")[0] ?? "";

/** Whether a name is a single word. */
export const isOneWord = (name: string): boolean => !castKey(name).includes(" ");

/**
 * Whether `now` describes what `before` does and something about it is new:
 * it keeps at least half of the words that say anything and adds one. A
 * remark on a detail ("wet from the rain") keeps too few to stand for it.
 */
export function retells(now: string, before: string): boolean {
  const said = (text: string) => new Set(castWords(text).filter((word) => !FRAME.has(word)));
  const [a, b] = [said(now), said(before)];
  return a.intersection(b).size * 2 >= b.size && a.difference(b).size > 0;
}

/** Whether one of two names is a single word that is the other's first: "Maren" and "Maren Holt". */
export const firstNameOf = (short: string, full: string): boolean =>
  isOneWord(short) && !isOneWord(full) && castKey(short) === firstWordKey(full);
