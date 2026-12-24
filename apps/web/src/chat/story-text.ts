import {
  addressUser,
  bookStory,
  type CharacterMemory,
  fillUserPlaceholder,
  formatLocationLine,
  type StoredEpisode,
} from "@ephemera/core";

/*
 * What a character's memory says to the player outside the prompt: the
 * persona's placeholder filled, the Location line read as a place. Memory
 * text is untrusted like every model answer; it is shown as plain text.
 */

/** Memory text for reading: the persona by name, "you" without one. */
export const toldTo = (text: string, persona: string | undefined): string =>
  persona === undefined ? addressUser(text) : fillUserPlaceholder(text, persona);

const LOCATION = "> Location: ";

/** Where the next chat opens, from its opening's Location line; "" without one. */
export function openingPlace(opening: string): string {
  const [first = ""] = formatLocationLine(opening).split("\n", 1);
  return first.startsWith(LOCATION) ? first.slice(LOCATION.length).trim() : "";
}

/** The latest episode of the story outside this chat, whose own episodes `own` names. */
export const latestEpisode = (
  memory: CharacterMemory | undefined,
  own: ReadonlySet<string> = new Set(),
): StoredEpisode | undefined =>
  memory === undefined ? undefined : bookStory(memory.episodes, own).at(-1);
