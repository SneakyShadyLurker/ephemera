import { isAppleTouch, isCoarsePointer } from "./form-factor.ts";

/**
 * The on-screen keyboard. `interactive-widget=resizes-content` (index.html)
 * ends the page at the keyboard, and the shell is exactly as tall as the page,
 * so the window has nothing to scroll.
 *
 * iPhone Safari follows that and still scrolls the window by the height of its
 * own bars to reveal a field, which hides the header and opens a gap under the
 * composer. So a tapped field takes focus here first, without that scroll, and
 * its own scroller brings the tapped line into view; whatever still moves the
 * window (the keyboard's arrows, its suggestions) is put back. An older Safari
 * leaves the page its height and has to scroll it: until a keyboard has been
 * seen to shorten the page, focus is left to the browser.
 */

/** A keyboard takes more than this; Safari's folding toolbar and a hardware keyboard's bar take less. */
const KEYBOARD_MIN_PX = 150;
/** A touch that moved further, or stayed longer, was not a tap. */
const TAP_SLOP_PX = 10;
const TAP_MAX_MS = 500;
/** The keyboard has resized the page by then. */
const REVEAL_WAIT_MS = 1_000;
/** How long a sheet may still be changing height with the page. */
const REVEAL_SETTLE_MS = 400;
/** Below a tapped point: the rest of its line and some air. */
const REVEAL_MARGIN_PX = 32;
/** What the line needs of a scroller: itself in its field's padding, below a name stuck over it. */
const REVEAL_LINE_PX = 88;

const TEXT_FIELD = [
  "textarea",
  "[contenteditable='true']",
  ...["text", "search", "url", "email", "tel", "password", "number"].map(
    (type) => `input[type='${type}']`,
  ),
  "input:not([type])",
].join(", ");

interface PageSize {
  width: number;
  height: number;
}

/**
 * Whether the page is short because a keyboard covers the rest of the screen:
 * it shortened while a field had focus (`typing`), by more than anything else
 * takes. A page that shortens with no field in focus is simply a shorter page.
 */
export function keyboardTracker(start: PageSize) {
  let { width, height } = start;
  /** The page's height without a keyboard, by width: a phone has two. */
  const full = new Map([[width, height]]);
  /** Turned while typing to a width not seen yet: the shortest page there, until it grows for good. */
  let turned: number | undefined;
  const open = () => turned !== undefined || (full.get(width) ?? height) - height > KEYBOARD_MIN_PX;
  return {
    open,
    resized(next: PageSize, typing: boolean) {
      if (next.width === width && next.height === height) return;
      const before = open();
      const turning = next.width !== width;
      ({ width, height } = next);
      if (turning) turned = typing && before && !full.has(width) ? height : undefined;
      if (turned !== undefined) {
        turned = Math.min(turned, height);
        if (typing && height - turned <= KEYBOARD_MIN_PX) return;
        turned = undefined;
        full.set(width, height);
        return;
      }
      full.set(width, typing ? Math.max(full.get(width) ?? height, height) : height);
    },
  };
}

const page = (): PageSize => {
  const { clientWidth, clientHeight } = document.documentElement;
  return { width: clientWidth, height: clientHeight };
};
const typing = () => document.activeElement?.matches(TEXT_FIELD) === true;

let tracker: ReturnType<typeof keyboardTracker> | undefined;
/** A keyboard has been seen to shorten the page here. */
let pageMakesRoom = false;
/**
 * The field last tapped while no keyboard was up, to reveal once one is. Held
 * weakly: it may hold a message being edited, which nothing here may keep.
 */
let awaited: { field: WeakRef<HTMLElement>; depth: number; until: number } | undefined;

/** Whether an on-screen keyboard is up now. A mouse's page has none, however short its window. */
export const isSoftKeyboardOpen = (): boolean => {
  tracker?.resized(page(), typing());
  return isCoarsePointer() && (tracker?.open() ?? false);
};

/** The nearest box around `field` that scrolls it. */
function scrollerOf(field: Element): HTMLElement | null {
  let box = field.parentElement;
  while (box !== null) {
    if (
      box.scrollHeight > box.clientHeight &&
      /auto|scroll/.test(getComputedStyle(box).overflowY)
    ) {
      return box;
    }
    box = box.parentElement;
  }
  return null;
}

/**
 * Brings the line `depth` px into the field's text clear of what now ends it: a
 * long field's own end, since it may have shortened with the page, then its
 * scroller's. A short field shows whole.
 */
