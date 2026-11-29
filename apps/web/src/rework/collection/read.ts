import type { StoredCharacter } from "@ephemera/core";
import { isNotFound } from "../../api.ts";
import { fetchCharacter } from "../../characters/queries.ts";
import { SAVE_TIMEOUT_MS } from "../../sheet/saving.ts";

/*
 * The collection rework's read of one stored character: one request of the
 * run's own, outside the query cache, since the revision its save goes
 * against is the one read here; null for a character that is gone. Stop and
 * its deadline (a stalled card must not hold the run) end only this request.
 * It is tried once: a refusal by the sign-in reaches the run as it is, which
 * holds the card, and any other failure ends the card as one Rework
 * remaining reads again.
 */
export function createCardRead(
  request: typeof fetchCharacter = fetchCharacter,
  deadline: () => AbortSignal = () => AbortSignal.timeout(SAVE_TIMEOUT_MS),
) {
  return async (id: string, signal: AbortSignal): Promise<StoredCharacter | null> => {
    try {
      return await request(id, AbortSignal.any([signal, deadline()]));
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  };
}
