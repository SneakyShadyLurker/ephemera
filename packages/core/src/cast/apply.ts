import { withoutUndefined } from "../json.ts";
import {
  castIdentity,
  discoveredCastAnchor,
  effectiveCastAnchor,
  groundedCastChanges,
  leadingTo,
  namedInTurns,
} from "./effective.ts";
import { castKey, castWords, firstNameOf, firstWordKey, isOneWord, retells } from "./key.ts";
import { CAST_LIMITS as L } from "./limits.ts";
import { asSeen } from "./measures.ts";
import {
  CAST_ANCHOR_FIELDS,
  CAST_BODY_FIELDS,
  CAST_HIDDEN_BESIDE_SHOWN,
  CAST_HIDDEN_OF_SCENE,
  CAST_STATE_FIELDS,
  type CastAnchorField,
  type CastChange,
  type CastChanges,
  type CastEntry,
  type CastRegister,
  type CastSeedEntry,
  type CastSheetEntry,
  emptyCastAnchor,
  emptyCastState,
  STRANGER_KNOWS,
  setAnchorFields,
} from "./register.ts";

/*
 * The register's changes, pure: the keeper's answer applied to the register
 * the browser sent, a register seeded from a cast sheet, and a sheet laid
 * over a register. Chat content in and out; nothing is kept.
 */

interface ApplyOptions {
  /** The persona's name: never an entry. Null drops nothing. */
  player: string | null;
  /** A new entry's id; called once per new entry. */
  newId: () => string;
  /**
   * Ids of entries the owner removed. They stay in `register` and resolve
   * by name and `aka` like any entry, so the keeper cannot add them again;
   * a change or an `absent` that resolves to one leaves it as it was. They
   * are the first to leave a full register for a newcomer (`withinCapacity`);
   * one that left resolves through `previous` instead and stays removed.
   */
  removed?: ReadonlySet<string>;
  /**
   * Every entry the chat has known: a name `register` lacks that one of
   * them carries keeps that entry's id, names and anchor (which a change
   * only fills), never its state, so the owner's corrections and removals
   * stay attached.
   */
  previous?: CastRegister;
  /** Exact shown text of this batch, required for development and continuity updates. */
  shown?: readonly string[];
  /**
   * The owner's corrections by entry id. Their anchor fields are locked even
   * when explicitly cleared, and an entry with one is never retired unless
   * it was removed. A corrected name is one of the entry's names where
   * `previous` is searched: `previous` holds entries as recorded, and the
   * story may use the name the owner gave.
   */
  corrected?: Readonly<Record<string, { anchor: Partial<CastEntry["anchor"]> }>>;
  /** The card's sheet entries: whoever one of them is, by id or by name, is never retired. */
  sheet?: readonly CastSheetEntry[];
}

/** Whether the entry's name or an earlier one has `key`. */
const named = (entry: CastEntry, key: string): boolean =>
  castKey(entry.anchor.name) === key || entry.aka.some((aka) => castKey(aka) === key);

/**
 * The entry a name means (one rule for the keeper's changes and the sheet's
 * overlay): exact on the name or an `aka`; else the single entry that one
 * of the two names a first name of the other ("Maren" and "Maren Holt").
 * None (-1) when no entry or more than one matches that way.
 */
function resolve(entries: readonly CastEntry[], name: string): number {
  const exact = exactly(entries, name);
  return exact !== -1 ? exact : byFirstName(entries, name);
}

/** Shared name resolution for lifecycle bookkeeping as well as overlays and keeper changes. */
export const resolveCastEntry = (register: CastRegister, name: string): CastEntry | undefined =>
  register.entries[resolve(register.entries, name)];

/** Recover chat identities into a catch-up input, never their old scene state. */
export function withKnownIdentities(register: CastRegister, previous: CastRegister): CastRegister {
  const entries = [...register.entries];
  const ids = new Set(entries.map((entry) => entry.id));
  for (const entry of previous.entries) {
    if (ids.has(entry.id) || resolve(entries, entry.anchor.name) !== -1 || !hasRoom(entries))
      continue;
    entries.push({ ...castIdentity(entry), state: emptyCastState(false) });
    ids.add(entry.id);
  }
  return { entries };
}