function reveal(field: HTMLElement, depth: number): void {
  const below = depth + REVEAL_MARGIN_PX - field.scrollTop - field.clientHeight;
  if (below > 0) field.scrollTop += below;
  const scroller = scrollerOf(field);
  if (scroller === null) return;
  const box = field.getBoundingClientRect();
  const line = box.top + depth - field.scrollTop + REVEAL_MARGIN_PX;
  // Some air under the line and, at the field's end, what goes with it below (its `scroll-margin`),
  // as far as the page has room for more than the line itself.
  let spare = Math.max(0, scroller.clientHeight - REVEAL_LINE_PX);
  const air = Math.min(REVEAL_MARGIN_PX / 2, spare);
  spare -= air;
  const after = Number.parseFloat(getComputedStyle(field).scrollMarginBottom) || 0;
  const wanted = line < box.bottom ? line : box.bottom + Math.min(after, spare);
  const past = wanted + air - scroller.getBoundingClientRect().bottom;
  if (past > 0) scroller.scrollTop += past;
}

/** Keeps the line in view while the page, and a sheet on it, settle over the keyboard. */
function keepRevealed(field: HTMLElement, depth: number): void {
  const until = performance.now() + REVEAL_SETTLE_MS;
  const step = () => {
    if (document.activeElement !== field) return;
    reveal(field, depth);
    if (performance.now() < until) requestAnimationFrame(step);
  };
  step();
}

/** A field focused by the app shows its end if the caret is there; anywhere else is the browser's to find. */
function revealCaret(): void {
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement) || field.selectionEnd !== field.value.length) return;
  keepRevealed(field, field.scrollHeight);
}

/** Watches for taps on fields: takes the focus where the page makes room for the keyboard, then reveals. */
function watchTaps(signal: AbortSignal): void {
  let start: { x: number; y: number; at: number } | null = null;
  const options = { capture: true, passive: true, signal };
  document.addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      start = touch ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp } : null;
    },
    options,
  );
  document.addEventListener(
    "touchend",
    (event) => {
      const touch = event.changedTouches[0];
      const began = start;
      start = null;
      if (!began || !touch || event.timeStamp - began.at > TAP_MAX_MS) return;
      if (Math.hypot(touch.clientX - began.x, touch.clientY - began.y) > TAP_SLOP_PX) return;
      const field =
        event.target instanceof Element ? event.target.closest<HTMLElement>(TEXT_FIELD) : null;
      if (field === null || field.matches(":disabled, [readonly], [inert] *")) return;
      const depth = touch.clientY - field.getBoundingClientRect().top + field.scrollTop;
      if (pageMakesRoom) field.focus({ preventScroll: true });
      if (isSoftKeyboardOpen()) {
        keepRevealed(field, depth);
        return;
      }
      // The keyboard is on its way: once it has shortened the page, there is something to clear.
      awaited = { field: new WeakRef(field), depth, until: performance.now() + REVEAL_WAIT_MS };
    },
    options,
  );
}

/**
 * Installed once, by main.tsx; returns its removal. Marks `<html>` with
 * `data-soft-keyboard` while the keyboard is up (styles.css `--safe-bottom`).
 */
export function installSoftKeyboard(): () => void {
  const installed = new AbortController();
  const { signal } = installed;
  tracker = keyboardTracker(page());
  // The page's own size: Safari fires no window resize for its keyboard.
  const apple = isAppleTouch();
  const observer = new ResizeObserver(() => {
    const open = isSoftKeyboardOpen();
    document.documentElement.toggleAttribute("data-soft-keyboard", open);
    // Opened, or changed under the typing, as when the phone is turned.
    if (!open || !apple) return;
    pageMakesRoom = true;
    const tapped = awaited;
    awaited = undefined;
    const field = tapped && performance.now() < tapped.until ? tapped.field.deref() : undefined;
    if (tapped && field && field === document.activeElement) keepRevealed(field, tapped.depth);
    else revealCaret();
  });
  observer.observe(document.documentElement);
  if (apple) {
    watchTaps(signal);
    window.addEventListener(
      "scroll",
      () => {
        // Pinched larger, the window scrolls to move about the page.
        if (window.scrollY === 0 || (window.visualViewport?.scale ?? 1) > 1.01) return;
        // The page kept its height: this scroll is what shows the field.
        if (typing() && !isSoftKeyboardOpen()) return;
        window.scrollTo({ top: 0, behavior: "instant" });
      },
      { signal, passive: true },
    );
  }
  return () => {
    installed.abort();
    observer.disconnect();
    document.documentElement.removeAttribute("data-soft-keyboard");
    tracker = undefined;
    pageMakesRoom = false;
    awaited = undefined;
  };
}
