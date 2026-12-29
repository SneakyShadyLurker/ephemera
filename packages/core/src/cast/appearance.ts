import { figureCardAppearance } from "../figure/appearance.ts";
import { readAppearance } from "../figure/read.ts";
import type { CastSheetEntry } from "./register.ts";

/**
 * Repair omissions after the model's known fields have been expanded. A
 * single subject's card may supply measurements and regional details that
 * the short sheet summary lost. These enrich canon only, never what a player
 * already knows, the cast's ages, or any opening or conversation.
 */
export function withCardMeasurements(
  card: { tags: readonly string[]; description: string },
  entries: CastSheetEntry[],
): CastSheetEntry[] {
  const appearance = figureCardAppearance(card, entries);
  const entry = entries[0];
  if (!entry || !appearance) return entries;
  const { anchor } = readAppearance(entry.anchor, appearance);
  return [{ ...entry, anchor }];
}