/** A primary name outranks an alias; never guess between competing aliases. */
const exactly = (entries: readonly CastSheetEntry[], name: string): number => {
  const key = castKey(name);
  const primary = entries.findIndex((entry) => castKey(entry.anchor.name) === key);
  if (primary !== -1) return primary;
  const alias = uniqueIndex(entries, (entry) => entry.aka.some((other) => castKey(other) === key));
  if (
    alias !== -1 &&
    isOneWord(name) &&
    entries.some(
      (entry) => entry.id !== entries[alias]?.id && firstWordKey(entry.anchor.name) === key,
    )
  )
    return -1;
  return alias;
};

function uniqueIndex(
  entries: readonly CastSheetEntry[],
  matches: (entry: CastSheetEntry) => boolean,
): number {
  let at = -1;
  for (const [index, entry] of entries.entries()) {
    if (!matches(entry)) continue;
    if (at === -1) at = index;
    else if (entries[at]?.id !== entry.id) return -1;
  }
  return at;
}

/** The single entry that `name` is a first name of, or that is a first name of `name`; else -1. */
function byFirstName(entries: readonly CastEntry[], name: string): number {
  return uniqueIndex(
    entries,
    (entry) => firstNameOf(name, entry.anchor.name) || firstNameOf(entry.anchor.name, name),
  );
}

/**
 * Where a change's name lands in `entries`: exactly by the name or an `aka`,
 * else exactly by its `was`, else by first name; `renamed` when the entry
 * learns the name (a `was`, or a fuller name for a one-word entry). A `was`
 * names whom the keeper means, so it goes before any inference.
 */
function locate(
  entries: readonly CastEntry[],
  knownAs: readonly CastEntry[],
  name: string,
  change: CastChange,
): { at: number; earlier?: number; renamed: boolean } {
  // Within each tier the active branch wins. The identity index can
  // include discarded alternatives, or only one of two live namesakes.
  let ambiguous = false;
  for (const candidate of [name, change.was]) {
    if (candidate === undefined) continue;
    const renamed = candidate !== name;
    const at = exactly(entries, candidate);
    if (at !== -1) return { at, renamed };
    const key = castKey(candidate);
    const matches = entries.filter(
      (entry) => named(entry, key) || firstNameOf(candidate, entry.anchor.name),
    );
    // A short name in history must not steal a live first-name match.
    // Still consider an explicit rename before inferring the person.
    if (matches.length > 0) {
      if (!renamed) ambiguous = matches.length > 1;
      continue;
    }
    const earlier = exactly(knownAs, candidate);
    if (earlier !== -1) return { at: -1, earlier, renamed };
  }
  if (ambiguous) return { at: -1, renamed: false };
  const at = byFirstName(entries, name);
  if (at === -1) return { at, earlier: byFirstName(knownAs, name), renamed: false };
  return { at, renamed: firstNameOf(entries[at]?.anchor.name ?? "", name) };
}

/**
 * An entry found through what the chat knew, under the name the keeper
 * wrote: that name becomes hers, unless it is her name or only the first
 * name of one she has (then that fuller name); every other name either
 * reading knew joins `aka` (by `castKey`, newest kept past the limit).
 */
function reconciled(target: CastEntry, known: CastEntry, name: string): CastEntry {
  const key = castKey(name);
  const own = [target.anchor.name, known.anchor.name].find(
    (other) => castKey(other) === key || firstNameOf(name, other),
  );
  const anchor = { ...target.anchor, name: own ?? name };
  const seen = new Set([castKey(anchor.name)]);
  const aka: string[] = [];
  const earlier = [...known.aka, known.anchor.name, ...target.aka, target.anchor.name];
  for (const other of earlier) {
    const otherKey = castKey(other);
    if (seen.has(otherKey)) continue;
    seen.add(otherKey);
    aka.push(other);
  }
  return { ...target, anchor, aka: aka.slice(-L.aka) };
}

