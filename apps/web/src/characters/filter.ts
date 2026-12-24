import { addressUser, type CharacterSummary, hasTag, tagKey, uniqueTags } from "@ephemera/core";
import { byName, fold, matchesFolded, searchWords } from "@/lib/find";

export type Order = "recent" | "name" | "stories";

interface GalleryFilter {
  query: string;
  tags: string[];
  order: Order;
}

const haystackCache = new WeakMap<CharacterSummary, string>();

function characterHaystack(character: CharacterSummary): string {
  const known = haystackCache.get(character);
  if (known !== undefined) return known;
  const parts = [character.name, character.nickname, character.creator, ...character.tags];
  const folded = fold(parts.join("\n"));
  haystackCache.set(character, folded);
  return folded;
}

function matchesCharacter(
  character: CharacterSummary,
  words: readonly string[],
  tags: readonly string[],
): boolean {
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (tag !== undefined && !hasTag(character.tags, tag)) return false;
  }
  if (words.length === 0) return true;
  return matchesFolded(words, characterHaystack(character));
}

/** How each order sorts two characters; those equal in it go by the most recent edit. */
const COMPARE: Record<Order, (a: CharacterSummary, b: CharacterSummary) => number> = {
  recent: () => 0,
  name: (a, b) => byName(a.name, b.name),
  // A character without a story comes after every one with a story.
  stories: (a, b) =>
    Number(b.story !== null) - Number(a.story !== null) || (b.story?.at ?? 0) - (a.story?.at ?? 0),
};

/**
 * Search by name, nickname, creator or tag (every word must match somewhere),
 * keep characters carrying every checked tag, then order them.
 */
export function filterCharacters(
  characters: CharacterSummary[],
  { query, tags, order }: GalleryFilter,
): CharacterSummary[] {
  const words = searchWords(query);
  const found: CharacterSummary[] = [];
  for (let i = 0; i < characters.length; i += 1) {
    const character = characters[i];
    if (character !== undefined && matchesCharacter(character, words, tags)) {
      found.push(character);
    }
  }
  const compare = COMPARE[order];
  return found.sort((a, b) => compare(a, b) || b.updatedAt - a.updatedAt);
}

/** Count of characters matching the active search and tag filters, without sorting. */
export function countFilteredCharacters(
  characters: readonly CharacterSummary[],
  { query, tags }: Pick<GalleryFilter, "query" | "tags">,
): number {
  const words = searchWords(query);
  if (words.length === 0 && tags.length === 0) return characters.length;
  let count = 0;
  for (let i = 0; i < characters.length; i += 1) {
    const character = characters[i];
    if (character !== undefined && matchesCharacter(character, words, tags)) count += 1;
  }
  return count;
}

/** A tile's caption: what kind of line it is, so the story's can carry its mark. */
interface TileCaption {
  kind: "story" | "pitch" | "tags";
  text: string;
}

/**
 * What a character's tile says under its name: the story to continue, else
 * the pitch, else the tags; the creator comes first where names repeat.
 */
export function tileCaption(
  { story, pitch, tags, creator }: CharacterSummary,
  showCreator: boolean,
): TileCaption {
  const [kind, line]: [TileCaption["kind"], string] =
    story !== null
      ? ["story", addressUser(story.title)]
      : pitch !== ""
        ? ["pitch", pitch]
        : ["tags", tags.join(", ")];
  return { kind, text: [showCreator ? creator : "", line].filter(Boolean).join("; ") };
}

/** Whether a search or a tag filter narrows the list. */
export const isFiltering = ({ query, tags }: Pick<GalleryFilter, "query" | "tags">): boolean =>
  query.trim() !== "" || tags.length > 0;

const tagCountsCache = new WeakMap<readonly CharacterSummary[], [tag: string, count: number][]>();

/**
 * Every tag with the number of characters carrying it, most used first.
 * Spellings that differ only in case count as one tag, shown in its most
 * used spelling.
 */
export function tagCounts(characters: CharacterSummary[]): [tag: string, count: number][] {
  const known = tagCountsCache.get(characters);
  if (known !== undefined) return known;
  const groups = new Map<string, Map<string, number>>();
  for (const character of characters) {
    for (const tag of uniqueTags(character.tags)) {
      const key = tagKey(tag);
      const spellings = groups.get(key) ?? new Map<string, number>();
      spellings.set(tag, (spellings.get(tag) ?? 0) + 1);
      groups.set(key, spellings);
    }
  }
  const counts = [...groups.values()].map((spellings): [string, number] => {
    let shown = "";
    let most = 0;
    let total = 0;
    for (const [tag, count] of spellings) {
      total += count;
      if (count > most) [shown, most] = [tag, count];
    }
    return [shown, total];
  });
  counts.sort(([a, x], [b, y]) => y - x || byName(a, b));
  tagCountsCache.set(characters, counts);
  return counts;
}

const repeatedNamesCache = new WeakMap<readonly CharacterSummary[], Set<string>>();

/** Names shared by more than one character, whose captions then show the creator. */
export function repeatedNames(characters: CharacterSummary[]): Set<string> {
  const known = repeatedNamesCache.get(characters);
  if (known !== undefined) return known;
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of characters) {
    const key = fold(name);
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  repeatedNamesCache.set(characters, repeated);
  return repeated;
}
