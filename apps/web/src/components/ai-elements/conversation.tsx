/**
 * Adapted from AI Elements' Conversation (registry, 2026-09-28): the
 * transcript download is removed (chats are never saved), the scroll button
 * is our labelled Latest control, and growth while streaming is followed
 * instantly so the view never lags behind the text. use-stick-to-bottom
 * watches only the content's size, so a scroller that shrinks (the phone
 * keyboard opening) keeps its tail in view through `KeepTail` while the story is locked.
 */

import {
  type ComponentProps,
  createContext,
  type RefObject,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { StickToBottom, useStickToBottom, useStickToBottomContext } from "use-stick-to-bottom";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { LatestIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type ConversationProps = Omit<ComponentProps<typeof StickToBottom>, "instance">;

/** Transient reading intent and one focus handoff, owned by this mounted conversation. */
const ConversationReading = createContext<{
  following: () => boolean;
  movement: RefObject<number>;
  rejoin: RefObject<{ version: number; movement: number }>;
  restoringFocus: RefObject<boolean>;
  focusRestored: (target: HTMLElement) => void;
  /** Focuses a control the app chose and brings it into view, which is no scroll of the reader's. */
  focusRevealed: (target: HTMLElement) => void;
  restoreScrollTop: (top: number) => void;
  restoreTail: () => void;
} | null>(null);

export function useConversationReading() {
  const reading = use(ConversationReading);
  if (!reading) throw new Error("Reading intent needs a Conversation");
  return reading;
}

/** What the story still has below its view, in CSS pixels. */
const below = (scroller: HTMLElement) =>
  scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;

/**
 * How far `below` may read from zero at the very end. The browser rounds both heights to whole
 * CSS pixels but not the scroll position; they agree only while a CSS pixel is a device pixel.
 * A page zoomed to 125% left up to 1.4 there, measured in Chromium.
 */
const slack = () => (window.devicePixelRatio === 1 ? 0.5 : 2);

/** The library aims a pixel short of the rounded end, which can lie past the true one: it would chase it for ever. */
const reachable = (target: number) => (slack() < 1 ? target : target - slack());

/** Whether a scroll down over a scroll area inside the story goes on to the story: it has nothing left itself. */
const passesDown = (inner: Element) =>
  inner instanceof HTMLElement &&
  atEnd(inner) &&
  getComputedStyle(inner).overscrollBehaviorY === "auto";

const atEnd = (scroller: HTMLElement) => below(scroller) <= slack();

/** After the reader's last wheel step or drag, momentum may still be moving the story. */
const READER_MOVING_MS = 500;

/**
 * While the story is locked to the bottom, a scroller that gets shorter keeps the bottom in
 * view. The lock is the library's live `state.isAtBottom`: any scroll up by the owner clears it,
 * even a slight one, and Latest, a send or coming back down near the end sets it again. The
 * context's `isAtBottom` is no lock: it also holds a little way up, near the bottom.
 */
function KeepTail({
  escaped,
  returning,
  restoredTop,
}: {
  escaped: RefObject<boolean>;
  /** The reader came back down near the end; the lock returns once the scroll rests. */
  returning: RefObject<boolean>;
  restoredTop: RefObject<number | undefined>;
}) {
  const { scrollRef, contentRef, state, scrollToBottom, stopScroll } = useStickToBottomContext();
  const { movement, restoringFocus, restoreScrollTop } = useConversationReading();
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let scrollbar = false;
    let touchY: number | undefined;
    // Where the one finger went down, and whether on a scroll area inside the story that is at its end.
    let touch = { x: 0, y: 0, inner: false };
    // The view as last seen, by a scroll or by a change of size: both from the same moment.
    const look = () => ({
      top: scroller.scrollTop,
      below: below(scroller),
      view: scroller.clientHeight,
      width: scroller.clientWidth,
    });
    let seen = look();
    const rejoin = () => void scrollToBottom(scrollBehavior());
    // The reader's own input is taking the story down, until that scroll rests.
    let down = false;
    // At the end already nothing may be left to scroll, so no scroll will rest: pushing on is the return.
    const pushedOn = () => {
      if (escaped.current && atEnd(scroller)) return true;
      down = true;
      return false;
    };
    // Typing under the story. Safari first measures a field that grows with its text at one line,
    // and in that moment the taller story above it takes its view back, up from where it stood.
    // The view keeps the end it follows, or the place it was left at, unless the reader moves it.
    let typed = 0;
    let typedAt = 0;
    let movedAt = Number.NEGATIVE_INFINITY;
    const holdPlace = () => {
      if (!escaped.current && state.isAtBottom) restoreScrollTop(scroller.scrollHeight);
      else if (scroller.scrollTop < typedAt) restoreScrollTop(typedAt);
    };
    const onInput = (event: Event) => {
      if (event.target instanceof Node && scroller.contains(event.target)) return;
      // Away from the end the story may still be gliding from the reader's hand; at it, it follows.
      if (escaped.current && performance.now() - movedAt < READER_MOVING_MS) return;
      typedAt = seen.top;
      cancelAnimationFrame(typed);
      typed = requestAnimationFrame(() => {
        typed = 0;
        holdPlace();
      });
    };
    /** The reader's own scroll, wherever it leads: whatever a keystroke was about to put back is theirs now. */
    const readerMoves = () => {
      movedAt = performance.now();
      cancelAnimationFrame(typed);
      typed = 0;
    };
    const onPointerDown = (event: PointerEvent) => {
      // A native scrollbar drag is owner input; layout clamping is not.
      scrollbar =
        event.target === scroller &&
        event.clientX >=
          scroller.getBoundingClientRect().right -
            Math.max(16, scroller.offsetWidth - scroller.clientWidth);
    };
    const onPointerUp = () => {
      scrollbar = false;
    };
    // The library defers scroll escapes until after resize observers. Release the lock before
    // a pending follow frame or a simultaneous viewport shrink can overwrite an upward scroll.
    const onScroll = (event: Event) => {
      if (event.target !== scroller) return;
      // Before the library hears of it: a move up would be the reader's turning away to it.
      if (typed !== 0) {
        holdPlace();
        return;
      }
      restoredTop.current = undefined;
      const top = scroller.scrollTop;
      const now = look();
      const remaining = now.below;
      const further = remaining > seen.below;
      const grown = Math.max(0, now.view - seen.view);
      const resized = grown > 0 || now.width !== seen.width;
      // The view also moves down by native anchoring, a deletion or focus going to a control, so
      // only the reader's input makes it their return, and the library's near-end margin decides
      // whether they are back.
      if (escaped.current && top !== state.ignoreScrollToTop) {
        if (top > seen.top && (down || scrollbar)) returning.current = state.isNearBottom;
        else if (top < seen.top && further) returning.current = false;
      }
      seen = now;
      // A late library write may leave its target one pixel short after our
      // resize callback. Only its marked write is ours; an owner pixel still escapes.
      if (
        !escaped.current &&
        state.isAtBottom &&
        top === state.ignoreScrollToTop &&
        remaining > 0 &&
        remaining <= 2 * slack() + 1
      ) {
        restoreScrollTop(scroller.scrollHeight);
        return;
      }
      const previous = Math.max(state.lastScrollTop ?? top, state.ignoreScrollToTop ?? top);
      // Back up, yet still at the very end: the view grew (the phone's keyboard closing) and took
      // the end with it. Safari says so before any resize observer runs, and the library would hear
      // a reader leaving, so the new end is taken as our own. A reply being written may have moved
      // that end on in the same moment: then the view went up by no more than it grew, give or take
      // the rounding of both its heights, and goes after it. So does a page zoom that wraps the text
      // onto more lines: it only rounds the position. Past the end it is bouncing: hands off.
      if (
        !escaped.current &&
        state.isAtBottom &&
        !scrollbar &&
        top < previous &&
        top !== state.ignoreScrollToTop &&
        (Math.abs(remaining) <= slack() ||
          (remaining > 0 && resized && previous - top <= grown + 2 * slack()))
      ) {
        restoreScrollTop(remaining > slack() ? scroller.scrollHeight : top);
        return;
      }
      if (
        top < previous &&
        top !== state.ignoreScrollToTop &&
        // A shorter story or taller viewport may clamp the scroll position to its new end. A held
        // scrollbar has no event of its own that says up, so its slightest move counts.
        (!atEnd(scroller) || (scrollbar && further)) &&
        !state.animation?.ignoreEscapes
      ) {
        if (scrollbar) movement.current++;
        stopScroll();
      }
    };
    // The library would lock again mid-gesture. Waiting for the scroll to rest never takes the
    // story from under a finger, a held scrollbar or a wheel still turning.
    const onScrollEnd = (event: Event) => {
      if (event.target !== scroller) return;
      down = false;
      if (returning.current && escaped.current) rejoin();
    };
    // With Ctrl held, or pinched on a trackpad, the wheel zooms the page: no scroll, for us or the library.
    const onZoomWheel = (event: WheelEvent) => {
      if (event.ctrlKey) event.stopPropagation();
    };
    const onWheel = (event: WheelEvent) => {
      readerMoves();
      if (event.deltaY === 0 || state.animation?.ignoreEscapes) return;
      let target = event.target instanceof Element ? event.target : null;
      while (target !== null && target !== scroller) {
        if (
          /(auto|scroll)/.test(getComputedStyle(target).overflowY) &&
          target.scrollHeight > target.clientHeight &&
          !(event.deltaY > 0 && passesDown(target))
        )
          return;
        target = target.parentElement;
      }
      if (target !== scroller || scroller.scrollHeight <= scroller.clientHeight) return;
      if (event.deltaY > 0) {
        if (pushedOn()) rejoin();
        return;
      }
      down = false;
      movement.current++;
      stopScroll();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.target instanceof Element) ||
        event.target.closest(
          'textarea, input, [contenteditable="true"], [role="menu"], [role="listbox"]',
        )
      )
        return;
      if (scroller.scrollHeight <= scroller.clientHeight) return;
      readerMoves();
      if (
        ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
        (event.key === " " && event.shiftKey)
      ) {
        down = false;
        movement.current++;
        stopScroll();
      } else if (
        (["ArrowDown", "PageDown", "End"].includes(event.key) ||
          // On a control Space presses it.
          (event.key === " " && !event.target.closest("button, summary"))) &&
        pushedOn()
      )
        rejoin();
    };
    const onTouchStart = (event: TouchEvent) => {
      const finger = event.touches.length === 1 ? event.touches[0] : undefined;
      touchY = finger?.clientY;
      touch = { x: finger?.clientX ?? 0, y: finger?.clientY ?? 0, inner: false };
      let target = event.target instanceof Element ? event.target : null;
      while (target !== null && target !== scroller) {
        if (
          /(auto|scroll)/.test(getComputedStyle(target).overflowY) &&
          target.scrollHeight > target.clientHeight
        ) {
          if (!passesDown(target)) {
            touchY = undefined;
            return;
          }
          touch.inner = true;
        }
        target = target.parentElement;
      }
    };
    const onTouchMove = (event: TouchEvent) => {
      readerMoves();
      const next = event.touches[0]?.clientY;
      if (
        next !== undefined &&
        touchY !== undefined &&
        next > touchY &&
        !touch.inner &&
        !state.animation?.ignoreEscapes &&
        scroller.scrollHeight > scroller.clientHeight
      ) {
        down = false;
        movement.current++;
        stopScroll();
      } else if (
        next !== undefined &&
        touchY !== undefined &&
        next < touchY &&
        // A sideways drag swipes the reply.
        touch.y - next > Math.abs((event.touches[0]?.clientX ?? touch.x) - touch.x) &&
        pushedOn()
      )
        returning.current = true;
      touchY = next;
    };
    // A finger that pushed on at the end scrolled nothing, so its lifting is the rest to wait for.
    const onTouchEnd = () => {
      if (returning.current && escaped.current && !down) rejoin();
    };
    const onTouchCancel = () => {
      if (!down) returning.current = false;
    };
    const onFocusIn = (event: FocusEvent) => {
      if (restoringFocus.current) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return;
      const plate = target.closest<HTMLElement>("[data-speaker]");
      const turn = plate?.closest<HTMLElement>("[data-message]");
      if (!plate || !turn) return;
      const edge = Number.parseFloat(getComputedStyle(plate).top) || 0;
      const top = scroller.getBoundingClientRect().top;
      if (target.getBoundingClientRect().top >= top + edge) return;
      // A sticky plate's More overhangs its text. Native focus considers that
      // box visible, even inside the occlusion strip. Reveal its turn with the
      // existing focus clearance, without moving focus or the action's layout.
      const clearance = Number.parseFloat(getComputedStyle(target).scrollMarginTop) || edge;
      movement.current++;
      stopScroll();
      scroller.scrollTop += turn.getBoundingClientRect().top - top - clearance;
    };
    document.addEventListener("input", onInput);
    scroller.addEventListener("scroll", onScroll, { capture: true, passive: true });
    scroller.addEventListener("scrollend", onScrollEnd);
    scroller.addEventListener("wheel", onZoomWheel, { capture: true, passive: true });
    scroller.addEventListener("wheel", onWheel, { passive: true });
    scroller.addEventListener("keydown", onKeyDown);
    scroller.addEventListener("focusin", onFocusIn);
    scroller.addEventListener("pointerdown", onPointerDown);
    scroller.addEventListener("pointerup", onPointerUp);
    scroller.addEventListener("pointercancel", onPointerUp);
    scroller.addEventListener("touchstart", onTouchStart, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: true });
    scroller.addEventListener("touchend", onTouchEnd, { passive: true });
    scroller.addEventListener("touchcancel", onTouchCancel, { passive: true });
    const observer = new ResizeObserver(() => {
      // A negative content resize can make the library re-lock an escaped view.
      // Reconcile that callback before its next animation frame, using the same
      // stop API as user escape. Only Latest, a send or the reader's own return release it.
      if (escaped.current) {
        // The story changing size is no turning away: a return under way still counts.
        const back = returning.current;
        stopScroll();
        returning.current = back;
        // The library also clamps a manual return to its one-pixel-short
        // target. Correct that write before paint, without rejoining or
        // moving a reader who scrolled up or restored an Undo bookmark.
        const top = scroller.scrollTop;
        if (
          top === state.ignoreScrollToTop &&
          top !== restoredTop.current &&
          Math.abs(top - state.targetScrollTop) <= slack()
        )
          restoreScrollTop(scroller.scrollHeight);
      } else if (state.isAtBottom) {
        // The library's target is one pixel short. Our Latest affordance reflects
        // the physical end, so a following view takes that final pixel as well.
        const top = scroller.scrollTop;
        restoreScrollTop(scroller.scrollHeight);
        if (scroller.scrollTop !== top) {
          void scrollToBottom({ animation: "instant", preserveScrollPosition: true });
        }
      }
      seen = look();
    });
    observer.observe(scroller);
    if (contentRef.current) observer.observe(contentRef.current);
    // Markdown can briefly shrink the story between two DOM updates, then grow
    // again before either a scroll event or ResizeObserver delivery. The browser
    // clamps our last write to that smaller physical end. Adopt that measured
    // clamp while it is still observable, so the later event does not compare
    // against a stale write and mistake the layout change for upward input.
    const clamped = new MutationObserver((changes) => {
      if (escaped.current || !state.isAtBottom) return;
      const previous = Math.max(state.lastScrollTop ?? 0, state.ignoreScrollToTop ?? 0);
      if (previous <= 0) return;
      const top = scroller.scrollTop;
      if (top >= previous) return;
      if (atEnd(scroller)) restoreScrollTop(top);
      // Safari lays the story out inside one update, after a finished reply's blocks leave and
      // before their final render arrives. The story is long again by now, its size unchanged, so
      // nothing else would take the clamped view back down to the end.
      // A turn opening for editing also swaps its blocks, and its field scrolls to itself: that stays.
      else if (
        !scrollbar &&
        scroller.querySelector("textarea:focus") === null &&
        changes.some((change) => change.removedNodes.length > 0)
      )
        restoreScrollTop(scroller.scrollHeight);
    });
    if (contentRef.current)
      clamped.observe(contentRef.current, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      clamped.disconnect();
      cancelAnimationFrame(typed);
      document.removeEventListener("input", onInput);
      scroller.removeEventListener("scroll", onScroll, true);
      scroller.removeEventListener("scrollend", onScrollEnd);
      scroller.removeEventListener("wheel", onZoomWheel, true);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("keydown", onKeyDown);
      scroller.removeEventListener("focusin", onFocusIn);
      scroller.removeEventListener("pointerdown", onPointerDown);
      scroller.removeEventListener("pointerup", onPointerUp);
      scroller.removeEventListener("pointercancel", onPointerUp);
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("touchend", onTouchEnd);
      scroller.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [
    scrollRef,
    contentRef,
    state,
    scrollToBottom,
    stopScroll,
    escaped,
    restoredTop,
    movement,
    restoringFocus,
    returning,
    restoreScrollTop,
  ]);
  return null;
}

