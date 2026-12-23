import { z } from "zod";
import { COMMON_REFUSALS, chatTurnSchema, modelIdSchema, refusalBodySchema } from "../chat.ts";
import { reasoningEffortSchema } from "../preset/reasoning.ts";
import { callAccountingSchema, callUsageSchema } from "../usage.ts";

export { type CallUsage, callUsageSchema } from "../usage.ts";

import { CARD_LIMITS } from "../card/limits.ts";
import { CAST_LIMITS as L } from "./limits.ts";
import {
  CAST_ANCHOR_FIELDS,
  castChangesSchema,
  castRegisterSchema,
  castSheetEntrySchema,
} from "./register.ts";

/*
 * The keeper's and the cast sheet's request and response bodies. The keeper
 * request and response are chat content: request memory only. The sheet is
 * character data derived from the card alone.
 */

const reasoning = reasoningEffortSchema.exactOptional();
/** sha256 hex of `castFingerprintInput(card)`. */
const fingerprint = z.string().length(64);

/** One keeper call: the register the browser holds and the turns it has not yet read. */
export const castUpdateRequestSchema = z.strictObject({
  /** The canon source; absent in a chat without a card. */
  characterId: z.uuid().exactOptional(),
  personaId: z.uuid().exactOptional(),
  model: modelIdSchema,
  reasoning,
  /** Seeding reads the opening alone; an update reads the turns since the last good snapshot. */
  mode: z.enum(["seed", "update"]),
  /**
   * Seeding on a card's greeting: its place in `[firstMessage,
   * ...alternateGreetings]` and the revision of the sheet the chat holds.
   * While the turn shows that greeting as the card writes it and that sheet
   * is the stored and current one, the answer is the card's stored opening,
   * read once from the card alone (`opening.ts`). Absent when the owner
   * corrected the cast, which only a call of this chat's own reads.
   */
  greeting: z
    .strictObject({
      at: z.number().int().min(0).max(CARD_LIMITS.alternateGreetings),
      sheetRevision: z.number().int().min(0),
    })
    .exactOptional(),
  /** The fingerprint of the sheet this chat seeded from, null without one; decides canon. */
  sheetFingerprint: fingerprint.nullable(),
  register: castRegisterSchema,
  /**
   * The anchor fields the owner set to empty, by entry id. In `register` such
   * a field reads like one never filled, and an answer cannot fill a field
   * the owner corrected, so the keeper is not asked for it.
   */
  cleared: z
    .record(z.uuid(), z.array(z.enum(CAST_ANCHOR_FIELDS)).max(CAST_ANCHOR_FIELDS.length))
    .refine((cleared) => Object.keys(cleared).length <= L.entries)
    .exactOptional(),
  turns: z.array(chatTurnSchema).min(1).max(L.turns),
});
export type CastUpdateRequest = z.infer<typeof castUpdateRequestSchema>;

export const castUpdateResponseSchema = z.strictObject({
  changes: castChangesSchema,
  usage: callUsageSchema,
  accounting: callAccountingSchema.exactOptional(),
});
export type CastUpdateResponse = z.infer<typeof castUpdateResponseSchema>;

/** A character's cast sheet: its card's subjects, read from the card alone. */
export const castSheetSchema = z.strictObject({
  characterId: z.uuid(),
  fingerprint,
  entries: z.array(castSheetEntrySchema).max(L.sheetEntries),
  revision: z.number().int(),
  updatedAt: z.number().int(),
});
export type CastSheet = z.infer<typeof castSheetSchema>;

/** The fields written when saving or replacing a character's cast sheet. */
export const castSheetWriteSchema = castSheetSchema.pick({ fingerprint: true, entries: true });
export type CastSheetWrite = z.infer<typeof castSheetWriteSchema>;

export const castSheetResponseSchema = z.strictObject({
  accounting: callAccountingSchema.exactOptional(),
  sheet: castSheetSchema.nullable(),
  /** Whether the sheet's fingerprint matches the card now. */
  current: z.boolean(),
});
export type CastSheetResponse = z.infer<typeof castSheetResponseSchema>;

export const castSheetRequestSchema = z.strictObject({
  model: modelIdSchema,
  reasoning,
  /** Regenerate even when current (the sheet's button). */
  force: z.boolean().exactOptional(),
  /** Once the sheet is current, read the card's first greeting over it too, for the chats to come. */
  opening: z.boolean().exactOptional(),
});
export type CastSheetRequest = z.infer<typeof castSheetRequestSchema>;

/** Why the server answered a keeper or sheet call with no result, as its body names it. */
const CAST_REFUSALS = ["cast_failed", ...COMMON_REFUSALS, "aborted", "not_found"] as const;
export type CastRefusal = (typeof CAST_REFUSALS)[number];

/** A refusal's body: one of the reasons, or the request outliving its deadline. */
export const castRefusalSchema = refusalBodySchema(CAST_REFUSALS);