/** `entry` under the name the chat now gives it, the old one kept in `aka`. */
const renamedTo = (entry: CastEntry, name: string): CastEntry => ({
  ...entry,
  anchor: { ...entry.anchor, name },
  aka: withAka({ ...entry, anchor: { ...entry.anchor, name } }, entry.anchor.name),
});

/** Whether a register has room for one more entry: the one capacity rule. */
const hasRoom = (entries: readonly CastEntry[]): boolean => entries.length < L.entries;

/** Whether a newcomer may take the entry's place in a full register: a minor who is away. */
const retirable = (entry: CastEntry): boolean => entry.role === "minor" && !entry.state.present;

/**
 * Whether a register can take someone new: it has room, or holds someone a
 * newcomer may retire. What a keeper call is told; whom the owner's
 * corrections and the sheet spare besides is known only where the changes
 * are applied.
 */
export const castAdmitsNew = (register: CastRegister): boolean =>
  hasRoom(register.entries) || register.entries.some(retirable);

/**
 * `entries` back within `CAST_LIMITS.entries` after a batch that added
 * `added` (ids, in order). For each entry over, one the owner removed goes
 * first, in register order and whatever else it is: no reader is shown it,
 * so it should not cost a live slot. Then the retirable one known before
 * the batch and last in the scene longest ago goes (never seen first, ties
 * in register order), `spared` ids excepted. With no one left to retire,
 * the batch's newest additions are refused instead.
 */
function withinCapacity(
  entries: readonly CastEntry[],
  added: readonly string[],
  spared: ReadonlySet<string>,
  removed: ReadonlySet<string>,
): readonly CastEntry[] {
  const over = entries.length - L.entries;
  if (over <= 0) return entries;
  const fresh = new Set(added);
  const known = entries.filter((entry) => !fresh.has(entry.id));
  const out = new Set(
    [
      ...known.filter((entry) => removed.has(entry.id)),
      ...known
        .filter((entry) => !removed.has(entry.id) && !spared.has(entry.id) && retirable(entry))
        .toSorted((a, b) => (a.seen ?? -1) - (b.seen ?? -1)),
    ]
      .slice(0, over)
      .map((entry) => entry.id),
  );
  for (const id of added.toReversed().slice(0, over - out.size)) out.add(id);
  return entries.filter((entry) => !out.has(entry.id));
}

/**
 * Everyone in the scene marked as seen now: one past the highest count the
 * register holds. An entry the owner removed stays as it was.
 */
function seenNow(entries: readonly CastEntry[], removed: ReadonlySet<string>): CastEntry[] {
  const now = entries.reduce((latest, entry) => Math.max(latest, entry.seen ?? 0), 0) + 1;
  return entries.map((entry) =>
    entry.state.present && !removed.has(entry.id) ? { ...entry, seen: now } : entry,
  );
}

/** Whether `name` is the player: the whole name, or one word that is the player's first. */
function isPlayer(name: string, player: string | null): boolean {
  if (player === null || castKey(player) === "") return false;
  const key = castKey(name);
  return key === castKey(player) || (isOneWord(name) && key === firstWordKey(player));
}

/** `aka` with `earlier` added, oldest dropped past the limit; unchanged when it is the name or known. */
function withAka(entry: CastEntry, earlier: string): string[] {
  const key = castKey(earlier);
  if (named(entry, key)) return entry.aka;
  return [...entry.aka, earlier].slice(-L.aka);
}

/** What passes with the moment: a piece with one of these says how a body is now, not what it is like. */
const PASSING =
  /\b(?:wet|damp|soaked|slick|glisten\w*|sweat\w*|flushed|goose(?:bumps|flesh)|stiff\w*|hard|erect|swollen|trembl\w*|quiver\w*|sway\w*|jiggl\w*|bounc\w*|parted|spread|smeared|dripping|bruis\w*)\b/i;
