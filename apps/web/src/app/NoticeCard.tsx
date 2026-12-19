import {
  type ComponentProps,
  createContext,
  createElement,
  type FocusEventHandler,
  type ReactNode,
  type Ref,
  use,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { cn } from "@/lib/cn";
import { motionMs, motionToken } from "./motion-tokens.ts";
import { useReducedMotion } from "./reduced-motion.ts";

const SWAP = "fade-quick";

/** Compact feedback in the content flow; NoticeSlot owns its presence when needed. */
export function InlineStatus({
  as = "div",
  tone = "status",
  role,
  actions,
  children,
  className,
  ...props
}: Omit<ComponentProps<"div">, "ref"> & {
  as?: "div" | "p" | "span";
  ref?: Ref<HTMLElement>;
  tone?: "status" | "error";
  actions?: ReactNode;
}) {
  const hasActions = actions !== undefined && actions !== null && actions !== false;
  return createElement(
    as,
    {
      ...props,
      role: role ?? (tone === "error" ? "alert" : "status"),
      className: cn(
        "min-w-0 text-pretty text-note",
        hasActions && "flex flex-wrap items-baseline gap-x-3 gap-y-1",
        tone === "error" ? "text-ember" : "text-reed",
        className,
      ),
    },
    hasActions ? <span className="min-w-0 flex-1">{children}</span> : children,
    actions,
  );
}

const NoticePresenceContext = createContext(true);

/** Whether the enclosing `NoticeSlot` is currently present (false while folding out). */
export const useNoticePresent = (): boolean => use(NoticePresenceContext);

type NoticeFrameProps = {
  ref?: Ref<HTMLDivElement>;
  onFocusCapture?: FocusEventHandler<HTMLDivElement>;
  className?: string | undefined;
};

/** One stable slot: content changes in place; removal retains its last rendered contents. */
export function NoticeSlot<T>({
  value,
  children,
  ...props
}: NoticeFrameProps & { value: T | null; children: (value: T) => ReactNode }) {
  const [retained, setRetained] = useState<T | null>(value);
  if (value !== null && retained !== value) setRetained(value);
  const shown = value ?? retained;
  if (shown === null) return null;
  return (
    <NoticePresenter present={value !== null} onExited={() => setRetained(null)} {...props}>
      {children(shown)}
    </NoticePresenter>
  );
}

function assignRef(ref: Ref<HTMLDivElement> | undefined, node: HTMLDivElement | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref !== undefined && ref !== null) ref.current = node;
}

/**
 * The retained notice becomes unavailable immediately, then folds or fades out
 * using the Web Animations API so notices stay responsive without pulling
 * Motion into the initial entry bundle or relying on `transitionend`.
 */
