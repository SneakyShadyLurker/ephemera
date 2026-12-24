/**
 * A name as the cast matches it: compatibility-decomposed, marks stripped,
 * lower case, whitespace collapsed. For name matching only (resolution, the
 * player exclusion, the sheet overlay's fallback), never an id.
 */
export const castKey = (name: string): string =>
  name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** A text's words as names are compared, whatever stands between them. */
export const castWords = (text: string): string[] => castKey(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether `text` has a word `other` lacks, whatever their order, case and marks: it says something more. */
export const saysMore = (text: string, other: string): boolean => {
  const had = new Set(castWords(other));
  return castWords(text).some((word) => !had.has(word));
};

/** The first word of a name's key. */
export const firstWordKey = (name: string): string => castKey(name).split(" ")[0] ?? "";

/** Whether a name is a single word. */
export const isOneWord = (name: string): boolean => !castKey(name).includes(" ");
