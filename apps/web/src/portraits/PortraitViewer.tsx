import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { startViewTransitionSafe } from "@/app/view-transition.ts";
import { CloseIcon, NextIcon, PreviousIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LEAF_EDGE } from "./Portrait.tsx";

/**
 * The shared-element name that carries a portrait out of its place into the
 * viewer and back, and the type of that view transition (styles.css), under
 * which the portrait is the only named element.
 */
const VIEWER_TRANSITION = "portrait-viewer";

/** Where the viewer stands among several pictures, and the way to the one beside it. */
export interface ViewerSteps {
  /** From 0. */
  at: number;
  count: number;
  onStep: (by: -1 | 1) => void;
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
  finalFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  closeLabel: string;
  steps?: ViewerSteps | undefined;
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
        <DialogPrimitive.Backdrop className="fixed inset-0 z-(--z-overlay) bg-[color-mix(in_oklab,var(--canvas)_76%,transparent)] backdrop-blur-md transition-opacity duration-(--duration-arrive) ease-fade data-ending-style:opacity-0 data-starting-style:opacity-0" />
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
          className="pointer-events-none fixed inset-0 z-(--z-overlay) grid place-items-center pt-[calc(1rem+env(safe-area-inset-top))] pr-[calc(1rem+env(safe-area-inset-right))] pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] outline-none tablet:pt-[calc(2.5rem+env(safe-area-inset-top))] tablet:pr-[calc(2.5rem+env(safe-area-inset-right))] tablet:pb-[calc(2.5rem+env(safe-area-inset-bottom))] tablet:pl-[calc(2.5rem+env(safe-area-inset-left))]"
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          {open && (
            <>
              <div
                data-portrait-travel=""
                style={{ viewTransitionName: VIEWER_TRANSITION }}
                className={cn(
                  "pointer-events-auto relative isolate aspect-[2/3] w-[min(100%,calc((100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))*2/3))] overflow-hidden rounded-xl bg-surface-hover shadow-overlay tablet:w-[min(100%,calc((100dvh-5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))*2/3))]",
                  LEAF_EDGE,
                )}
              >
                {children}
              </div>
              {several !== undefined && (
                <div className="pointer-events-auto fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-1 rounded-full border border-rush bg-surface p-1 shadow-overlay">
                  <Button
                    size="icon"
                    aria-label="Previous picture"
                    disabled={several.at === 0}
                    focusableWhenDisabled
                    onClick={() => step(-1)}
                    className="rounded-full"
                  >
                    <PreviousIcon size={20} />
                  </Button>
                  <p className="flex min-w-0 gap-2 text-ink text-note">
                    <span className="truncate">{label}</span>
                    <span className="shrink-0 text-reed tabular-nums">
                      {several.at + 1} / {several.count}
                    </span>
                  </p>
                  <Button
                    size="icon"
                    aria-label="Next picture"
                    disabled={several.at === several.count - 1}
                    focusableWhenDisabled
                    onClick={() => step(1)}
                    className="rounded-full"
                  >
                    <NextIcon size={20} />
                  </Button>
                  <span role="status" className="sr-only">
                    {`${label}, ${several.at + 1} of ${several.count}`}
                  </span>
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
  /** Hears the press before the viewer opens. */
  onOpen?: () => void;
  /** The art in its place. */
  children: ReactNode;
  /** No art to open yet; an open viewer stays open, so new art can replace the old in it. */
  disabled?: boolean;
  className?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const runs = useRef(0);
  const [open, setOpen] = useState(false);

  // The name moves from the art in its place to the viewer's art and back
  // inside one view transition; a newer run keeps the name a skipped one
  // would otherwise clear. Not React's <ViewTransition share>: that pairs a
  // name leaving the tree with one entering it, and the art here stays
  // mounted, holding its place, while the viewer is open; remounting it to
  // make the pair would decode it again.
  const morph = (next: boolean) => {
    const source = trigger.current;
    if (source === null) {
      setOpen(next);
      return;
    }
    const run = ++runs.current;
    if (next) source.style.viewTransitionName = VIEWER_TRANSITION;
    const transition = startViewTransitionSafe(async () => {
      source.style.viewTransitionName = next ? "" : VIEWER_TRANSITION;
      flushSync(() => setOpen(next));
      if (!next) {
        source.focus({ preventScroll: true });
        return;
      }
      // Let a cached/revalidating portrait decode before WebKit captures the new snapshot.
      const img = document.querySelector<HTMLImageElement>(
        "[data-portrait-viewer] [data-portrait-travel] img",
      );
      if (img) {
        await Promise.race([
          img.decode().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 120)),
        ]);
      }
    }, [VIEWER_TRANSITION]);
    if (transition === null) {
      if (runs.current === run) source.style.viewTransitionName = "";
    } else {
      void transition.finished.finally(() => {
        if (runs.current === run) source.style.viewTransitionName = "";
      });
    }
  };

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
          morph(true);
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
        onClose={() => morph(false)}
        label={viewed}
        closeLabel={closeLabel}
        steps={steps}
      >
        {art}
      </ViewerDialog>
    </>
  );
}
