import { Collapsible } from "@base-ui/react/collapsible";
import type { ReactNode } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

/*
 * Expansion has one owner: a native `<details className="disclosure">`
 * where a summary can be the control, and otherwise a Base UI Collapsible
 * whose panel carries `unfold` (styles.css), so height and opacity ease
 * the same way everywhere.
 */

/**
 * The chevron of a disclosure's control (styles.css `disclosure-chevron`):
 * it turns as its `<details>`, its Collapsible trigger or its expanded
 * button opens, on the spring, and at once under reduced motion. It points
 * down and turns up; a caller may set `--chevron-closed` and
 * `--chevron-open` for other angles.
 */
export function DisclosureChevron({ className }: { className?: string }) {
  return <ChevronDownIcon size={16} className={cn("disclosure-chevron shrink-0", className)} />;
}

/**
 * A native disclosure's summary set as a quiet line (a count that opens its
 * list, a note that opens its detail): reed, ink under the pointer, its
 * target at least 24px tall on fine pointers and 44px on touch however
 * short its line. The caller adds what differs: its gap, its type, a
 * wrapped line's alignment.
 */
export const SUMMARY_LINE =
  "flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-md text-note text-reed transition-colors duration-(--duration-tint) ease-fade hover:text-ink touch:min-h-11 [&::-webkit-details-marker]:hidden";

/**
 * Its children while `show`, growing in from no height and folding away
 * again; a fade only under reduced motion. For what a state reveals rather
 * than a trigger beside it; a control that toggles it says so with
 * `aria-expanded` and `aria-controls={id}`. What folds away is inert at
 * once; `keepMounted` keeps the closed content in the document, hidden.
 */
export function Unfold({
  show,
  id,
  className,
  keepMounted = false,
  children,
}: {
  show: boolean;
  id?: string;
  className?: string;
  keepMounted?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible.Root open={show}>
      <Collapsible.Panel
        id={id}
        keepMounted={keepMounted}
        // Closing, or kept closed, it is out of reach and out of the accessibility tree at once.
        inert={!show}
        aria-hidden={show ? undefined : true}
        className={cn("unfold", className)}
      >
        {children}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** A disclosure row's trigger: its tint on hover and its ring on focus, inside the panel's clip. */
const ROW_TRIGGER = "-mx-2 rounded-md px-2 text-left row touch:min-h-14";

/**
 * A bordered disclosure row with a label, a summary answer and a collapsible
 * body (lorebook entry questions, Events on the library). Closed panels stay
 * mounted and inert, out of the tab order. A `compact` row is as wide as its
 * words with the chevron beside the label.
 */
export function SettingsRow({
  label,
  answer,
  open,
  onOpenChange,
  compact = false,
  children,
}: {
  label: string;
  answer: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible.Root open={open} onOpenChange={onOpenChange} className="border-rush border-t">
      {compact ? (
        <Collapsible.Trigger
          className={cn(ROW_TRIGGER, "flex min-h-11 w-fit max-w-full items-center gap-2 py-2.5")}
        >
          <span className="font-medium text-ink text-ui">
            {label}
            <span className="name-only">:</span>
          </span>{" "}
          <DisclosureChevron className="text-reed" />
          <span className="min-w-0 text-pretty text-note text-reed">{answer}</span>
        </Collapsible.Trigger>
      ) : (
        <Collapsible.Trigger
          className={cn(
            ROW_TRIGGER,
            "grid min-h-12 w-[calc(100%+1rem)] grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-3",
          )}
        >
          <span className="grid min-w-0 gap-0.5 @xl:grid-cols-[10.5rem_minmax(0,1fr)] @xl:items-baseline @xl:gap-x-4">
            <span className="font-medium text-ink text-ui">
              {label}
              <span className="name-only">:</span>
            </span>{" "}
            <span className="text-pretty text-note text-reed">{answer}</span>
          </span>
          <DisclosureChevron className="mt-0.5 text-reed" />
        </Collapsible.Trigger>
      )}
      <Collapsible.Panel keepMounted inert={!open} className="-mx-1.5 unfold">
        {/* The inset keeps focus rings inside the clipped panel. */}
        <div className="grid gap-4 px-1.5 pt-1 pb-6">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
