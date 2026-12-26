import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { type ReactNode, useRef, useState } from "react";
import { CloseIcon, NextIcon, PreviousIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LEAF_EDGE } from "./Portrait.tsx";
import { travel, VIEWER_TRANSITION } from "./travel.ts";

/** Where the viewer stands among several pictures, and the way to the one beside it. */
export interface ViewerSteps {
  /** From 0. */
  at: number;
  count: number;
  onStep: (by: -1 | 1) => void;
}

/** The way to the picture before or after; at an end it keeps its place, and focus. */
export function StepButton({
  by,
  steps,
  onStep,
}: {
  by: -1 | 1;
  steps: Pick<ViewerSteps, "at" | "count">;
  onStep: (by: -1 | 1) => void;
}) {
  const Icon = by === -1 ? PreviousIcon : NextIcon;
  return (
    <Button
      size="icon"
      aria-label={by === -1 ? "Previous picture" : "Next picture"}
      disabled={by === -1 ? steps.at === 0 : steps.at === steps.count - 1}
      focusableWhenDisabled
      onClick={() => onStep(by)}
      className="rounded-full"
    >
      <Icon size={20} />
    </Button>
  );
}

/**
 * The viewer itself: one picture in the middle of the screen over a veiled
 * canvas, with Close, and with `steps` the way through several by its
 * buttons or the arrow keys. `finalFocus` is where focus goes for a viewer
 * no picture in its place opened.
 */
export function ViewerDialog({
  open,
  onClose,
  label,
  closeLabel,
  steps,
  note,
  finalFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  closeLabel: string;
  steps?: ViewerSteps | undefined;
  /** After the picture's name: where else it is, or that it is nowhere else. */
  note?: ReactNode;
  finalFocus?: DialogPrimitive.Popup.Props["finalFocus"];
  children: ReactNode;
}) {
  const several = steps !== undefined && steps.count > 1 ? steps : undefined;
  const step = (by: -1 | 1) => {
    if (several === undefined) return;
    const next = several.at + by;
    if (next >= 0 && next < several.count) several.onStep(by);
  };
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-slot="viewer-scrim"
          className="fixed inset-0 z-(--z-overlay) bg-[color-mix(in_oklab,var(--canvas)_76%,transparent)] backdrop-blur-md transition-opacity duration-(--duration-arrive) ease-fade data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        {/* Clicks pass through the popup's empty space to the backdrop, which closes the viewer. */}
        <DialogPrimitive.Popup
          render={(props, state) => <div {...props} inert={!state.open} />}
          data-portrait-viewer=""
          finalFocus={finalFocus}
          onKeyDown={(event) => {
            const by = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
            if (by === 0 || several === undefined) return;
            event.preventDefault();
            step(by);
          }}
          className="pointer-events-none fixed inset-0 z-(--z-overlay) grid place-items-center pt-[calc(1rem+env(safe-area-inset-top))] pr-[calc(1rem+env(safe-area-inset-right))] pb-[calc(1rem+var(--safe-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] outline-none tablet:pt-[calc(2.5rem+env(safe-area-inset-top))] tablet:pr-[calc(2.5rem+env(safe-area-inset-right))] tablet:pb-[calc(2.5rem+var(--safe-bottom))] tablet:pl-[calc(2.5rem+env(safe-area-inset-left))]"
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          {open && (
            <>
              <div
                data-portrait-travel=""
                style={{ viewTransitionName: VIEWER_TRANSITION }}
                className={cn(
                  "pointer-events-auto relative isolate aspect-[2/3] w-[min(100%,calc((100dvh-2rem-env(safe-area-inset-top)-var(--safe-bottom))*2/3))] overflow-hidden rounded-xl bg-surface-hover shadow-overlay tablet:w-[min(100%,calc((100dvh-5rem-env(safe-area-inset-top)-var(--safe-bottom))*2/3))]",
                  LEAF_EDGE,
                )}
              >
                {children}
              </div>
              {(several !== undefined || note !== undefined) && (
                <div className="pointer-events-auto fixed bottom-[calc(1rem+var(--safe-bottom))] left-1/2 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-1 rounded-full border border-rush bg-surface p-1 shadow-overlay">
                  {several === undefined ? (
                    <p className="min-w-0 truncate pl-3 text-ink text-note">{label}</p>
                  ) : (
                    <>
                      <StepButton by={-1} steps={several} onStep={step} />
                      <p className="flex min-w-0 gap-2 text-ink text-note">
                        <span className="truncate">{label}</span>
                        <span className="shrink-0 text-reed tabular-nums">
                          {several.at + 1} / {several.count}
                        </span>
                      </p>
                      <StepButton by={1} steps={several} onStep={step} />
                      <span role="status" className="sr-only">
                        {`${label}, ${several.at + 1} of ${several.count}`}
                      </span>
                    </>
                  )}
                  {note}
                </div>
              )}
              <DialogPrimitive.Close
                aria-label={closeLabel}
                className={cn(
                  buttonVariants({ variant: "outline", size: "icon" }),
                  "pointer-events-auto fixed top-[calc(1rem+env(safe-area-inset-top))] right-[calc(1rem+env(safe-area-inset-right))] rounded-full bg-surface shadow-overlay transition-[opacity,scale,background-color] delay-(--duration-quick) duration-[var(--duration-arrive),var(--duration-arrive),var(--duration-tint-arrive)] ease-spring starting:scale-90 starting:opacity-0 motion-reduce:delay-0 motion-reduce:starting:scale-100",
                )}
              >
                <CloseIcon size={20} />
              </DialogPrimitive.Close>
            </>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * A portrait that opens larger on request: the art grows out of its place
 * into the middle of the screen over a veiled canvas, and Close, Escape or a
 * click beside the art lays it back where it came from. While it is open its
 * place stays empty, so the art reads as lifted out rather than copied.
 */
export function PortraitViewer({
  label,
  closeLabel = "Close the portrait",
  art,
  viewed = label,
  steps,
  note,
  onOpen,
  children,
  disabled = false,
  className,
}: {
  /** Names the art: the trigger reads "show larger" after it, the viewer takes it as its title. */
  label: string;
  /** Names the way back for art that is no portrait. */
  closeLabel?: string;
  /** The art at full size, drawn while the viewer is open. */
  art: ReactNode;
  /** Names the art the viewer shows, where it can step to another. */
  viewed?: string;
  steps?: ViewerSteps | undefined;
  note?: ReactNode;
  /** Hears the press before the viewer opens. */
  onOpen?: () => void;
  /** The art in its place. */
  children: ReactNode;
  /** No art to open yet; an open viewer stays open, so new art can replace the old in it. */
  disabled?: boolean;
  className?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const show = (next: boolean) => travel(trigger.current, next, () => setOpen(next));

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={`${label}: show larger`}
        aria-haspopup="dialog"
        data-portrait-travel=""
        disabled={disabled}
        onClick={() => {
          onOpen?.();
          show(true);
        }}
        className={cn(
          "block cursor-zoom-in rounded-lg outline-offset-4 transition-[filter] duration-(--duration-tint-quick) ease-fade enabled:hover:brightness-[1.04] disabled:cursor-default",
          open && "invisible",
          className,
        )}
      >
        {children}
      </button>
      <ViewerDialog
        open={open}
        onClose={() => show(false)}
        label={viewed}
        closeLabel={closeLabel}
        steps={steps}
        note={note}
      >
        {art}
      </ViewerDialog>
    </>
  );
}
