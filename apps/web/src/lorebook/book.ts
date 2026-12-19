import {
  cardScanDepth,
  cardTokenBudget,
  compareInChat,
  ENTRY_ACTIVATIONS,
  type EntryActivation,
  type EntryPlacement,
  type EntrySettings,
  type EntrySettingsPatch,
  entrySettings,
  entryTitle,
  type KeyProblem,
  keyProblem,
  type Lorebook,
  type LorebookEntry,
  lorebookScanDepth,
  PRESET_LIMITS,
  withEntrySettings,
} from "@ephemera/core";
import { fold, matchesFolded, searchWords } from "@/lib/find";
import { oneOf } from "@/lib/one-of.ts";

/*
 * The lorebook screen's editing rules. Activation, order and placement are
 * core's (packages/core/src/lorebook); this module only edits the book and
 * finds entries in it. Card data, not chat content.
 */

const settingsCache = new WeakMap<LorebookEntry, EntrySettings>();

/** `entrySettings(entry)` cached per immutable entry object. */
export function cachedEntrySettings(entry: LorebookEntry): EntrySettings {
  const known = settingsCache.get(entry);
  if (known !== undefined) return known;
  const parsed = entrySettings(entry);
  settingsCache.set(entry, parsed);
  return parsed;
}

/**
 * Keys already checked, so no render compiles a pattern twice (a hostile book
 * could hold hundreds of thousands). Card data, not chat content; bounded,
 * after which new keys are still checked but no longer remembered.
 */
const checked = new Map<string, KeyProblem | null>();
const MAX_CHECKED = 300_000;
const SLASH_CODE = 47;

function problemOf(key: string, useRegex: boolean): KeyProblem | null {
  // Plain keys that do not begin with `/` can never parse as a pattern (`parseKey` in core).
  if (!useRegex && (key.length === 0 || key.charCodeAt(0) !== SLASH_CODE)) return null;
  const id = `${useRegex ? "r" : "p"}${key}`;
  const known = checked.get(id);
  if (known !== undefined) return known;
  const problem = keyProblem(key, useRegex);
  if (checked.size < MAX_CHECKED) checked.set(id, problem);
  return problem;
}

type KeyProblems = { key: string; problem: KeyProblem }[];

const EMPTY_PROBLEMS: KeyProblems = [];
const EMPTY_KEY_SET: ReadonlySet<string> = new Set();

function problemsOf(keys: readonly string[], useRegex: boolean): KeyProblems {
  let problems: KeyProblems | undefined;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined) continue;
    const problem = problemOf(key, useRegex);
    if (problem !== null) {
      problems ??= [];
      problems.push({ key, problem });
    }
  }
  return problems ?? EMPTY_PROBLEMS;
}

const primaryProblemsCache = new WeakMap<LorebookEntry, KeyProblems>();
const secondaryProblemsCache = new WeakMap<LorebookEntry, KeyProblems>();
const badKeysCache = new WeakMap<LorebookEntry, ReadonlySet<string>>();

/** The entry's keys that can never match, and why. */
export function entryKeyProblems(entry: LorebookEntry): KeyProblems {
  const known = primaryProblemsCache.get(entry);
  if (known !== undefined) return known;
  const problems = problemsOf(entry.keys, entry.useRegex);
  primaryProblemsCache.set(entry, problems);
  return problems;
}

/** Cached set of primary keys that can never match; shared empty set when all keys are valid. */
export function entryBadKeys(entry: LorebookEntry): ReadonlySet<string> {
  const known = badKeysCache.get(entry);
  if (known !== undefined) return known;
  const problems = entryKeyProblems(entry);
  const bad =
    problems.length === 0 ? EMPTY_KEY_SET : new Set(problems.map((problem) => problem.key));
  badKeysCache.set(entry, bad);
  return bad;
}

/** The entry's secondary keys that can never match, and why (prepared like the keys). */
export function secondaryKeyProblems(entry: LorebookEntry): KeyProblems {
  const known = secondaryProblemsCache.get(entry);
  if (known !== undefined) return known;
  const problems = problemsOf(entry.secondaryKeys ?? [], entry.useRegex);
  secondaryProblemsCache.set(entry, problems);
  return problems;
}

/** Whether any of the entry's keys or secondary keys can never match. */
const needsFix = (entry: LorebookEntry) =>
  entryKeyProblems(entry).length > 0 || secondaryKeyProblems(entry).length > 0;

const toFixCache = new WeakMap<readonly LorebookEntry[], number>();

/** How many entries have a key or secondary key that never matches. */
export function entriesToFix(entries: readonly LorebookEntry[]): number {
  const known = toFixCache.get(entries);
  if (known !== undefined) return known;
  let count = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry !== undefined && needsFix(entry)) count += 1;
  }
  toFixCache.set(entries, count);
  return count;
}

