import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { setInFlight } from "@/app/in-flight.ts";
import { clearOnPageHide } from "@/lib/pagehide.ts";
import { trackedStream } from "@/tracked-stream";
import { signIn } from "../signin/signin.ts";
import { createReworkStore, isLocked, type ReworkState, type ReworkStore } from "./store.ts";
import { streamRework } from "./stream.ts";

/** The tab's one rework session; the sheet binds it to its character and clears it on leaving. */
export const reworkStore = createReworkStore({
  streamRework: trackedStream("rework", streamRework),
  signedIn: signIn.signedIn,
  // The navigation lamp reads the app in-flight registry; a rework is model writing too.
  writing: (active) => setInFlight("rework", active),
});

/**
 * The rework store the review components under it read and decide through:
 * the tab's session by default (the sheet), one card's store under a
 * provider (the collection's review: `<ReworkStoreContext value={store}>`).
 */
export const ReworkStoreContext = createContext<ReworkStore>(reworkStore);

/** The rework store in context. */
export const useReworkStore = (): ReworkStore => useContext(ReworkStoreContext);

export function useRework<T>(selector: (state: ReworkState) => T): T {
  return useStore(useReworkStore(), selector);
}

/** While the model works or its changes are under review, the sheet's fields are read-only. */
export const useReworkLocked = (): boolean => useRework(isLocked);

// Signed in again: a run the sign-in interrupted is sent once more, after the saves.
signIn.onRenewed(() => reworkStore.getState().resume(), "resume");

// `pagehide` empties the session synchronously, DOM included, so the back/forward cache cannot
// restore a request, an answer, a change or an Undo snapshot. A reload loses the memory anyway.
clearOnPageHide(() => reworkStore.getState().clear());
