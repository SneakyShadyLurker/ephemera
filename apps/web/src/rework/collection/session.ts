import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { isNotFound } from "../../api.ts";
import { queryClient } from "../../app/query.ts";
import { fetchCharacter, refreshCharacters, saveCharacter } from "../../characters/queries.ts";
import { setCreatorWriting } from "../../creator/writing.ts";
import { SAVE_TIMEOUT_MS } from "../../sheet/saving.ts";
import { signIn } from "../../signin/signin.ts";
import { streamRework } from "../stream.ts";
import { type CollectionState, createCollectionStore, followSignIn, maySend } from "./store.ts";

/** The tab's one collection rework; the screen clears it on leaving. */
export const collectionStore = createCollectionStore({
  // A request of the run's own, apart from the query cache: the revision the saves go against
  // is the one read here, and its deadline (a stalled card must not hold the run) cancels no
  // other reader of that character.
  fetchCard: async (id, signal) => {
    try {
      return await fetchCharacter(
        id,
        AbortSignal.any([signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]),
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  },
  streamRework,
  saveCharacter,
  refresh: (id) => void refreshCharacters(queryClient, id),
  signedIn: maySend(signIn),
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
