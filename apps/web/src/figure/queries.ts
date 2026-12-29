import {
  type CallAccounting,
  type FigureAnalyzeRequest,
  type FigureProfileResponse,
  type FigureRefusal,
  type FigureSubjectPatchRequest,
  figureProfileResponseSchema,
  figureRefusalSchema,
} from "@ephemera/core";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, entityError, entityRetry } from "../api.ts";
import { type CallFailure, settled } from "../model-call.ts";

/*
 * Persisted per-character 3D anatomical profiles (card-derived character data
 * only, never chat content). Read once on screen open; analyzed lazily on
 * demand and edited with optimistic concurrency.
 */

export const FIGURE_PROFILE_KEY = (characterId: string) => ["figure-profile", characterId] as const;

/**
 * Revision-aware cache merge for figure profile responses:
 * - Ignores mutation/analysis responses whose `expectedAppearanceHash` was superseded by a newer sheet.
 * - Rejects stale `null` GET responses once a profile row exists for this character.
 * - Rejects lower revisions across appearance changes (revisions increase monotonically per character).
 */
export function mergeFigureProfileResponse(
  prev: FigureProfileResponse | undefined,
  next: FigureProfileResponse,
  expectedAppearanceHash?: string | null,
): FigureProfileResponse {
  if (prev === undefined) return next;
  // A conflict deliberately withholds an existing row. A late mutation
  // cannot restore it. A fresh GET can clear it after another cast reading.
  if (next.ageConflictRevision !== undefined) return next;
  if (prev.ageConflictRevision !== undefined && expectedAppearanceHash != null) return prev;
  if (
    expectedAppearanceHash !== undefined &&
    expectedAppearanceHash !== null &&
    prev.appearanceHash !== null &&
    prev.appearanceHash !== expectedAppearanceHash
  ) {
    return prev;
  }
  const olderProfile =
    prev.profile !== null &&
    (next.profile === null ||
      (prev.profile.characterId === next.profile.characterId &&
        prev.profile.revision > next.profile.revision));
  const result = olderProfile ? prev : next;
  const other = olderProfile ? next : prev;
  // The notebook advances independently of an editor save. A late save
  // must not bring back a condition the owner has just ended or forgotten.
  if (
    other.memory &&
    result.appearanceHash === other.appearanceHash &&
    (!result.memory ||
      (result.memory.sheetRevision === other.memory.sheetRevision &&
        result.memory.revision < other.memory.revision))
  ) {
    return { ...result, memory: other.memory };
  }
  return result;
}

/** Merges a mutation/analysis response into cache safely without cancelling in-flight refetches for newer casts, returning the accepted cached response. */
export function commitFigureProfile(
  queryClient: QueryClient,
  characterId: string,
  next: FigureProfileResponse,
  expectedAppearanceHash?: string | null,
): FigureProfileResponse {
  const queryKey = FIGURE_PROFILE_KEY(characterId);
  let accepted: FigureProfileResponse = next;
  queryClient.setQueryData<FigureProfileResponse>(queryKey, (prev) => {
    accepted = mergeFigureProfileResponse(prev, next, expectedAppearanceHash);
    return accepted;
  });
  return accepted;
}

export type FigureFailure = CallFailure<FigureRefusal>;

export type FigureAnalyzeOutcome =
  { ok: true; response: FigureProfileResponse } | { ok: false; reason: FigureFailure };

export type FigurePatchOutcome =
  | { ok: true; response: FigureProfileResponse }
  | { ok: false; conflict: number }
  | { ok: false; error: "not_found" | "cast_missing" | "failed" };

/** A character's stored figure profile and whether it matches the current cast appearance; never analyzes. */
export const figureProfileQuery = (characterId: string) =>
  queryOptions({
    queryKey: FIGURE_PROFILE_KEY(characterId),
    retry: entityRetry,
    queryFn: async ({ signal, client }): Promise<FigureProfileResponse> => {
      const key = FIGURE_PROFILE_KEY(characterId);
      const before = client.getQueryData<FigureProfileResponse>(key)?.ageConflictRevision;
      const response = await api.figure[":characterId"].$get(
        { param: { characterId } },
        { init: { signal } },
      );
      if (!response.ok) throw entityError(response.status);
      const fetched = figureProfileResponseSchema.parse(await response.json());
      const current = client.getQueryData<FigureProfileResponse>(key);
      // This GET may have started before analysis refused the same reading.
      if (current?.ageConflictRevision !== undefined && current.ageConflictRevision !== before)
        return current;
      return mergeFigureProfileResponse(current, fetched);
    },
  });

/** Ensures or refreshes the character's persisted anatomical profile via LLM extraction or deterministic local read. */
export async function analyzeFigureProfile(
  characterId: string,
  request: FigureAnalyzeRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
): Promise<FigureAnalyzeOutcome> {
  const outcome = await settled(
    () =>
      api.figure[":characterId"].analyze.$post(
        { param: { characterId }, json: request },
        { init: { signal } },
      ),
    figureRefusalSchema,
    (body) => figureProfileResponseSchema.safeParse(body).data,
    onAccounting,
  );
  return outcome.ok ? { ok: true, response: outcome.value } : outcome;
}

/** Saves or resets user-locked anatomy overrides for one subject under optimistic concurrency. */
export async function patchFigureSubject(
  characterId: string,
  subjectId: string,
  request: FigureSubjectPatchRequest,
): Promise<FigurePatchOutcome> {
  try {
    const response = await api.figure[":characterId"].subjects[":subjectId"].$patch({
      param: { characterId, subjectId },
      json: request,
    });
    if (response.status === 404) return { ok: false, error: "not_found" };
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        revision?: number;
      } | null;
      if (body?.error === "conflict" && typeof body.revision === "number") {
        return { ok: false, conflict: body.revision };
      }
      if (body?.error === "cast_missing") return { ok: false, error: "cast_missing" };
      return { ok: false, error: "failed" };
    }
    if (!response.ok) return { ok: false, error: "failed" };
    const parsed = figureProfileResponseSchema.safeParse(await response.json());
    return parsed.success ? { ok: true, response: parsed.data } : { ok: false, error: "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}
