import { z } from "zod";
import { COMMON_REFUSALS, modelIdSchema, refusalBodySchema } from "../chat.ts";
import { reasoningEffortSchema } from "../preset/reasoning.ts";
import { callAccountingSchema } from "../usage.ts";
import {
  figurePortraitFaceSchema,
  figureProfileSchema,
  figureUserOverridesSchema,
} from "./profile.ts";

/*
 * HTTP request and response schemas for persisted per-character figure
 * anatomical profiles (/api/figure/:characterId). Character data only;
 * never carries chat state.
 */

export const figureProfileResponseSchema = z.strictObject({
  profile: figureProfileSchema.nullable(),
  /** True when `profile` exists and its appearanceHash matches the card's current cast sheet. */
  current: z.boolean(),
  /** Expected appearance hash, or null without a current cast eligible for a full profile. */
  appearanceHash: z.string().length(64).nullable(),
  /** A model-reported age conflict applies only to the reading that produced it. */
  ageConflictRevision: z.number().int().nonnegative().exactOptional(),
  /** People waiting for a direct apparent age on this reading. Their old fits stay private. */
  pendingAgeIds: z.array(z.uuid()).exactOptional(),
  accounting: callAccountingSchema.exactOptional(),
});
export type FigureProfileResponse = z.infer<typeof figureProfileResponseSchema>;

export const figureAnalyzeRequestSchema = z.strictObject({
  /** Optional model id; when omitted, builds and persists a local deterministic profile at 0 tokens. */
  model: modelIdSchema.exactOptional(),
  reasoning: reasoningEffortSchema.exactOptional(),
  /** Re-run extraction even when `current` is already true (preserves seeds and user overrides). */
  force: z.boolean().exactOptional(),
});
export type FigureAnalyzeRequest = z.infer<typeof figureAnalyzeRequestSchema>;

export const figureSubjectPatchRequestSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  /** User anatomical adjustments to apply and lock, or `{}` when `reset` is true. */
  patch: figureUserOverridesSchema,
  /** Clear all user-locked overrides on this subject and revert to card/extracted values. */
  reset: z.boolean().exactOptional(),
  /**
   * Persist or clear a locally reconstructed 3D portrait face on this subject.
   * Omitted keeps any saved face unchanged; `null` removes it.
   */
  portraitFace: figurePortraitFaceSchema.nullable().exactOptional(),
});
export type FigureSubjectPatchRequest = z.infer<typeof figureSubjectPatchRequestSchema>;

const FIGURE_REFUSALS = [
  "figure_failed",
  "figure_age_conflict",
  "cast_missing",
  ...COMMON_REFUSALS,
  "aborted",
  "not_found",
] as const;
export type FigureRefusal = (typeof FIGURE_REFUSALS)[number];
export const figureRefusalSchema = refusalBodySchema(FIGURE_REFUSALS);
