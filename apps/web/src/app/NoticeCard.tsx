import { AnimatePresence, domAnimation, useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import {
  type ComponentProps,
  createElement,
  type FocusEventHandler,
  type ReactNode,
  type Ref,
  useLayoutEffect,
} from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { cn } from "@/lib/cn";
import { fade, MotionScope, spring } from "./motion.tsx";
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
  return (
    <MotionScope features={domAnimation}>
      <AnimatePresence>
        {value !== null && (
          <NoticePresenter key="notice" {...props}>
            {children(value)}
          </NoticePresenter>
        )}
      </AnimatePresence>
    </MotionScope>
  );
}

/** The retained notice becomes unavailable immediately, then folds or fades out. */
function NoticePresenter({
  className,
  children,
  ...props
}: NoticeFrameProps & { children: ReactNode }) {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  return (
    <m.div
      {...props}
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ height: reduced ? "auto" : 0, opacity: 0, overflow: "clip" }}
      animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
      exit={{ height: reduced ? "auto" : 0, opacity: 0, overflow: "clip" }}
      transition={{
        height: spring(present ? "--duration-panel-in" : "--duration-panel-out"),
        opacity: fade(present ? "--duration-panel-in" : "--duration-panel-out"),
      }}
      className={cn(!present && "overflow-clip", className)}
    >
      {children}
    </m.div>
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
        "grid gap-2 overflow-clip rounded-lg border border-rush bg-surface px-4 py-3 [interpolate-size:allow-keywords]",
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
