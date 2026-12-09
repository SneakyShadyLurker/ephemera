import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export type InFlightSource = "creator" | "sheet-art" | "rework" | "collection";

/**
 * Presentation-only in-flight registry for non-chat background work (creator,
 * sheet-art, single-card rework, collection rework). Keyed per source so two
 * overlapping streams cannot clobber each other, and kept in `app/` so the
 * shell does not depend on feature chunks.
 */
const inFlightStore = createStore<{ active: ReadonlySet<InFlightSource> }>()(() => ({
  active: new Set<InFlightSource>(),
}));

export function setInFlight(source: InFlightSource, active: boolean): void {
  inFlightStore.setState((state) => {
    if (state.active.has(source) === active) return state;
    const next = new Set(state.active);
    if (active) next.add(source);
    else next.delete(source);
    return { active: next };
  });
}

export function useBackgroundInFlight(): boolean {
  return useStore(inFlightStore, (state) => state.active.size > 0);
}
