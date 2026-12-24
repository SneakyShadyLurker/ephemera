/**
 * Every native view transition in the tab starts through `document`: the
 * router's (main.tsx), the creator's and the portrait viewer's. The browser
 * drops a transition's animation when a newer transition starts, the window
 * changes size, the tab is hidden or the new page takes seconds to draw, and
 * then rejects its `ready` although its update ran or still runs. No caller reads `ready`, the router's included, so each
 * drop would be reported as an uncaught error. This settles those rejections
 * where every transition starts; any other (a duplicate transition name, a
 * failed update) is still reported.
 */
export function settleSkippedViewTransitions(): void {
  if (typeof document.startViewTransition !== "function") return;
  const start = document.startViewTransition.bind(document);
  const size = () => `${window.innerWidth}x${window.innerHeight}`;
  document.startViewTransition = (...args: Parameters<typeof start>) => {
    const before = size();
    const transition = start(...args);
    transition.ready.catch((error: unknown) => {
      if (!(error instanceof DOMException)) throw error;
      // A newer transition took over, or the update outlasted the browser's wait for it.
      if (error.name === "AbortError" || error.name === "TimeoutError") return;
      // The same error names a duplicate transition name, so the cause is checked, not the text.
      const dropped = size() !== before || document.visibilityState === "hidden";
      if (error.name !== "InvalidStateError" || !dropped) throw error;
    });
    return transition;
  };
}

/**
 * Starts a native view transition when supported, falling back to the plain
 * callback overload if typed transitions are unsupported, or running `update`
 * immediately when the browser has no View Transitions API.
 */
export function startViewTransitionSafe(
  update: () => void | Promise<void>,
  types?: string[],
): ViewTransition | null {
  if (typeof document.startViewTransition !== "function") {
    void update();
    return null;
  }
  if (types && types.length > 0) {
    try {
      return document.startViewTransition({ update, types });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }
  return document.startViewTransition(update);
}