/** The one scroll owner for the thread: follows the bottom until the owner scrolls away, and again on their return. */
export const Conversation = ({
  className,
  children,
  initial = "instant",
  resize = "instant",
  ...props
}: ConversationProps) => {
  const instance = useStickToBottom({ initial, resize, targetScrollTop: reachable });
  const { scrollRef, stopScroll: stop, scrollToBottom: follow } = instance;
  const live = useRef(instance.state);
  // Intent belongs to this scroll owner alone. The library may reset its public
  // escaped state on shrink; this ref lets KeepTail reconcile that known case.
  const escaped = useRef(false);
  const restoredTop = useRef<number | undefined>(undefined);
  const movement = useRef(0);
  const rejoin = useRef({ version: 0, movement: 0 });
  const restoringFocus = useRef(false);
  const returning = useRef(false);
  const adoptFollowing = useCallback(() => {
    escaped.current = false;
    returning.current = false;
    const scroller = scrollRef.current;
    if (scroller) scroller.style.overflowAnchor = "none";
    // Adopt the current origin through the library's public setter, so an
    // already-queued layout scroll is not mistaken for an upward escape.
    const origin = live.current.scrollTop;
    live.current.scrollTop = origin;
  }, [scrollRef]);
  // The browser holds a position past the end at the end, so the story's whole height always
  // reaches it; an end worked out from the rounded heights can stop short.
  const restoreScrollTop = useCallback((top: number) => {
    live.current.scrollTop = top;
    restoredTop.current = live.current.scrollTop;
  }, []);
  const restoreTail = useCallback(() => {
    // Undo preserves the chosen intent; it is not another owner rejoin.
    adoptFollowing();
    void follow("instant");
    const scroller = scrollRef.current;
    if (scroller) live.current.scrollTop = scroller.scrollHeight;
  }, [adoptFollowing, follow, scrollRef]);
  const stopScroll = useCallback(() => {
    escaped.current = true;
    returning.current = false;
    const scroller = scrollRef.current;
    if (scroller) scroller.style.overflowAnchor = "auto";
    stop();
  }, [scrollRef, stop]);
  const scrollToBottom = useCallback<typeof instance.scrollToBottom>(
    (options) => {
      if (typeof options !== "object" || !options.preserveScrollPosition) {
        rejoin.current = { version: rejoin.current.version + 1, movement: movement.current };
        adoptFollowing();
      }
      const followed = follow(options);
      // At a fractional position the library's own instant write can land where it already is and be
      // repeated every frame. The true end is past its target, so it finds nothing left to do.
      if (options === "instant" && scrollRef.current)
        live.current.scrollTop = scrollRef.current.scrollHeight;
      void Promise.resolve(followed).then((reached) => {
        const scroller = scrollRef.current;
        if (reached && !escaped.current && scroller && live.current.isAtBottom)
          live.current.scrollTop = scroller.scrollHeight;
      });
      return followed;
    },
    [scrollRef, follow, adoptFollowing],
  );
  const readingValue = useMemo(
    () => ({
      following: () => !escaped.current && live.current.isAtBottom,
      movement,
      rejoin,
      restoringFocus,
      restoreScrollTop,
      restoreTail,
      focusRestored: (target: HTMLElement) => {
        restoringFocus.current = true;
        target.focus({ preventScroll: true });
        restoringFocus.current = false;
      },
      focusRevealed: (target: HTMLElement) => {
        target.focus({ preventScroll: true });
        const scroller = scrollRef.current;
        if (!scroller) return;
        const view = scroller.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        const above = box.top < view.top;
        // While following, the tail is kept in view already.
        if (!above && (box.bottom <= view.bottom || !escaped.current)) return;
        if (above) stopScroll();
        restoreScrollTop(
          scroller.scrollTop + (box.top + box.bottom) / 2 - (view.top + view.bottom) / 2,
        );
      },
    }),
    [scrollRef, stopScroll, restoreScrollTop, restoreTail],
  );
  const stickInstance = useMemo(
    () => ({
      ...instance,
      // scrollToBottom reacquires the lock before a scroll event clears the
      // library's escaped flag, including a one-pixel rejoin at its target.
      escapedFromLock: instance.escapedFromLock && !instance.state.isAtBottom,
      stopScroll,
      scrollToBottom,
    }),
    [instance, stopScroll, scrollToBottom],
  );
  return (
    <StickToBottom
      className={cn("relative flex min-h-0 flex-1 flex-col", className)}
      instance={stickInstance}
      role="log"
      {...props}
    >
      {(context) => (
        <ConversationReading value={readingValue}>
          {typeof children === "function" ? children(context) : children}
          <KeepTail escaped={escaped} returning={returning} restoredTop={restoredTop} />
        </ConversationReading>
      )}
    </StickToBottom>
  );
};

