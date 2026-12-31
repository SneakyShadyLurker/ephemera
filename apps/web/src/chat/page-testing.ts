/** Test helper; no app module imports it. */
import { vi } from "vitest";

/** The page's visibility, as a phone changes it when its owner switches apps; `vi.unstubAllGlobals` undoes it. */
export function fakePage() {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", document);
  return {
    set: (state: "visible" | "hidden") => {
      document.visibilityState = state;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}
