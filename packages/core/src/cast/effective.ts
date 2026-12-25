import search from "approx-string-match";
import { z } from "zod";
import { withoutHighlights } from "../preset/highlight.ts";
import { givenName, WORD, wholeName } from "../prompt/names.ts";
import { castKey } from "./key.ts";
import { CAST_LIMITS } from "./limits.ts";
import {
  CAST_ANCHOR_FIELDS,
  type CastAnchor,
  type CastAnchorField,
  type CastChange,
  type CastChanges,
  type CastEntry,
  type CastKnown,
  type CastRegister,
  castContinuitySchema,
  castKnownSchema,
  rememberedCastAnchorSchema,
  setAnchorFields,
} from "./register.ts";

/** One precedence rule for every reader. Owner corrections may explicitly clear a field. */
export const effectiveCastAnchor = (
  entry: Pick<CastEntry, "anchor" | "developments">,
  correction: Partial<CastAnchor> = {},
): CastAnchor => {
  const anchor = { ...entry.anchor };
  for (const field of CAST_ANCHOR_FIELDS) {
    const value = entry.developments?.[field];
    if (value !== undefined) anchor[field] = value;
  }
  return { ...anchor, ...correction };
};

/**
 * The anchor as the player knows it, never a fallback to hidden canon: what
 * the chat discovered, else what earlier chats taught them (`recalled`),
 * else what the card has them know (`known`). The card's shows at once for
 * someone they have met, and for anyone else once a scene had them in it: a
 * stranger the story only speaks of has not been seen yet.
 */
export const discoveredCastAnchor = (
  entry: Pick<CastEntry, "anchor" | "discovered" | "recalled" | "known" | "met" | "seen">,
  correction: Partial<CastAnchor> = {},
): CastAnchor => {
  const known = entry.met === true || entry.seen !== undefined ? entry.known : undefined;
  const anchor = { ...entry.anchor };
  for (const field of CAST_ANCHOR_FIELDS)
    anchor[field] =
      entry.discovered?.[field]?.value ?? entry.recalled?.[field] ?? known?.[field] ?? "";
  return { ...anchor, ...correction };
};

/** A panel entry: public discoveries and corrections, with canonical overrides, cues and hidden state left out. */
export const discoveredCastEntry = (
  entry: CastEntry,
  correction: Partial<CastAnchor> = {},
): CastEntry => {
  const { developments: _developments, continuity: _continuity, hidden: _hidden, ...rest } = entry;
  return { ...rest, anchor: discoveredCastAnchor(entry, correction) };
};

/**
 * Identity recovery must never borrow knowledge, developments, hidden state
 * or recency from a future scene, nor what a notebook said of them then.
 */
export const castIdentity = ({
  developments: _developments,
  continuity: _continuity,
  introduced: _introduced,
  discovered: _discovered,
  recalled: _recalled,
  seen: _seen,
  hidden: _hidden,
  ...entry
}: CastEntry): CastEntry => entry;

/**
 * A text as a quote is compared: highlight markup and Markdown emphasis out,
 * quotation marks, dashes and ellipses in one spelling, spacing collapsed,
 * lower case. A model copies words, seldom their typography.
 */
