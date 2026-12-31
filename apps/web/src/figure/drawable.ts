import { useEffect, useSyncExternalStore } from "react";

/*
 * Whether this browser can draw figures. Many offer WebGPU without a graphics
 * device behind it, so it is asked for one, once and only when somebody wants
 * to know: the answer holds until the tab reloads.
 */
let drawable: boolean | undefined =
  typeof navigator !== "undefined" && !("gpu" in navigator) ? false : undefined;
let asked = false;
const listeners = new Set<() => void>();

function settle(answer: boolean): void {
  drawable = answer;
  for (const tell of listeners) tell();
}

/** The browser gave an adapter, and then no device. */
export const noteNoDevice = () => settle(false);

async function ask(): Promise<void> {
  if (asked || drawable !== undefined) return;
  asked = true;
  const adapter = await navigator.gpu.requestAdapter().catch(() => null);
  // A studio may have found out meanwhile.
  if (drawable === undefined) settle(adapter !== null);
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell);
  return () => listeners.delete(tell);
}

/** Asks while `wanted`; undefined until the browser has answered. */
export function useDrawable(wanted: boolean): boolean | undefined {
  useEffect(() => {
    if (wanted) void ask();
  }, [wanted]);
  return useSyncExternalStore(subscribe, () => drawable);
}