function NoticePresenter({
  present,
  onExited,
  ref,
  className,
  children,
  ...props
}: NoticeFrameProps & { present: boolean; onExited: () => void; children: ReactNode }) {
  const reduced = useReducedMotion();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const interrupted = useRef<{ height: number; opacity: number } | null>(null);
  const mounted = useRef(false);
  const finishExit = useEffectEvent(onExited);

  useLayoutEffect(() => {
    const element = nodeRef.current;
    if (element === null) return;
    if (typeof element.animate !== "function") {
      if (!present) finishExit();
      return;
    }

    let cancelled = false;
    const animations: Animation[] = [];
    const springEase = motionToken("--ease-spring") || "ease";
    const fadeCurve = motionToken("--ease-fade") || "ease";
    const prior = interrupted.current;
    interrupted.current = null;

    if (present) {
      const duration = motionMs("--duration-panel-in");
      const firstMount = !mounted.current;
      mounted.current = true;
      if (
        document.visibilityState === "hidden" ||
        duration <= 0 ||
        (!firstMount && prior === null)
      ) {
        element.style.overflow = "";
        return;
      }
      element.style.overflow = "clip";
      const targetHeight = element.scrollHeight;
      const fromOpacity = prior?.opacity ?? 0;
      const fromHeight = prior?.height ?? (reduced ? targetHeight : 0);
      animations.push(
        element.animate([{ opacity: fromOpacity }, { opacity: 1 }], {
          duration,
          easing: fadeCurve,
        }),
      );
      if (!reduced) {
        animations.push(
          element.animate([{ height: `${fromHeight}px` }, { height: `${targetHeight}px` }], {
            duration,
            easing: springEase,
          }),
        );
      }
      void Promise.all(animations.map((animation) => animation.finished)).then(
        () => {
          if (!cancelled) element.style.overflow = "";
        },
        () => {},
      );
    } else {
      const duration = motionMs("--duration-panel-out");
      if (document.visibilityState === "hidden" || duration <= 0) {
        finishExit();
        return;
      }
      const fromHeight = prior?.height ?? element.getBoundingClientRect().height;
      const computedOpacity = Number.parseFloat(getComputedStyle(element).opacity);
      const fromOpacity = prior?.opacity ?? (Number.isNaN(computedOpacity) ? 1 : computedOpacity);
      element.style.overflow = "clip";
      animations.push(
        element.animate([{ opacity: fromOpacity }, { opacity: 0 }], {
          duration,
          easing: fadeCurve,
          fill: "forwards",
        }),
      );
      if (!reduced) {
        animations.push(
          element.animate([{ height: `${fromHeight}px` }, { height: "0px" }], {
            duration,
            easing: springEase,
            fill: "forwards",
          }),
        );
      }
      void Promise.all(animations.map((animation) => animation.finished)).then(
        () => {
          if (!cancelled) finishExit();
        },
        () => {},
      );
    }

    return () => {
      cancelled = true;
      if (animations.some((animation) => animation.playState === "running")) {
        const computedOpacity = Number.parseFloat(getComputedStyle(element).opacity);
        interrupted.current = {
          height: element.getBoundingClientRect().height,
          opacity: Number.isNaN(computedOpacity) ? (present ? 1 : 0) : computedOpacity,
        };
      }
      for (const animation of animations) animation.cancel();
    };
  }, [present, reduced]);

  return (
    <div
      {...props}
      ref={(node) => {
        nodeRef.current = node;
        assignRef(ref, node);
      }}
      inert={!present}
      aria-hidden={!present || undefined}
      className={cn(!present && "overflow-clip", className)}
    >
      <NoticePresenceContext value={present}>{children}</NoticePresenceContext>
    </div>
  );
}

/**
 * The quiet card of the app's notices (the sign-in notice, a sheet's conflict
 * notice): a title, one or two sentences and outline actions. `docked` sits
 * in a column's own slot; `float` rises over content with the overlay shadow.
 * From tablet up the actions stand beside the text, unless `stacked` (a
 * narrow column such as a dialog's) keeps them under it. `swapKey` changes
 * when the text changes, so it fades in. `bodyId` lets a control be
 * described by the body.
 */
export function NoticeCard({
  title,
  body,
  actions,
  placement,
  stacked = false,
  swapKey,
  role = "status",
  bodyId,
  ...data
}: {
  title: ReactNode;
  body: ReactNode;
  actions?: ReactNode;
  placement: "dock" | "float";
  stacked?: boolean;
  swapKey?: string;
  role?: "status" | "alert";
  bodyId?: string;
} & Record<`data-${string}`, string>) {
  return (
    <div
      role={role}
      {...data}
      className={cn(
        "grid gap-2 overflow-clip rounded-lg border border-rush bg-surface px-4 py-3",
        !stacked && "tablet:grid-cols-[minmax(0,1fr)_auto] tablet:items-center tablet:gap-x-4",
        placement === "float" && "shadow-overlay",
        "arrive",
      )}
    >
      <div key={swapKey} className={cn("grid gap-0.5", SWAP)}>
        <p className="flex items-center gap-2 font-medium text-ink text-ui">{title}</p>
        <p id={bodyId} className="text-pretty text-note text-reed">
          {body}
        </p>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/**
 * Coordinates a global floating notice with screen-owned docked slots: while any
 * screen mounts `useClaim()`, `useClaimed()` is true so the root float yields.
 */
export function createClaimedSlot() {
  const claims = createStore<number>()(() => 0);
  const { setState } = claims;
  return {
    useClaim() {
      useLayoutEffect(() => {
        setState((count) => count + 1);
        return () => setState((count) => count - 1);
      }, [setState]);
    },
    useClaimed(): boolean {
      return useStore(claims, (count) => count > 0);
    },
  };
}
