/*
 * Bounds of the cast register: what a register, an entry and its fields
 * hold, what a cast sheet holds, and what one keeper call may carry.
 */

export const CAST_LIMITS = {
  /** Entries a register holds; new ones past it are refused. */
  entries: 40,
  /** Characters of a name. */
  name: 80,
  /** Characters of one field. */
  field: 240,
  /** Characters of the densest fields (`LONG_FIELDS`). */
  longField: 480,
  /** Characters of one knowledge item. */
  knowledge: 160,
  /** Knowledge items an entry keeps; the oldest goes past it. */
  knowledgeItems: 8,
  /** Knowledge items one keeper change may add. */
  knowledgeAdded: 4,
  /** Earlier names an entry remembers (`aka`). */
  aka: 4,
  /** Entries a cast sheet holds (Scenario: up to five principals; room for Group cards). */
  sheetEntries: 8,
  /** Newest shown turns a keeper call may carry when catching up. */
  turns: 12,
} as const;

/** The anchor and state fields that describe the most: the body's parts and the clothes. */
const LONG_FIELDS: ReadonlySet<string> = new Set([
  "breasts",
  "genitals",
  "ass",
  "outfit",
  "disarray",
]);

/**
 * The characters a field's text holds, by its key: `longField` for the
 * densest anchor and state fields, `knowledge` for one knowledge item,
 * `field` for the rest.
 */
export const castFieldLimit = (key: string): number =>
  LONG_FIELDS.has(key)
    ? CAST_LIMITS.longField
    : key === "knowledge"
      ? CAST_LIMITS.knowledge
      : CAST_LIMITS.field;
