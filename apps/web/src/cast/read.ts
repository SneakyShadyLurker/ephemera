import {
  type CastSheetResponse,
  castModelOf,
  castReasoningOf,
  effectiveWindow,
  type Settings,
} from "@ephemera/core";
import type { QueryClient } from "@tanstack/react-query";
import { queryClient as appQueryClient } from "@/app/query.ts";
import { modelsQuery } from "../api.ts";
import { FIGURE_PROFILE_KEY } from "../figure/queries.ts";
import { currentSettings } from "../settings/settings.ts";
import { CAST_SHEET_KEY, type CastFailure, ensureCastSheet } from "./queries.ts";

/** Why reading a card's cast gave no sheet: the call's failure, or no model to ask. */
export type CastReadFailure = CastFailure | "no_model";

/**
 * Reads the character's cast sheet from the card now (`force`: even when the
 * stored one is current) and puts it in the sheet's query; the failure when
 * there is none. The server reads how the card's first greeting opens after
 * it. Its jobs outlive a caller that stops waiting, so leaving the sheet does
 * not stop them, and the answer still fills the cache.
 */
export async function readCastSheet(
  queryClient: QueryClient,
  characterId: string,
  settings: Settings,
  force: boolean,
): Promise<CastReadFailure | null> {
  const model = castModelOf(settings);
  if (model === null) return "no_model";
  const reasoning = castReasoningOf(settings);
  const outcome = await ensureCastSheet(
    characterId,
    {
      model,
      ...(reasoning === null ? {} : { reasoning }),
      ...(force ? { force } : {}),
      opening: true,
    },
    new AbortController().signal,
  );
  if (!outcome.ok) return outcome.reason;
  const { sheet, current } = outcome;
  queryClient.setQueryData<CastSheetResponse>(CAST_SHEET_KEY(characterId), { sheet, current });
  await queryClient.invalidateQueries({ queryKey: FIGURE_PROFILE_KEY(characterId) });
  return null;
}

/**
 * Whether the model cast calls go to has a context window this tab knows,
 * which the server requires before it reads a card: false without a model,
 * a window, or the model list.
 */
export function castWindowKnown(settings: Settings): boolean {
  const model = castModelOf(settings);
  if (model === null) return false;
  const catalog = appQueryClient.getQueryData(modelsQuery.queryKey);
  return effectiveWindow(model, catalog, settings) !== null;
}

/** Whether the character's sheet, as last loaded, is missing or older than the card. */
export const castUnread = (characterId: string): boolean =>
  appQueryClient.getQueryData<CastSheetResponse>(CAST_SHEET_KEY(characterId))?.current === false;

/**
 * A character was saved for good (kept, imported, its sheet left): its cast
 * and how its first greeting opens are read now, so the first chat starts
 * with them. A card read already costs nothing. Quiet: with cast updates off
 * or no usable model nothing is asked, and whatever fails is asked again by
 * the first chat, which says so.
 */
export function readSavedCast(characterId: string): void {
  const settings = currentSettings();
  if (settings.castFrequency === "off" || !castWindowKnown(settings)) return;
  void readCastSheet(appQueryClient, characterId, settings, false);
}
