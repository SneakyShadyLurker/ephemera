import { useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import type { ReactNode, Ref } from "react";
import { fade, spring } from "@/app/motion.tsx";
import { motionPx } from "@/app/motion-tokens.ts";
import { useReducedMotion } from "@/app/reduced-motion.ts";
import { LampFlameIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

/*
 * The frame both AI Rework docks share: one bar pinned under a scroller, its
 * content in a 40rem column with the safe-area padding. It rises on the
 * spring as it enters an `AnimatePresence` and leaves the same way (height
 * kept, a fade only, under reduced motion). One status line, which takes
 * focus when a run starts; one polite status node and one alert node for
 * what it announces.
 */

/** Buttons on phones reach 44px; the bar's two rows keep them apart. */
export const TARGET = "max-tablet:h-11 max-tablet:px-4";
export const ICON_TARGET = "max-tablet:size-11";

export function DockFrame({
  line,
  lineRef,
  lineId,
  failure,
  working,
  meta,
  controls,
  below,
  announce,
  alert,
  stacked = false,
  column = "max-w-measure",
}: {
  /** The status line's words. */
  line: ReactNode;
  lineRef?: Ref<HTMLParagraphElement>;
  lineId?: string;
  /** The line is a failure: ember instead of ink. */
  failure: boolean;
  /** The model is writing: the lamp's flame marks the line. */
  working: boolean;
  /** Quiet counts beside the line. */
  meta?: ReactNode;
  /** The bar's controls, at the line's end. */
  controls?: ReactNode;
  /** What sits under the line, at the column's width. */
  below?: ReactNode;
  /** Said through the polite status node. */
  announce: string;
  /** Said through the alert node. */
  alert: string;
  /** At phone width the line stacks above the controls. */
  stacked?: boolean;
  /** The content column's width and inline padding, to line up with the screen's column. */
  column?: string;
}) {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  return (
    <m.div
      role="region"
      aria-label="AI Rework"
      inert={!present}
      aria-hidden={!present || undefined}
      data-leaving={present ? undefined : ""}
      initial={{
        height: reduced ? "auto" : 0,
        opacity: 0,
        y: reduced ? 0 : motionPx("--panel-shift"),
      }}
      animate={{ height: "auto", opacity: 1, y: 0 }}
      exit={{
        height: reduced ? "auto" : 0,
        opacity: 0,
        y: reduced ? 0 : motionPx("--panel-shift"),
      }}
      transition={{
        height: spring(present ? "--duration-panel-in" : "--duration-panel-out"),
        y: spring(present ? "--duration-panel-in" : "--duration-panel-out"),
        opacity: fade(present ? "--duration-panel-in" : "--duration-panel-out"),
      }}
      className="shrink-0 overflow-clip"
    >
      <div className="w-full border-rush border-t bg-surface pb-[env(safe-area-inset-bottom)]">
        <div
          className={cn(
            "mx-auto grid w-full gap-2 py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))]",
            column,
          )}
        >
          <div
            className={cn(
              "flex min-h-9 items-center gap-3 max-tablet:min-h-11",
              stacked && "max-tablet:flex-wrap max-tablet:gap-y-2",
            )}
          >
            {working && <LampFlameIcon size={16} className="shrink-0 text-reed" />}
            <div
              className={cn(
                "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5",
                stacked && "max-tablet:basis-[calc(100%-1.75rem)]",
              )}
            >
              <p
                ref={lineRef}
                id={lineId}
                tabIndex={-1}
                className={cn(
                  "min-w-0 text-pretty font-medium text-ui outline-none",
                  failure ? "text-ember" : "text-ink",
                )}
              >
                {line}
              </p>
              {meta && <span className="text-meta text-reed tabular-nums">{meta}</span>}
            </div>
            {controls}
          </div>
          {below}
          <p role="status" className="sr-only">
            {present ? announce : ""}
          </p>
          <p role="alert" className="sr-only">
            {present ? alert : ""}
          </p>
        </div>
      </div>
    </m.div>
  );
}