/**
 * The book's settings as the fields show them: the card's values when
 * activation uses them, else empty (the defaults), and the depth it reads.
 */
export function bookSettings(book: Lorebook) {
  return {
    depth: cardScanDepth(book),
    effectiveDepth: lorebookScanDepth(book),
    budget: cardTokenBudget(book),
    chaining: book.recursiveScanning === true,
  };
}

const poolsCache = new WeakMap<readonly LorebookEntry[], string[]>();

/** The event pool names the book's entries use, each once, in book order: the editor's suggestions. */
export function bookPools(book: Lorebook): string[] {
  const known = poolsCache.get(book.entries);
  if (known !== undefined) return known;
  let seen: Set<string> | undefined;
  for (let i = 0; i < book.entries.length; i += 1) {
    const entry = book.entries[i];
    if (entry === undefined) continue;
    const names = cachedEntrySettings(entry).poolNames;
    if (names.length === 0) continue;
    seen ??= new Set();
    for (let j = 0; j < names.length; j += 1) {
      const name = names[j];
      if (name !== undefined) seen.add(name);
    }
  }
  const pools = seen === undefined ? [] : [...seen];
  poolsCache.set(book.entries, pools);
  return pools;
}

/** The book with one entry changed; every field it does not name stays as it was. */
export function withEntry(book: Lorebook, index: number, change: Partial<LorebookEntry>): Lorebook {
  const existing = book.entries[index];
  if (existing === undefined) return book;
  const entries = book.entries.slice();
  entries[index] = { ...existing, ...change };
  return { ...book, entries };
}

/**
 * The book with one entry's native settings changed through core's one
 * writer (`withEntrySettings`); every other field and setting stays.
 */
export function withSettings(book: Lorebook, index: number, patch: EntrySettingsPatch): Lorebook {
  const existing = book.entries[index];
  if (existing === undefined) return book;
  const entries = book.entries.slice();
  entries[index] = withEntrySettings(existing, patch);
  return { ...book, entries };
}

/** Whether a value is one of the editor's three activation choices (core's `entryActivation`). */
export const isActivation = oneOf(ENTRY_ACTIVATIONS);

/** The chance "By chance" starts from when the card holds none between 1% and 99%. */
const DEFAULT_CHANCE = 10;

/**
 * The fields that make the entry go in as `next`, through core's settings
 * writer. "By chance" switches the chance on, keeping a stored 1% to 99%;
 * leaving it, or choosing "Always", switches it off and keeps the number.
 */
export function activationChange(
  entry: LorebookEntry,
  next: EntryActivation,
): Partial<LorebookEntry> {
  const { chance, probability } = cachedEntrySettings(entry);
  let patch: EntrySettingsPatch = {};
  if (next === "chance") {
    const kept = probability !== null && probability >= 1 && probability <= 99;
    patch = { useProbability: true, probability: kept ? probability : DEFAULT_CHANCE };
  } else if (chance !== null && (next === "always" || entry.constant === true)) {
    patch = { useProbability: false };
  }
  return {
    constant: next !== "keywords",
    settings: withEntrySettings(entry, patch).settings ?? {},
  };
}

export type RemovedEntry = { entry: LorebookEntry; index: number };

export function withRestored(book: Lorebook, removed: RemovedEntry): Lorebook {
  const entries = [...book.entries];
  entries.splice(Math.min(removed.index, entries.length), 0, removed.entry);
  return { ...book, entries };
}

const foldedEntryCache = new WeakMap<LorebookEntry, { index: number; folded: string }>();

/** Folded title + keys + secondary keys + content, cached per immutable entry object. */
function foldedEntryText(entry: LorebookEntry, index: number): string {
  const known = foldedEntryCache.get(entry);
  if (known !== undefined && known.index === index) return known.folded;
  const secondary = entry.secondaryKeys;
  const parts: string[] = [entryTitle(entry, index)];
  for (let i = 0; i < entry.keys.length; i += 1) {
    const key = entry.keys[i];
    if (key !== undefined) parts.push(key);
  }
  if (secondary !== undefined) {
    for (let i = 0; i < secondary.length; i += 1) {
      const key = secondary[i];
      if (key !== undefined) parts.push(key);
    }
  }
  parts.push(entry.content);
  const folded = fold(parts.join("\n"));
  foldedEntryCache.set(entry, { index, folded });
  return folded;
}

/** The list's groups, in the order the prompt speaks them. */
const LIST_GROUPS = ["before", "after", "examples", "authorsNote", "chat", "notSent"] as const;
export type ListGroup = (typeof LIST_GROUPS)[number];

const GROUP_RANK: Record<ListGroup, number> = {
  before: 0,
  after: 1,
  examples: 2,
  authorsNote: 3,
  chat: 4,
  notSent: 5,
};

const GROUP_OF: Record<EntryPlacement, ListGroup> = {
  before: "before",
  after: "after",
  examplesTop: "examples",
  examplesBottom: "examples",
  anTop: "authorsNote",
  anBottom: "authorsNote",
  depth: "chat",
};

