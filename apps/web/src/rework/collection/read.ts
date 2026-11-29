import type { StoredCharacter } from "@ephemera/core";
import type { QueryClient } from "@tanstack/react-query";
import { entityRetry, isNotFound } from "../../api.ts";
import { characterQuery, fetchCharacter } from "../../characters/queries.ts";
import { SAVE_TIMEOUT_MS } from "../../sheet/saving.ts";

/*
 * The collection rework's read of one stored character: fresh, since the
 * revision its save goes against is the one read here; null for a character
 * that is gone. It runs under a key of the run's own beside the character's,
 * so Stop and its deadline (a stalled card must not hold the run) cancel no
 * other reader of that character, while the character query's retry rule
 * still rides out a brief outage. Nothing of it stays in the cache.
 */
export function createCardRead(queryClient: QueryClient, fetch = fetchCharacter) {
  return async (id: string, signal: AbortSignal): Promise<StoredCharacter | null> => {
    const queryKey = [...characterQuery(id).queryKey, "collection-rework"];
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
    const cancel = () => void queryClient.cancelQueries({ queryKey, exact: true });
    bounded.addEventListener("abort", cancel, { once: true });
    try {
      const stored = await queryClient.fetchQuery({
        queryKey,
        queryFn: ({ signal: own }) => fetch(id, own),
        retry: entityRetry,
        staleTime: 0,
        gcTime: 0,
      });
      // A cancelled query may answer with what it held, which is not a fresh read.
      bounded.throwIfAborted();
      return stored;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    } finally {
      bounded.removeEventListener("abort", cancel);
    }
  };
}
