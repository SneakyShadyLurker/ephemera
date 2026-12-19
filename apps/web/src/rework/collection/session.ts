import { useStore } from "zustand";
import { setInFlight } from "@/app/in-flight.ts";
import { clearOnPageHide } from "@/lib/pagehide.ts";
import { trackedStream } from "@/tracked-stream";
import { queryClient } from "../../app/query.ts";
import { refreshCharacters, saveCharacter } from "../../characters/queries.ts";
import { signIn } from "../../signin/signin.ts";
import { streamRework } from "../stream.ts";
import { createCardRead } from "./read.ts";
import { type CollectionState, createCollectionStore, followSignIn, maySend } from "./store.ts";

/** The tab's one collection rework; the screen clears it on leaving. */
export const collectionStore = createCollectionStore({
  fetchCard: createCardRead(),
  streamRework: trackedStream("rework", streamRework),
  saveCharacter,
  refresh: (id) => void refreshCharacters(queryClient, id),
  signedIn: maySend(signIn),
  // The navigation lamp reads the app in-flight registry; a rework is model writing too.
  writing: (active) => setInFlight("collection", active),
});

export function useCollection<T>(selector: (state: CollectionState) => T): T {
  return useStore(collectionStore, selector);
}

followSignIn(collectionStore, signIn);

// `pagehide` empties the collection synchronously, DOM included, so the back/forward cache
// cannot restore a request, an answer, a change or an Undo snapshot.
clearOnPageHide(() => collectionStore.getState().clear());
