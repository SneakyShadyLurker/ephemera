import {
  type Lorebook,
  type ReworkCard,
  reworkCardSchema,
  type SheetFields,
  type StoredCharacterCard,
} from "@ephemera/core";

/** What an AI Rework reads and changes of the sheet, as it stands; values pass through unchanged. */
export const reworkCardOf = (fields: SheetFields & { lorebook: Lorebook | null }): ReworkCard => ({
  name: fields.name,
  description: fields.description,
  firstMessage: fields.firstMessage,
  alternateGreetings: fields.alternateGreetings,
  creatorNotes: fields.creatorNotes,
  tags: fields.tags,
  characterNote: fields.characterNote ?? null,
  lorebook: fields.lorebook,
});

/**
 * What an AI Rework reads and changes of a stored card, the Character's Note
 * and the lorebook null when absent; null when the card is outside the rework
 * schema (legacy text past a write bound), which the model is then never sent.
 */
export function storedReworkCard(card: StoredCharacterCard): ReworkCard | null {
  const parsed = reworkCardSchema.safeParse({
    name: card.name,
    description: card.description,
    firstMessage: card.firstMessage,
    alternateGreetings: card.alternateGreetings,
    creatorNotes: card.creatorNotes,
    tags: card.tags,
    characterNote: card.characterNote ?? null,
    lorebook: card.lorebook ?? null,
  });
  return parsed.success ? parsed.data : null;
}