const quoteKey = (text: string): string =>
  withoutHighlights(text)
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201A\u201B\u2032`]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** What a quote opens and closes with beyond its words: its own quotation marks, an elision, bracketed or not. */
const QUOTE_EDGE = /^[\s"'.,;:!?[\]-]+|[\s"'.,;:!?[\]-]+$/g;

/** An elision inside a quote, as `quoteKey` spells it: three dots or more, bracketed or not. */
const ELISION = /\s*\[?\.{3,}\]?\s*/;

/** A text's words, as a near-exact quote is compared: punctuation between them says nothing. */
const WORDS = new RegExp(`${WORD}+(?:'${WORD}+)*`, "gu");

/** The fewest words a quote has to be compared nearly: a shorter one stays exact. */
const NEAR_WORDS = 6;

/**
 * Whether the words `quote` are a run of the words `turn` with at most one
 * word in ten missing, added or different: one word for a quote of up to
 * nineteen, two from twenty. Each of the quote's distinct words is one
 * symbol and every other word of the turn another, so the approximate
 * search counts whole words, never letters.
 */
function nearlyQuoted(turn: readonly string[], quote: readonly string[]): boolean {
  const symbols = new Map<string, string>();
  for (const word of quote)
    if (!symbols.has(word)) symbols.set(word, String.fromCharCode(0x100 + symbols.size));
  const symbolsOf = (words: readonly string[]) =>
    words.map((word) => symbols.get(word) ?? "\u00ff").join("");
  const allowed = Math.max(1, Math.floor(quote.length / 10));
  return search(symbolsOf(turn), symbolsOf(quote), allowed).length > 0;
}

/**
 * Whether `evidence` quotes one of the shown turns, compared as `quoteKey`
 * reads both: its whole words in their order; or, around an elision, every
 * part so in that turn, in the quote's order; or, for a quote of at least
 * `NEAR_WORDS` words, nearly so (`nearlyQuoted`). Always within one turn:
 * words of two turns ground nothing. This is grounding, not semantic proof.
 */
const quotedIn = (keys: readonly string[], evidence: string): boolean => {
  const quote = quoteKey(evidence).replace(QUOTE_EDGE, "");
  if (quote === "") return false;
  const parts = quote
    .split(ELISION)
    .map((part) => part.replace(QUOTE_EDGE, ""))
    .filter((part) => part !== "");
  const words = quote.match(WORDS) ?? [];
  return keys.some((key) => {
    // Whole words at both ends: "red" is not quoted by "tired".
    if (wholeName(quote).test(key)) return true;
    if (parts.length > 1) {
      let from = 0;
      const inOrder = parts.every((part) => {
        const pattern = wholeName(part, "gu");
        pattern.lastIndex = from;
        const found = pattern.exec(key);
        if (found !== null) from = found.index + found[0].length;
        return found !== null;
      });
      if (inOrder) return true;
    }
    return words.length >= NEAR_WORDS && nearlyQuoted(key.match(WORDS) ?? [], words);
  });
};

/**
 * What a turn says before the text's words, which it has to have one after
 * the other, as a quote is compared; null when it does not have them.
 */
export const leadingTo = (turn: string, text: string): string | null => {
  const quote = quoteKey(text).replace(QUOTE_EDGE, "");
  const said = quoteKey(turn);
  const found = quote === "" ? null : wholeName(quote).exec(said);
  return found === null ? null : said.slice(0, found.index);
};

/**
 * The keeper's changes with every introduction and evidenced item a shown
 * turn does not quote left out: developments, continuity cues, knowledge
 * items, hidden fields and discoveries. A hidden field sent as "" ends one
 * and needs no quote.
 */
export function groundedCastChanges(changes: CastChanges, shown: readonly string[]): CastChanges {
  const keys = shown.map(quoteKey);
  const quoted = (item: { value: string; evidence: string }): boolean =>
    item.value.trim() !== "" && quotedIn(keys, item.evidence);
  const grounded = <T extends Record<string, { value: string; evidence: string } | "" | undefined>>(
    fields: T,
  ): T =>
    Object.fromEntries(
      Object.entries(fields).filter(
        ([, item]) => item !== undefined && (item === "" || quoted(item)),
      ),
    ) as T;
  const groundedContinuity = ({
    knowledge,
    ...cues
  }: NonNullable<CastChange["continuity"]>): NonNullable<CastChange["continuity"]> => ({
    ...grounded(cues),
    ...(knowledge === undefined ? {} : { knowledge: knowledge.filter(quoted) }),
  });
  return {
    ...changes,
    cast: Object.fromEntries(
      Object.entries(changes.cast).map(([name, change]) => {
        const { introduce: candidate, ...rest } = change;
        const introduce =
          candidate !== undefined && quotedIn(keys, candidate.evidence)
            ? { introduce: candidate }
            : {};
        return [
          name,
          {
            ...rest,
            ...introduce,
            ...(change.developments === undefined
              ? {}
              : { developments: grounded(change.developments) }),
            ...(change.continuity === undefined
              ? {}
              : { continuity: groundedContinuity(change.continuity) }),
            ...(change.hidden === undefined ? {} : { hidden: grounded(change.hidden) }),
            ...(change.discovered === undefined ? {} : { discovered: grounded(change.discovered) }),
          },
        ];
      }),
    ),
  };
}

/** A hyphen that joins a compound name, as models write it: "Ann-Marie" does not name Ann. */
const JOINER = "[-\\u2010\\u2011]";

/**
 * The entries a shown turn names, by index: by the whole name, an earlier
 * name, or the given name when no other entry's name and not the player's
 * holds that word. Names are read as written and as whole words, in the
 * text without its highlight markup. A story that writes someone's name has
 * told the player of them, whatever the keeper answered. A capitalised
 * everyday word that is someone's name too ("May I come in?" with a May in
 * the cast) counts as well: telling the two apart would cost the plain
 * mentions ("Rose smiles.") this rule exists for, and what it shows early
 * is a name, never a detail.
 */
export function namedInTurns(
  entries: readonly { anchor: Pick<CastAnchor, "name">; aka?: readonly string[] }[],
  shown: readonly string[],
  player: string | null,
): Set<number> {
  const named = new Set<number>();
  if (shown.length === 0) return named;
  const texts = shown.map((text) => withoutHighlights(text).normalize("NFC"));
  const written = (name: string): boolean => {
    const form = name.normalize("NFC").trim();
    if (form === "") return false;
    const pattern = new RegExp(
      `(?<!\\p{L}${JOINER})${wholeName(form).source}(?!${JOINER}\\p{L})`,
      "u",
    );
    return texts.some((text) => pattern.test(text));
  };
  // A full alias or name part is usable only for its sole owner. The
  // player and ambiguous forms share a sentinel that matches no entry.
  const owners = new Map<string, number>();
  const claim = (name: string, at: number) => {
    const form = castKey(name);
    for (const key of [form, ...form.split(" ")]) {
      owners.set(key, (owners.get(key) ?? at) === at ? at : -1);
    }
  };
  if (player !== null) claim(player, -1);
  for (const [at, entry] of entries.entries()) {
    claim(entry.anchor.name, at);
    for (const alias of entry.aka ?? []) claim(alias, at);
  }
  for (const [at, entry] of entries.entries()) {
    const first = givenName(entry.anchor.name);
    if (
      written(entry.anchor.name) ||
      entry.aka?.some((alias) => owners.get(castKey(alias)) === at && written(alias)) ||
      (first !== null && owners.get(castKey(first)) === at && written(first))
    )
      named.add(at);
  }
  return named;
}

/**
 * Request-only archivist context: no ids, aliases, role or volatile scene
 * state. `known` is what the player learned of them in this chat and the ones
 * before, beyond what the card already says they know; `card` marks a person
 * the card describes, of whom nothing else is remembered.
 */
export const memoryCastContextSchema = z
  .array(
    z.strictObject({
      anchor: rememberedCastAnchorSchema,
      continuity: castContinuitySchema.exactOptional(),
      known: castKnownSchema.exactOptional(),
      card: z.literal(true).exactOptional(),
    }),
  )
  .max(CAST_LIMITS.entries);
export type MemoryCastContext = z.infer<typeof memoryCastContextSchema>;

/**
 * What the player learned of an entry in this chat beyond the card's word:
 * discoveries and the owner's corrections, which they wrote themselves. What
 * earlier chats taught them the notebook holds already, and only as it is
 * now: `recalled`, by field, matters where this chat found the card right
 * again and the notebook still says otherwise. `true` is the anchor's own value, and only for someone
 * the notebook holds the anchor of: a card's person has theirs in the card.
 */
function learnedOf(
  entry: CastEntry,
  correction: Partial<CastAnchor>,
  ofCard: boolean,
  recalled: CastEntry["recalled"] = {},
  forgotten: (field: CastAnchorField, item: unknown) => boolean = () => false,
): CastKnown {
  const truth = effectiveCastAnchor(entry);
  const { known: _known, recalled: _recalled, ...learned } = entry;
  const player = discoveredCastAnchor(learned, correction);
  return Object.fromEntries(
    CAST_ANCHOR_FIELDS.flatMap((field) => {
      const text = player[field];
      if (text === "") return [];
      if (correction[field] === undefined && forgotten(field, entry.discovered?.[field])) return [];
      // The card tells the next chat this much by itself, unless the notebook would speak over it.
      const byCard = ofCard && castKey(text) === castKey(entry.known?.[field] ?? "");
      if (byCard && castKey(recalled[field] ?? text) === castKey(text)) return [];
      return [[field, !ofCard && castKey(text) === castKey(truth[field]) ? true : text]];
    }),
  );
}

/**
 * The register as the archivist reads it, corrections included in its
 * anchors already. `ofCard` holds the ids of the card's people, `correction`
 * gives the owner's words on an entry, `recalled` what the notebook has the
 * player know of it today, and `forgotten` whether the owner has had the
 * notebook forget a discovery this chat made.
 */
export const memoryCastContext = (
  register: CastRegister,
  {
    ofCard = new Set(),
    correction = () => ({}),
    recalled = () => undefined,
    forgotten = () => false,
  }: {
    ofCard?: ReadonlySet<string>;
    correction?: (entryId: string) => Partial<CastAnchor>;
    recalled?: (entryId: string) => CastEntry["recalled"];
    forgotten?: (entryId: string, field: CastAnchorField, item: unknown) => boolean;
  } = {},
): MemoryCastContext =>
  register.entries.map((entry) => {
    const anchor = effectiveCastAnchor(entry);
    const card = ofCard.has(entry.id);
    // Someone the story has not brought before the player has taught them nothing.
    const known =
      entry.introduced === true
        ? learnedOf(entry, correction(entry.id), card, recalled(entry.id), (field, item) =>
            forgotten(entry.id, field, item),
          )
        : {};
    return {
      anchor: { name: anchor.name, gender: anchor.gender, ...setAnchorFields(anchor) },
      ...(entry.continuity === undefined ? {} : { continuity: entry.continuity }),
      ...(Object.keys(known).length === 0 ? {} : { known }),
      ...(card ? { card: true as const } : {}),
    };
  });
