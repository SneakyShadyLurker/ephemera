/*
 * Chat bounds that modules below `chat.ts` also need (the lorebook's timed
 * state); a leaf, so they import no request schema.
 */

/** Upper bound on turns in one generation request; the budget trims what the window cannot hold. */
export const MAX_CHAT_TURNS = 10_000;

/**
 * Largest accepted generation or preview request body, in bytes. The server
 * refuses a larger one; the tab folds held memories to stay under it.
 */
export const MAX_CHAT_BODY_BYTES = 8 * 1024 * 1024;

/** Clamps a live turn index or history length to `[0, MAX_CHAT_TURNS]`. */
export const clampTurnIndex = (length: number): number =>
  Math.min(Math.max(0, Math.trunc(length)), MAX_CHAT_TURNS);

/** Shifts a turn index backward by `count` folded turns, bounded by `[-maxFolded, MAX_CHAT_TURNS]`. */
export const shiftTurnIndex = (start: number, count: number, maxFolded: number): number =>
  Math.min(Math.max(start - count, -maxFolded), MAX_CHAT_TURNS);
