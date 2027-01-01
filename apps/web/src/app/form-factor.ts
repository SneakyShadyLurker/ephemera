import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

/**
 * Three form factors, chosen by available width rather than device, so a
 * narrow split-screen tablet gets the phone layout.
 */
type FormFactor = "phone" | "tablet" | "desktop";

type Query = "desktop" | "tablet" | "dock" | "coarse";

/** Matches from a breakpoint in styles.css, where it is defined once (`@theme static`). */
function atLeast(style: CSSStyleDeclaration, name: "tablet" | "desktop" | "dock"): MediaQueryList {
  const value = style.getPropertyValue(`--breakpoint-${name}`).trim();
  // Without the stylesheet (a failed asset) the app still runs unstyled, as phone, keeping the chat.
  return window.matchMedia(value === "" ? "not all" : `(width >= ${value})`);
}

let lists: Record<Query, MediaQueryList> | undefined;
let touch: MediaQueryList | undefined;
let slim: MediaQueryList | undefined;

/** Touch: no hover, so controls that hover reveals are shown, and replies swipe by drag. */
const coarse = () => (touch ??= window.matchMedia("(pointer: coarse)"));

/** Built on first use, never at module load, so the stylesheet is in place by then. */
function queries(): Record<Query, MediaQueryList> {
  if (lists === undefined) {
    const style = getComputedStyle(document.documentElement);
    lists = {
      desktop: atLeast(style, "desktop"),
      tablet: atLeast(style, "tablet"),
      /** Rail, full-width thread and Session panel side by side; below this Session overlays. */
      dock: atLeast(style, "dock"),
      coarse: coarse(),
    };
  }
  return lists;
}

function subscribeFormFactor(onChange: () => void): () => void {
  const { desktop, tablet } = queries();
  desktop.addEventListener("change", onChange);
  tablet.addEventListener("change", onChange);
  return () => {
    desktop.removeEventListener("change", onChange);
    tablet.removeEventListener("change", onChange);
  };
}

function subscribeCoarse(onChange: () => void): () => void {
  const query = coarse();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function subscribeCanDock(onChange: () => void): () => void {
  const { dock } = queries();
  dock.addEventListener("change", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    dock.removeEventListener("change", onChange);
    window.removeEventListener("resize", onChange);
  };
}

function formFactor(): FormFactor {
  const { desktop, tablet } = queries();
  if (desktop.matches) return "desktop";
  return tablet.matches ? "tablet" : "phone";
}

export function useFormFactor(): FormFactor {
  return useSyncExternalStore(subscribeFormFactor, formFactor, () => "desktop" as const);
}

/** The narrowest phones, where a row of 44px targets has no room for one more. */
const slimPhone = () => (slim ??= window.matchMedia("(width < 24rem)"));

function subscribeSlim(onChange: () => void): () => void {
  const query = slimPhone();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function useSlimPhone(): boolean {
  return useSyncExternalStore(subscribeSlim, () => slimPhone().matches);
}

/** Static `@theme static` rem sums cached on first read so resize never re-parses six CSS variables. */
let dockRemTokens: { minimumRem: number; usefulRem: number } | undefined;

function getDockRemTokens(): { minimumRem: number; usefulRem: number } {
  if (dockRemTokens !== undefined) return dockRemTokens;
  const style = getComputedStyle(document.documentElement);
  const minimumRem = Number.parseFloat(style.getPropertyValue("--breakpoint-dock"));
  const usefulRem = [
    "--container-story",
    "--container-entries",
    "--container-rail",
    "--inset-story-start",
    "--inset-story-end",
  ].reduce((sum, token) => sum + Number.parseFloat(style.getPropertyValue(token)), 0);
  if (!Number.isNaN(minimumRem) && !Number.isNaN(usefulRem)) {
    dockRemTokens = { minimumRem, usefulRem };
  }
  return { minimumRem, usefulRem };
}

/** Whether Session can dock beside the thread, read now. */
export const canDock = (): boolean => {
  if (!queries().dock.matches) return false;
  const { minimumRem, usefulRem } = getDockRemTokens();
  // Container widths scale with the root above full HD; media-query rems do not.
  const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  const minimum = minimumRem * rootPx;
  const useful = usefulRem * rootPx;
  // Stable scroll gutters, where the browser reserves them, consume real story width too.
  const thread = document.querySelector<HTMLElement>('[role="log"] > div');
  const gutters = thread ? thread.offsetWidth - thread.clientWidth : 0;
  return window.innerWidth >= Math.max(minimum, useful + gutters);
};

export function useCanDock(): boolean {
  return useSyncExternalStore(subscribeCanDock, canDock);
}

/** Whether the primary pointer is touch, read now. */
export const isCoarsePointer = (): boolean => coarse().matches;

/** iPhone and iPad browsers, all of them WebKit: the one engine with this property. */
export const isAppleTouch = (): boolean => CSS.supports("-webkit-touch-callout", "none");

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarse, isCoarsePointer, () => false);
}

/**
 * Keeps focus when `layout` changes and a component swaps one tree for
 * another (docked or overlaid, say): if the element focused last left the
 * document with the swap, focus moves to the new element with its `id`, or
 * else to what `fallback` picks given the element that left, still inside
 * its detached tree. A swap that leaves the focused element in place changes
 * nothing. Removal fires no focus event, so the last `focusin` names it.
 */
export function useFocusAcrossLayout(
  layout: unknown,
  fallback?: (lost: Element) => HTMLElement | null | undefined,
): void {
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const note = (event: FocusEvent) => {
      last.current = event.target instanceof Element ? event.target : null;
    };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, []);
  const previous = useRef(layout);
  useLayoutEffect(() => {
    if (Object.is(previous.current, layout)) return;
    previous.current = layout;
    const lost = last.current;
    if (lost === null || lost.isConnected) return;
    const twin = lost.id === "" ? null : document.getElementById(lost.id);
    (twin ?? fallback?.(lost))?.focus();
  });
}