/** A sight without its passing pieces, between commas or before an "and"; "" when nothing else is left. */
const withoutPassing = (text: string): string =>
  text
    .split(/(?<=[,;])|(?=\s(?:and|with|but)\s)/)
    .filter((piece) => !PASSING.test(piece))
    .join("")
    .replace(/^(?:[\s,;]+|(?:and|with|but)\s)+|[\s,;]+$/g, "");

/** Words of a change to a body that stays: what is worn in it, drawn on it, cut or grown. */
const LASTING =
  /^(?:pierc\w*|rings?|studs?|barbells?|tattoo\w*|ink(?:ed)?|scar\w*|brand(?:ed)?|shav\w*|wax\w*|trimm\w*|hairless|bald|grown|regrown|stubbl\w*|implants?|enlarg\w*|augment\w*|surg\w*|reduc(?:ed|tion)|bigger|larger|fuller|heavier|smaller)$/;
/**
 * Whether a sight or its quote names a lasting change that the detail as it
 * was does not. Other words, or another language, leave it to the keeper's
 * own `developments`: a remark taken for a change would stay in the story.
 */
function tellsChange(field: CastAnchorField, text: string, was: string): boolean {
  const before = new Set(castWords(was));
  return castWords(text).some(
    (word) =>
      !before.has(word) && (LASTING.test(word) || (field === "genitals" && word === "smooth")),
  );
}

