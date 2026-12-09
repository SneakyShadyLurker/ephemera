import { flushSync } from "react-dom";

/**
 * Empties an in-memory transient store synchronously on `pagehide` so the
 * browser's back/forward cache cannot restore chat or draft content (PRINCIPLES.md 1).
 */
export function clearOnPageHide(clear: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onPageHide = () => {
    flushSync(clear);
  };
  window.addEventListener("pagehide", onPageHide);
  return () => window.removeEventListener("pagehide", onPageHide);
}
