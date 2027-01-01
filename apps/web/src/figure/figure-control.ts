import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

/** Keep both controls inside the visible chat band as the story scrolls. */
export function figureControl(side: "start" | "end", inChat: boolean, active: boolean) {
  return cn(
    buttonVariants({ variant: "quiet", size: "text" }),
    "absolute top-3 z-(--z-raised) rounded-lg border-rush bg-canvas/95 px-2.5 text-ink shadow-leaf data-popup-open:bg-surface-selected",
    inChat && "opacity-(--bar) transition-opacity duration-(--duration-arrive)",
    inChat
      ? side === "start"
        ? "inset-s-[calc(0.75rem+var(--bar-start,0rem))]"
        : "inset-e-[calc(0.75rem+var(--bar-end,0rem))] size-9 px-0 touch:size-11"
      : side === "start"
        ? "left-3"
        : "right-3",
    active && "border-dusk-line text-dusk",
  );
}
