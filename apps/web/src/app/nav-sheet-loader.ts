import type { ComponentType } from "react";

let loaded: ComponentType | null = null;
let inflight: Promise<ComponentType> | null = null;

/** Returns the already-loaded `NavSheet` component synchronously if preloaded. */
export const getLoadedNavSheet = (): ComponentType | null => loaded;

/**
 * Loads the phone navigation drawer on demand, caching only fulfilled loads so
 * transient network failures can retry instead of stranding the phone shell.
 */
export function loadNavSheet(): Promise<ComponentType> {
  if (loaded !== null) return Promise.resolve(loaded);
  if (inflight !== null) return inflight;
  inflight = import("./NavSheet.tsx").then(
    (module) => {
      loaded = module.NavSheet;
      inflight = null;
      return loaded;
    },
    (error) => {
      inflight = null;
      throw error;
    },
  );
  return inflight;
}