/** Whose the words that follow are, up to a few words on: "Mara's pale", "your". */
const OWNER = /(?<![\p{L}'])(your|my|our|his|her|their|\p{L}+'s)\s(?:[\p{L}-]+,?\s){0,3}$/u;
/** "she's", "it's": a verb, no owner. */
const IS = /^(?:she|he|it|that|there|who|here|what)'s$/;

/**
 * Whether a sentence of the turns says `text` of `entry`: it names none of
 * the `others`, gives the words to no one else ("your", "Mara's", "his" of a
 * woman), and has the entry's name, if at all, before them. "The man with
 * blue eyes watches Ruth" says nothing of Ruth.
 */
function saidOf(
  entry: CastEntry,
  others: readonly CastEntry[],
  shown: readonly string[],
  text: string,
): boolean {
  const names = new Set([entry.anchor.name, ...entry.aka].map(firstWordKey));
  const named = (words: string) => castWords(words).some((word) => names.has(word));
  const own = { female: "her", male: "his", other: "their" }[entry.anchor.gender];
  return shown
    .flatMap((turn) => turn.split(/(?<=[.!?…]["'”’*]*)\s+|\n+/u))
    .some((sentence) => {
      const before = leadingTo(sentence, text);
      if (before === null || namedInTurns(others, [sentence], null).size > 0) return false;
      const owner = OWNER.exec(before)?.[1] ?? "";
      if (owner === own) return true;
      if (owner !== "" && !IS.test(owner)) return named(owner);
      return named(before) || !named(sentence);
    });
}

/**
 * `entry` with the change's anchor filled where empty, its role and state
 * written, its knowledge items added and its hidden fields set or ended: by
 * `""`, or by a write of the same state field unless that field's hidden
 * value stands beside the shown one or the change sends it again. What the
 * player saw in `shown` carries no exact measurement only canon knew.
 */
function changed(
  entry: CastEntry,
  change: CastChange,
  shown: readonly string[],
  others: readonly CastEntry[],
  correction: Partial<CastEntry["anchor"]> = {},
): CastEntry {
  const anchor = { ...entry.anchor };
  const given = setAnchorFields(change.anchor ?? {});
  for (const field of CAST_ANCHOR_FIELDS) {
    const value = given[field];
    if (value !== undefined && anchor[field] === "" && !(field in correction))
      anchor[field] = value;
  }
  // `other` is what a missing gender reads as, so a later answer may say which.
  if (change.gender !== undefined && anchor.gender === "other" && !("gender" in correction))
    anchor.gender = change.gender;
  const developments = { ...entry.developments };
  for (const field of CAST_ANCHOR_FIELDS) {
    const update = change.developments?.[field];
    if (update === undefined || field in correction) continue;
    // Empty baseline admission belongs to the original `anchor` path.
    if (anchor[field] !== "") developments[field] = update.value;
  }
  const continuity = { ...entry.continuity };
  for (const field of ["voice", "goals"] as const) {
    const update = change.continuity?.[field];
    if (update !== undefined) continuity[field] = update.value;
  }
  const knowledge = withKnowledge(continuity.knowledge ?? [], change.continuity?.knowledge ?? []);
  if (knowledge.length > 0) continuity.knowledge = knowledge;
  const hidden = { ...entry.hidden };
  for (const field of CAST_STATE_FIELDS) {
    // What the keeper writes in the state is shown now, so a fact it replaces is hidden no
    // longer. A surface leaves what it conceals in place (`CAST_HIDDEN_BESIDE_SHOWN`), and a
    // hidden value of the same change stands beside either.
    if (change.state?.[field] !== undefined && !CAST_HIDDEN_BESIDE_SHOWN.includes(field))
      delete hidden[field];
    const update = change.hidden?.[field];
    if (update === undefined) continue;
    if (update === "") delete hidden[field];
    else hidden[field] = update.value;
  }
  const discovered = { ...entry.discovered };
  const known = discoveredCastAnchor(entry, correction);
  // Over what the change itself fills in, too: a newcomer's canon arrives with the first sight of them.
  const truth = effectiveCastAnchor({ anchor, developments });
  const learned = asSeen(change.discovered ?? {}, truth, known, shown);
  for (const field of CAST_ANCHOR_FIELDS) {
    const update = learned[field];
    if (update !== undefined) discovered[field] = update;
  }
  // The player knew a part of the body as it was, and what they see now tells it whole with
  // a change that lasts. A keeper that records the sight leaves the change out in up to half of
  // its answers, and the narrator, who never reads discoveries, would tell the old state.
  const was = effectiveCastAnchor(entry);
  for (const field of CAST_BODY_FIELDS) {
    const sight = learned[field];
    if (sight?.basis !== "seen" || was[field] === "" || field in correction) continue;
    if (castKey(known[field]) !== castKey(was[field])) continue;
    const value = withoutPassing(sight.value);
    if (
      change.developments?.[field] === undefined &&
      retells(value, was[field]) &&
      tellsChange(field, `${value} ${sight.evidence}`, was[field])
    )
      developments[field] = value;
  }
  // A look recorded just now in words the player has just read is one they have seen: a keeper
  // that fills the record from a turn often leaves out that the turn showed it. The words have to
  // stand there as they are, more than one, and be said of them (`saidOf`), so nothing invented,
  // taken from lore or true of someone else gets by.
  for (const field of STRANGER_KNOWS) {
    const value = given[field];
    if (
      value !== undefined &&
      entry.anchor[field] === "" &&
      known[field] === "" &&
      learned[field] === undefined &&
      castWords(value).length > 1 &&
      value.length <= L.field &&
      saidOf(entry, others, shown, value)
    )
      discovered[field] = { value, basis: "seen", evidence: value };
  }
  // An entry whose last hidden field ended carries none.
  const { hidden: _hidden, ...rest } = entry;
  return {
    ...rest,
    role: change.role ?? entry.role,
    anchor,
    ...(Object.keys(developments).length === 0 ? {} : { developments }),
    ...(Object.keys(continuity).length === 0 ? {} : { continuity }),
    ...(entry.introduced === true || change.introduce !== undefined ? { introduced: true } : {}),
    ...(Object.keys(discovered).length === 0 ? {} : { discovered }),
    state: {
      ...entry.state,
      ...definedState(change.state),
      present: change.state?.present ?? (holdsState(change.state) || entry.state.present),
    },
    ...(Object.keys(hidden).length === 0 ? {} : { hidden }),
  };
}

/**
 * `entry` without the hidden fields that belong to the scene it was in
 * (`CAST_HIDDEN_OF_SCENE`): what an away entry keeps is what comes back with
 * it. An entry whose last hidden field ended carries none.
 */
function withoutSceneHidden(entry: CastEntry): CastEntry {
  if (!CAST_HIDDEN_OF_SCENE.some((field) => entry.hidden?.[field] !== undefined)) return entry;
  const { hidden: held, ...rest } = entry;
  const hidden = { ...held };
  for (const field of CAST_HIDDEN_OF_SCENE) delete hidden[field];
  return Object.keys(hidden).length === 0 ? rest : { ...rest, hidden };
}

/**
 * An entry's knowledge with a change's items added in order: one whose text
 * an item already has, as `castKey` reads both, is not added again, and past
 * `knowledgeItems` the oldest go. Nothing is removed otherwise: a fact that
 * ended is added as its correction.
 */
function withKnowledge(known: readonly string[], added: readonly { value: string }[]): string[] {
  const items = [...known];
  const keys = new Set(items.map(castKey));
  for (const { value } of added) {
    const key = castKey(value);
    if (keys.has(key)) continue;
    keys.add(key);
    items.push(value);
  }
  return items.slice(-L.knowledgeItems);
}

/** Whether a change's state sets at least one text field; `""` clears say nothing of presence. */
const holdsState = (state: CastChange["state"]): boolean =>
  CAST_STATE_FIELDS.some((key) => (state?.[key] ?? "") !== "");

/** The given state fields, without the ones the change left out. */
const definedState = (state: CastChange["state"]): Partial<CastEntry["state"]> =>
  withoutUndefined(state ?? {});

/**
 * The register after the keeper's changes: each change resolved
 * to an entry by name or `aka` or a single first-name match (a fuller name
 * renames a one-word entry), then `was`, then an identity the reply's earlier
 * the chat knew before (`previous`), else a new entry; the player's names dropped; a set anchor field never
 * rewritten; state written as given; an entry present when its change says so or
 * sets a state field, otherwise keeping its presence (a new one away);
 * a hidden field set by its grounded value and ended by `""` or, for a field
 * outside `CAST_HIDDEN_BESIDE_SHOWN`, by a write of the same state field;
 * `absent` names marked away; whoever is away after the batch keeps no hidden
 * field of the scene they left (`CAST_HIDDEN_OF_SCENE`), their other hidden
 * fields staying for their return. An entry is introduced by the keeper's
 * grounded `introduce` or by a shown turn writing its name (`namedInTurns`).
 * A newcomer to a full register retires an entry the owner removed, else the
 * away minor last in the scene longest ago (`withinCapacity`): never a
 * principal, someone present, a sheet entry, one the owner corrected, or one
 * this batch changed, marked away or named; with no such entry the newcomer
 * is refused. A retired entry stays in `previous`, so a return restores its
 * id and anchor and nothing more: `previous` knows the chat's people across
 * its branches, so anything further could come from another branch's future.
 * A removed one that returns that way stays removed.
 * Everyone present after the batch is marked `seen`.
 */
export function applyCastChanges(
  register: CastRegister,
  changes: CastChanges,
  {
    player,
    newId,
    removed = new Set(),
    previous,
    shown = [],
    corrected = {},
    sheet = [],
  }: ApplyOptions,
): CastRegister {
  changes = groundedCastChanges(changes, shown);
  const entries = [...register.entries];
  // New entries may overfill the register until the batch is read whole: who is retired for them
  // depends on where everyone stands at its end.
  const added: string[] = [];
  const spared = new Set([...Object.keys(corrected), ...sheet.map((item) => item.id)]);
  // `previous` as names are found in it, index for index: an owner's corrected name counts as an
  // earlier name, for the search alone, so nothing is stored and no earlier name gives way.
  const knownAs = (previous?.entries ?? []).map((entry) => {
    const name = corrected[entry.id]?.anchor.name ?? "";
    return castKey(name) === "" || named(entry, castKey(name))
      ? entry
      : { ...entry, aka: [...entry.aka, name] };
  });
  for (const [name, change] of Object.entries(changes.cast)) {
    if (isPlayer(name, player)) continue;
    // A fuller name for a one-word entry is that entry learning its name, as `was` says.
    const { at, earlier, renamed } = locate(entries, knownAs, name, change);
    const entry = entries[at];
    if (entry !== undefined) {
      if (removed.has(entry.id)) continue;
      spared.add(entry.id);
      entries[at] = changed(
        renamed ? renamedTo(entry, name) : entry,
        change,
        shown,
        entries.filter((other) => other.id !== entry.id),
        corrected[entry.id]?.anchor,
      );
      continue;
    }
    // Known to the chat before (`previous`): the entry keeps its id, found as above (a `was` and a
    // rename included); in the register under another name, that entry; a removed one stays.
    // What it lends is who she is and her looks, never her state: the turns read describe that.
    const found = earlier === undefined ? undefined : previous?.entries[earlier];
    if (found !== undefined) {
      const known: CastEntry = { ...castIdentity(found), state: emptyCastState(false) };
      const here = entries.findIndex((other) => other.id === known.id);
      const target = entries[here] ?? known;
      if (removed.has(known.id)) {
        if (here === -1 && hasRoom(entries)) entries.push(known);
        continue;
      }
      const identity =
        here !== -1 && named(target, castKey(name)) ? target : reconciled(target, known, name);
      const next = changed(
        identity,
        change,
        shown,
        entries.filter((other) => other.id !== target.id),
        corrected[target.id]?.anchor,
      );
      if (here !== -1) {
        spared.add(next.id);
        entries[here] = next;
      } else {
        added.push(next.id);
        entries.push(next);
      }
      continue;
    }
    const id = newId();
    added.push(id);
    entries.push(
      changed(
        {
          id,
          role: change.role ?? "minor",
          anchor: emptyCastAnchor(name, change.gender ?? "other"),
          aka: [],
          state: emptyCastState(false),
        },
        change,
        shown,
        entries,
      ),
    );
  }
  for (const name of changes.absent) {
    if (isPlayer(name, player)) continue;
    const at = resolve(entries, name);
    const entry = entries[at];
    if (entry === undefined || removed.has(entry.id)) continue;
    spared.add(entry.id);
    entries[at] = { ...entry, state: { ...entry.state, present: false } };
  }
  // Whoever the batch names is introduced, with or without the keeper's own `introduce`.
  for (const at of namedInTurns(entries, shown, player)) {
    const entry = entries[at];
    if (entry === undefined) continue;
    spared.add(entry.id);
    if (entry.introduced === true || removed.has(entry.id)) continue;
    entries[at] = { ...entry, introduced: true };
  }
  for (const item of sheet) {
    for (const name of [item.anchor.name, ...item.aka]) {
      const entry = entries[resolve(entries, name)];
      if (entry !== undefined) spared.add(entry.id);
    }
  }
  // Where someone stood and what they did unseen belong to the scene they left.
  const settled = entries.map((entry) =>
    entry.state.present || removed.has(entry.id) ? entry : withoutSceneHidden(entry),
  );
  return { entries: seenNow(withinCapacity(settled, added, spared, removed), removed) };
}

/** One-to-one matches. Reserve stronger claims before considering weaker ones. */
function sheetTargets(items: readonly CastSheetEntry[], entries: readonly CastEntry[]): number[] {
  const targets = items.map((item) => entries.findIndex((entry) => entry.id === item.id));
  const claim = (find: (item: CastSheetEntry) => number) => {
    const candidates = items.map((item, i) => (targets[i] === -1 ? find(item) : -1));
    for (const [i, at] of candidates.entries()) {
      if (
        at !== -1 &&
        !targets.includes(at) &&
        candidates.indexOf(at) === candidates.lastIndexOf(at)
      )
        targets[i] = at;
    }
  };
  claim((item) => {
    const key = castKey(item.anchor.name);
    return uniqueIndex(entries, (entry) => castKey(entry.anchor.name) === key);
  });
  // An unmatched subject that would also fit the short name makes it
  // ambiguous, even before either has been appended to the register.
  const candidatesFor = (item: CastSheetEntry) => {
    const others = items.filter((other, i) => other !== item && targets[i] === -1);
    const aliases = item.aka.filter(
      (alias) => !others.some((other) => firstNameOf(alias, other.anchor.name)),
    );
    return { people: [...entries, ...others], names: [item.anchor.name, ...aliases] };
  };
  claim((item) => {
    const { people, names } = candidatesFor(item);
    const matches = new Set(names.map((name) => exactly(people, name)));
    matches.delete(-1);
    const at = matches.size === 1 ? ([...matches][0] ?? -1) : -1;
    return at < entries.length ? at : -1;
  });
  claim((item) => {
    const { people, names } = candidatesFor(item);
    const at = uniqueIndex(people, (entry) =>
      names.some(
        (name) => firstNameOf(name, entry.anchor.name) || firstNameOf(entry.anchor.name, name),
      ),
    );
    return at < entries.length ? at : -1;
  });
  return targets;
}

/** Bind a late sheet to chat ids even on branches without the matching snapshot. */
export function bindSheetIds(
  items: CastSheetEntry[],
  known: readonly CastEntry[],
): CastSheetEntry[] {
  const targets = sheetTargets(items, known);
  return items.map((item, i) => {
    const match = known[targets[i] ?? -1];
    return match === undefined ? item : { ...item, id: match.id };
  });
}

/**
 * The sheet laid over a register (the web's overlay): for every sheet entry,
 * the register entry with its id, else the one a sheet name resolves to as
 * a keeper's name would (exact, then a single first-name match; one that
 * more than one sheet entry would take by first name, or an exact match
 * took, is no one's), takes every anchor field the sheet has set and the
 * sheet's gender where the card said which (the sheet is read from the
 * card; `other` is also what a card that did not say reads as, so it never
 * takes back a gender the chat knows); its name stays the chat's. What the
 * player knows of them comes along, and someone the card has the player know
 * already (`met`) is introduced from the start. With `fillOnly` (the memory
 * notebook) only what is empty is filled and no one is introduced: a
 * remembered person waits for the story to name them, and where the card
 * settles a field it alone says what the player knows of it at the start,
 * while what they learned in earlier chats (`recalled`) stands beside it. A sheet entry with no
 * match is added away at the end, in sheet order, while the register has
 * room. Pure and idempotent.
 */
export function withSheet(
  sheet: { entries: readonly CastSeedEntry[] },
  register: CastRegister,
  options: { player?: string | null; fillOnly?: boolean } = {},
): CastRegister {
  if (options.player != null) {
    sheet = {
      entries: sheet.entries.filter((item) => !isPlayer(item.anchor.name, options.player ?? null)),
    };
  }
  const entries = [...register.entries];
  const targets = sheetTargets(sheet.entries, entries);
  for (const [index, item] of sheet.entries.entries()) {
    const at = targets[index] ?? -1;
    const entry = entries[at];
    const introduced = item.met === true && !options.fillOnly ? { introduced: true } : {};
    if (entry === undefined) {
      if (hasRoom(entries)) entries.push({ ...item, ...introduced, state: emptyCastState(false) });
      continue;
    }
    const { known: _known, met: _met, ...rest } = entry;
    entries[at] = {
      // The sheet alone says what the player knew, so one read again takes back what it withdraws.
      ...(options.fillOnly
        ? { ...entry, ...(item.recalled === undefined ? {} : { recalled: item.recalled }) }
        : {
            ...rest,
            ...introduced,
            ...(item.known === undefined ? {} : { known: item.known }),
            ...(item.met === true ? { met: true } : {}),
          }),
      anchor: {
        ...entry.anchor,
        ...setAnchorFields(
          options.fillOnly
            ? Object.fromEntries(
                Object.entries(item.anchor).filter(
                  ([field]) => entry.anchor[field as keyof typeof entry.anchor] === "",
                ),
              )
            : item.anchor,
        ),
        gender:
          item.anchor.gender === "other" || (options.fillOnly && entry.anchor.gender !== "other")
            ? entry.anchor.gender
            : item.anchor.gender,
      },
    };
  }
  return { entries };
}
