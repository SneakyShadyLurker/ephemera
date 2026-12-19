/*
 * Find and order by name, the same on every list: the gallery, the lorebook
 * library, a book's entries and the checklists.
 */

// U+005E (`^`) and U+0060 (`` ` ``) match `\p{Diacritic}` in Unicode, so route them through NFD stripping too.
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ASCII fast-path check
const NEEDS_NORMALIZE = /[^\x00-\x7F]|[`^]/;

/** Lowercase without diacritics, so "ines" finds "Inès". */
export const fold = (text: string): string =>
  NEEDS_NORMALIZE.test(text)
    ? text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
    : text.toLowerCase();

/** Pre-folded search terms from a query, computed once per list pass. */
export function searchWords(query: string): string[] {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  return fold(trimmed).split(/\s+/).filter(Boolean);
}

/** Whether every folded search word appears in an already-folded haystack. */
export function matchesFolded(words: readonly string[], foldedHaystack: string): boolean {
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word !== undefined && !foldedHaystack.includes(word)) return false;
  }
  return true;
}

/**
 * Whether every word of `query` appears somewhere in `texts`, case and
 * accents aside. An empty query matches everything.
 */
export function matches(query: string, ...texts: string[]): boolean {
  const words = searchWords(query);
  if (words.length === 0) return true;
  return matchesFolded(words, fold(texts.join("\n")));
}

const loose = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const exact = new Intl.Collator(undefined, { numeric: true });

/**
 * By name as a person reads it, in the reader's locale: case and accents
 * aside and numbers by value ("Book 2" before "Book 10"), then exactly, so
 * the order is stable.
 */
export const byName = (a: string, b: string): number => loose.compare(a, b) || exact.compare(a, b);
