import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { isNotFound } from "../../api.ts";
import { queryClient } from "../../app/query.ts";
import { characterQuery, refreshCharacters, saveCharacter } from "../../characters/queries.ts";
import { setCreatorWriting } from "../../creator/writing.ts";
import { SAVE_TIMEOUT_MS } from "../../sheet/saving.ts";
import { signIn } from "../../signin/signin.ts";
import { streamRework } from "../stream.ts";
import { type CollectionState, createCollectionStore, followSignIn } from "./store.ts";

/** The tab's one collection rework; the screen clears it on leaving. */
export const collectionStore = createCollectionStore({
  // Fresh whatever the cache holds: the revision the saves go against is the one read here.
  // A read past the save deadline is cancelled and fails, so a stalled card cannot hold the run.
  fetchCard: async (id, signal) => {
    const options = characterQuery(id);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
    const cancel = () =>
      void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
    bounded.addEventListener("abort", cancel, { once: true });
    try {
      const stored = await queryClient.fetchQuery({ ...options, staleTime: 0 });
      // A cancelled query may answer with what the cache held, which is not a fresh read.
      bounded.throwIfAborted();
      return stored;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    } finally {
      bounded.removeEventListener("abort", cancel);
    }
  },
  streamRework,
  saveCharacter,
  refresh: (id) => void refreshCharacters(queryClient, id),
  signedIn: signIn.signedIn,
  // The navigation lamp reads the creator's in-flight flag; a rework is model writing too.
  writing: setCreatorWriting,
});

export function useCollection<T>(selector: (state: CollectionState) => T): T {
  return useStore(collectionStore, selector);
}

followSignIn(collectionStore, signIn);

// `pagehide` empties the collection synchronously, DOM included, so the back/forward cache
// cannot restore a request, an answer, a change or an Undo snapshot.
window.addEventListener("pagehide", () => {
  flushSync(() => collectionStore.getState().clear());
});
