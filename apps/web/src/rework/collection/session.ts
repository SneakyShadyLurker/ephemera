import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { isNotFound } from "../../api.ts";
import { queryClient } from "../../app/query.ts";
import { characterQuery, refreshCharacters, saveCharacter } from "../../characters/queries.ts";
import { setCreatorWriting } from "../../creator/writing.ts";
import { signIn } from "../../signin/signin.ts";
import { streamRework } from "../stream.ts";
import { type CollectionState, createCollectionStore } from "./store.ts";

/** The tab's one collection rework; the screen clears it on leaving. */
export const collectionStore = createCollectionStore({
  // Fresh whatever the cache holds: the revision the saves go against is the one read here.
  fetchCard: async (id, signal) => {
    const options = characterQuery(id);
    const cancel = () =>
      void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await queryClient.fetchQuery({ ...options, staleTime: 0 });
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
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

// Signed in again: the cards the sign-in held are read once more, after the saves.
signIn.onRenewed(() => collectionStore.getState().resume(), "resume");

// `pagehide` empties the collection synchronously, DOM included, so the back/forward cache
// cannot restore a request, an answer, a change or an Undo snapshot.
window.addEventListener("pagehide", () => {
  flushSync(() => collectionStore.getState().clear());
});
