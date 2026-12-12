import type { ReactNode } from "react";
import { Frontispiece } from "@/components/Frontispiece.tsx";
import { cn } from "@/lib/cn";

/**
 * An illustration's width by its role: a hero for a screen that is the
 * whole first step (first run, an empty character gallery, not found), a
 * spot for a quieter collection (personas, the library, memories).
 */
export const ART_WIDTH = {
  hero: "w-[min(45vw,11.25rem)] tablet:w-[clamp(18.75rem,26vw,22.5rem)]",
  spot: "w-[min(36vw,8.75rem)] tablet:w-[clamp(10rem,14vw,12.5rem)]",
} as const;

/**
 * What a collection or a recovery screen says when it has nothing to show:
 * a heading a display step above the interface, one or two lines of
 * direction in reed and its actions, left-aligned on the screen's own
 * content container (the caller's frame). On wide screens the illustration
 * sits opposite the text, leaving its leading edge aligned with the header.
 *
 * `compact` is the same statement inside something that stays on screen (a
 * search or filter with no results, a pane with nothing chosen yet, a
 * picker's empty list): its title a line of interface text in reed, no
 * illustration, a note's direction and the action that undoes the
 * emptiness, close under the control that caused it. The caller sets its
 * inset and any rule above it.
 */
export function EmptyState({
  title,
  children,
  actions,
  art,
  level = 2,
  skipTarget = false,
  alert = false,
  compact = false,
  className,
}: {
  title: ReactNode;
  /** The direction: at most two lines. */
  children?: ReactNode;
  /** The first step, as one primary and up to two quiet actions. */
  actions?: ReactNode;
  art?: { role: keyof typeof ART_WIDTH; image: ReactNode };
  /** The heading's level: 3 inside a section that has its own heading. */
  level?: 2 | 3;
  /** The heading takes focus from Skip to content (a screen with nothing else to land on). */
  skipTarget?: boolean;
  /** Announced as it appears (a failure). */
  alert?: boolean;
  /** Results or a pane, not a whole collection: no heading, no art. */
  compact?: boolean;
  className?: string;
}) {
  if (compact) {
    return (
      <div
        role={alert ? "alert" : undefined}
        className={cn("grid content-start justify-items-start gap-1 py-5", className)}
      >
        <p className="max-w-measure text-pretty text-reed text-ui">{title}</p>
        {children && <div className="max-w-empty text-pretty text-note text-reed">{children}</div>}
        {actions && <div className="mt-2 flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    );
  }
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section
      role={alert ? "alert" : undefined}
      className={cn(
        "@container grid content-start justify-items-start pt-[clamp(2rem,10dvh,6rem)] pb-10 surface-in",
        className,
      )}
    >
      <div
        className={cn(
          "grid w-full min-w-0 items-center gap-6",
          art && "@min-[44rem]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]",
        )}
      >
        {art && (
          <Frontispiece
            className={cn(
              "max-w-full justify-self-center @min-[44rem]:col-start-2 @min-[44rem]:row-start-1",
              ART_WIDTH[art.role],
            )}
          >
            {art.image}
          </Frontispiece>
        )}
        <div className="min-w-0 @min-[44rem]:col-start-1 @min-[44rem]:row-start-1">
          <Heading
            {...(skipTarget ? { "data-skip-target": "", tabIndex: -1 } : {})}
            className="max-w-measure text-balance font-display text-title-phone text-ink tracking-[-0.01em] outline-none tablet:text-title"
          >
            {title}
          </Heading>
          {children && (
            <div className="mt-2 max-w-empty text-pretty text-lead text-reed">{children}</div>
          )}
          {actions && <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      </div>
    </section>
  );
}