/** Within a group: example dialogue before, then after; the Author's Note above, then below. */
const PLACE_RANK: Record<EntryPlacement, number> = {
  before: 0,
  after: 0,
  examplesTop: 0,
  examplesBottom: 1,
  anTop: 0,
  anBottom: 1,
  depth: 0,
};

/** One group of the list: the entries shown, and how many it holds before Find. */
export interface ShownGroup {
  group: ListGroup;
  indexes: number[];
  total: number;
}

interface SortedBook {
  sorted: number[];
  groups: ListGroup[];
  unfiltered: ShownGroup[];
}

const sortedBookCache = new WeakMap<readonly LorebookEntry[], SortedBook>();

function sortedBook(entries: readonly LorebookEntry[]): SortedBook {
  const known = sortedBookCache.get(entries);
  if (known !== undefined) return known;
  const count = entries.length;
  const settings = new Array<EntrySettings>(count);
  const groups = new Array<ListGroup>(count);
  const sorted = new Array<number>(count);
  for (let i = 0; i < count; i += 1) {
    const entry = entries[i];
    if (entry === undefined) throw new Error("no such entry");
    const setting = cachedEntrySettings(entry);
    settings[i] = setting;
    groups[i] = GROUP_OF[setting.placement];
    sorted[i] = i;
  }
  const order = PRESET_LIMITS.defaultOrder;
  sorted.sort((a, b) => {
    const first = settings[a];
    const second = settings[b];
    if (first === undefined || second === undefined) throw new Error("no such entry");
    const byGroup = GROUP_RANK[GROUP_OF[first.placement]] - GROUP_RANK[GROUP_OF[second.placement]];
    if (byGroup !== 0) return byGroup;
    let byPlace: number;
    if (first.placement === "depth" && second.placement === "depth") {
      // Every lorebook depth block has the default order; depth and role decide.
      byPlace = compareInChat(
        { depth: first.depth, role: first.role, order },
        { depth: second.depth, role: second.role, order },
      );
    } else {
      byPlace = PLACE_RANK[first.placement] - PLACE_RANK[second.placement];
    }
    if (byPlace !== 0) return byPlace;
    const byOrder = (entries[a]?.insertionOrder ?? 0) - (entries[b]?.insertionOrder ?? 0);
    return byOrder === 0 ? b - a : byOrder;
  });
  const byGroup = new Map<ListGroup, ShownGroup>();
  for (let i = 0; i < count; i += 1) {
    const index = sorted[i];
    if (index === undefined) continue;
    const group = groups[index];
    if (group === undefined) continue;
    let shown = byGroup.get(group);
    if (shown === undefined) {
      shown = { group, indexes: [], total: 0 };
      byGroup.set(group, shown);
    }
    shown.total += 1;
    shown.indexes.push(index);
  }
  const unfiltered: ShownGroup[] = [];
  for (const group of LIST_GROUPS) {
    const shown = byGroup.get(group);
    if (shown !== undefined) unfiltered.push(shown);
  }
  const result = { sorted, groups, unfiltered };
  sortedBookCache.set(entries, result);
  return result;
}

/**
 * The entries the list shows, grouped in speaking order, each group in the
 * order the prompt sends it: insertion order (core's rule); example and
 * Author's Note entries by their side first; entries in the chat deepest
 * first, then as the assembly orders one depth (`compareInChat`). Found by
 * `query` and, when `toFix`, only those with a key that never matches.
 * Groups without entries are left out.
 */
export function findEntries(entries: LorebookEntry[], query: string, toFix: boolean): ShownGroup[] {
  const { sorted, groups: groupByIndex, unfiltered } = sortedBook(entries);
  const words = searchWords(query);
  if (words.length === 0 && !toFix) return unfiltered;
  const groups = new Map<ListGroup, ShownGroup>();
  for (let i = 0; i < sorted.length; i += 1) {
    const index = sorted[i];
    if (index === undefined) continue;
    const entry = entries[index];
    const group = groupByIndex[index];
    if (entry === undefined || group === undefined) continue;
    let shown = groups.get(group);
    if (shown === undefined) {
      shown = { group, indexes: [], total: 0 };
      groups.set(group, shown);
    }
    shown.total += 1;
    if (words.length > 0 && !matchesFolded(words, foldedEntryText(entry, index))) continue;
    if (toFix && !needsFix(entry)) continue;
    shown.indexes.push(index);
  }
  const result: ShownGroup[] = [];
  for (const group of LIST_GROUPS) {
    const shown = groups.get(group);
    if (shown !== undefined) result.push(shown);
  }
  return result;
}

/** The entries in the list's order, as found: the order focus moves in. */
export const listOrder = (groups: readonly ShownGroup[]) =>
  groups.flatMap((group) => group.indexes);