export const ConversationContent = ({
  className,
  scrollClassName,
  ...props
}: ComponentProps<typeof StickToBottom.Content>) => (
  <StickToBottom.Content
    scrollClassName={cn("min-h-0 flex-1 [overflow-anchor:none]", scrollClassName)}
    className={cn("flex flex-col", className)}
    {...props}
  />
);

/** Shown only when there is real content below the visible story, regardless of follow intent. */
export const ConversationScrollButton = ({
  className,
  onKeyboardUse,
  overlay = false,
}: {
  className?: string;
  /** Latest disappears once used; keyboard focus needs somewhere to go. */
  onKeyboardUse?: () => void;
  /** The empty welcome can use the phone's otherwise reserved Latest row. */
  overlay?: boolean;
}) => {
  const { scrollRef, contentRef, scrollToBottom } = useStickToBottomContext();
  const [ended, setEnded] = useState(true);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const update = () => setEnded(atEnd(scroller));
    let frame = 0;
    // Read after the resize batch: the library can briefly write its one-pixel
    // target before KeepTail restores the physical end in that same batch.
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scroller.removeEventListener("scroll", measure);
    };
  }, [scrollRef, contentRef]);
  // Always rendered, so at the bottom it leaves on `arrive`'s hidden state and returns from its start.
  return (
    <div className={overlay ? "contents" : "max-tablet:h-11 max-tablet:shrink-0 tablet:contents"}>
      <div
        hidden={ended}
        inert={ended}
        className={cn(
          // Above the turns' sticky nameplates, which pass behind it while the story scrolls.
          "relative grid h-11 place-items-center sliver:hidden [[data-soft-keyboard]_main[data-editing]_&]:hidden arrive tablet:absolute tablet:bottom-3 tablet:left-1/2 tablet:-translate-x-1/2 tablet:z-(--z-raised)",
          overlay && "absolute bottom-3 left-1/2 z-(--z-raised) -translate-x-1/2",
          className,
        )}
      >
        <Button
          variant="outline"
          className="bg-surface shadow-overlay"
          onClick={(event) => {
            const byKeyboard = event.currentTarget.matches(":focus-visible");
            void scrollToBottom(scrollBehavior());
            if (byKeyboard) onKeyboardUse?.();
          }}
        >
          <LatestIcon />
          Latest
        </Button>
      </div>
    </div>
  );
};
