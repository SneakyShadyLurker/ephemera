import { type KeyboardEvent, useEffect } from "react";
import type { Studio } from "./open.ts";

export const FIGURE_GESTURES =
  "Press or drag the figure. To turn, drag the background or drag anywhere with Alt or both mouse buttons held.";

/** The mark never intercepts the hand. Its transform follows input without
 * running a React render on every move. Keyboard users aim the same ray. */
export function Touch({ studio, ready = true }: { studio: Studio | null; ready?: boolean }) {
  const tip = studio?.orbit.fingertip;
  // A streaming reply can move the chat band out of view, removing the
  // focused button without delivering blur or the matching keyup.
  useEffect(
    () => () => {
      tip?.key("Blur", false);
    },
    [tip],
  );
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    const down = event.type === "keydown";
    if (down && (event.altKey || event.ctrlKey || event.metaKey)) return;
    // Keep the aim and keyboard focus while the new scalp is being fitted.
    const waiting = !ready && (event.key === " " || event.key === "Enter");
    if (waiting || tip?.key(event.key, down, event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  return (
    <>
      <span
        aria-hidden="true"
        data-fingertip=""
        className="pointer-events-none absolute top-0 left-0 size-0 opacity-80 transition-opacity duration-(--duration-quick) data-[fingertip='']:opacity-0"
      >
        <span className="absolute size-7 -translate-1/2 rounded-full border border-white shadow-[0_0_0_1px_#0004,inset_0_0_0_1px_#0004] transition-[scale] duration-(--duration-release) [[data-fingertip=aim]_&]:size-4 [[data-fingertip=aim]_&]:bg-white/25 [[data-fingertip=press]_&]:scale-55 [[data-fingertip=press]_&]:duration-(--duration-settle) [[data-fingertip=drag]_&]:scale-75 motion-reduce:transition-none" />
      </span>
      <button
        type="button"
        aria-label="Touch figure"
        aria-disabled={!ready}
        aria-description="Aim with the arrow keys. Hold Space to press and use the arrows to drag. Shift moves in finer steps."
        className="pointer-events-none absolute inset-x-3 top-3 z-(--z-raised) mx-auto w-fit rounded-lg bg-canvas px-3 py-1.5 text-note text-ink shadow-leaf not-focus-visible:sr-only"
        onFocus={() => tip?.aim(true)}
        onBlur={() => tip?.key("Blur", false)}
        onKeyDown={key}
        onKeyUp={key}
        onClick={() => {
          if (!ready) return;
          tip?.key("Enter", true);
          tip?.key("Enter", false);
        }}
      >
        Aim with arrows · Hold Space to press
      </button>
    </>
  );
}
