import type { CharacterCard } from "../card/schema.ts";
import type { ChatTurn } from "../chat.ts";
import { lorebookSources } from "../lorebook/combine.ts";
import { canonLore, fillNames } from "../memory/canon.ts";
import { fillUserPlaceholder } from "../memory/placeholder.ts";
import { MacroLimitError } from "../prompt/macros.ts";
import { keeperInstructions } from "./prompt.ts";
import { type CastChanges, castChangesSchema, clampCastChanges } from "./register.ts";

/*
 * How a card's greeting opens the story: the keeper's reading of one greeting
 * over the card's sheet. It is read from the card alone, with `{{user}}` left
 * as written, so it is character data like the sheet, stored with it and the
 * same for every chat that opens on that greeting. A greeting whose shown text
 * is not the card's own (a macro beyond the two names, an edit, the memory's
 * opening) belongs to its chat and is read there.
 */

/** The player's name in text that serves every persona. */
export const ANY_PLAYER = "{{user}}";

type OpeningCard = Pick<CharacterCard, "name" | "firstMessage" | "alternateGreetings" | "lorebook">;

/** A macro other than the player's name, which every chat fills for itself. */
const OTHER_MACRO = /\{\{(?!user\}\})/;

/**
 * The card's greeting at its place in `[firstMessage, ...alternateGreetings]`,
 * its name filled; null for a blank or missing one, and for one whose other
 * macros give each chat a text of its own.
 */
export function cardGreeting(card: OpeningCard, index: number): string | null {
  const raw = [card.firstMessage, ...card.alternateGreetings][index] ?? "";
  if (raw.trim() === "") return null;
  try {
    const text = fillNames(raw, { char: card.name, user: ANY_PLAYER }).trim();
    return OTHER_MACRO.test(text) ? null : text;
  } catch (error) {
    if (error instanceof MacroLimitError) return null;
    throw error;
  }
}

/** Every greeting of the card that opens the same way in every chat. */
export const cardGreetings = (card: OpeningCard): string[] =>
  [card.firstMessage, ...card.alternateGreetings].flatMap((_, at) => cardGreeting(card, at) ?? []);

/** Whether `shown` is the greeting with the player's name filled and nothing else. */
export const showsGreeting = (greeting: string, shown: string, player: string): boolean =>
  fillUserPlaceholder(greeting, player) === shown.trim();

/** The turn a greeting is read as. */
export const greetingTurns = (greeting: string): Pick<ChatTurn, "role" | "content">[] => [
  { role: "assistant", content: greeting },
];

/** Far above any model's window: a key covers every entry the greeting could bring in. */
const WHOLE_WINDOW = 1_000_000_000;

/**
 * What an opening's key hashes (sha256 on the server): the greeting, the
 * lorebook entries it brings in and, with any, the books' token budgets, which
 * decide with the call's model how many of them go in, and the keeper's
 * instructions. The sheet it
 * was read over is not part of it: writing a sheet drops its openings.
 */
export function openingKeyInput(
  card: OpeningCard,
  greeting: string,
  linked: Parameters<typeof canonLore>[0]["linked"],
): string {
  let lore: string[];
  try {
    lore = canonLore({
      card,
      names: { char: card.name, user: ANY_PLAYER },
      linked,
      turns: greetingTurns(greeting),
      window: WHOLE_WINDOW,
      count: () => 0,
    });
  } catch (error) {
    // The keeper reads such a greeting without lore.
    if (!(error instanceof MacroLimitError)) throw error;
    lore = [];
  }
  const budgets =
    lore.length === 0
      ? []
      : lorebookSources(card.lorebook, linked).map(({ book }) => book.tokenBudget ?? null);
  return JSON.stringify([greeting, lore, budgets, keeperInstructions()]);
}

const filled = (value: unknown, player: string): unknown => {
  if (typeof value === "string") return fillUserPlaceholder(value, player);
  if (Array.isArray(value)) return value.map((item) => filled(item, player));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      fillUserPlaceholder(key, player),
      filled(item, player),
    ]),
  );
};

/** A stored opening for one persona: its name filled in, every text still within its bound. */
export const openingFor = (changes: CastChanges, player: string): CastChanges =>
  castChangesSchema.parse(clampCastChanges(filled(changes, player)));
