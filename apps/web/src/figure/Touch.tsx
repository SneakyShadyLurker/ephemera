import { type KeyboardEvent, useEffect, useState } from "react";
import { ChevronDownIcon, UndoIcon } from "@/components/icons";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { figureControl } from "./figure-control.ts";
import type { Studio } from "./open.ts";
import type { ContactMode } from "./render/response.ts";

const TURN_HINT =
  "To turn, drag the background or drag anywhere with Alt or both mouse buttons held.";
export const FIGURE_GESTURES = `Choose Grab, Stroke or Pose, then drag the figure. ${TURN_HINT}`;

const modes = [
  { id: "grab", label: "Grab", hint: "Hold to squeeze, drag to pull or circle to twist." },
  { id: "stroke", label: "Stroke", hint: "Glide over the skin or rub back and forth." },
  {
    id: "pose",
    label: "Pose",
    hint: "Move a wrist, elbow or knee. Rest a hand on the body. Let go to hold.",
  },
] as const satisfies readonly { id: ContactMode; label: string; hint: string }[];

/** The mark never intercepts the hand. Its transform follows input without
 * running a React render on every move. Keyboard users aim the same ray. */
export function Touch({
  studio,
  ready = true,
  styling = false,
  inChat = false,
  hidden = false,
}: {
  studio: Studio | null;
  ready?: boolean;
  styling?: boolean;
  inChat?: boolean;
  hidden?: boolean;
}) {
  const tip = studio?.orbit.fingertip;
  const [mode, choose] = useState<(typeof modes)[number]>(modes[0]);
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!tip) return;
    tip.setMode(styling ? undefined : mode.id);
    return () => tip.setMode();
  }, [tip, mode, styling]);
  // A streaming reply can move the chat band out of view, removing the
  // focused button without delivering blur or the matching keyup.
  useEffect(() => {
    if (hidden) tip?.key("Blur", false);
  }, [tip, hidden]);
  if (hidden) return null;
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
      {!styling && (
        <Menu
          onOpenChange={(open) => {
            if (open) setPlaced(!!tip?.hasPose);
          }}
        >
          <MenuTrigger
            aria-label={`Touch mode, ${mode.label}`}
            title={mode.hint}
            disabled={!ready}
            className={figureControl("start", inChat, mode.id !== "grab")}
          >
            {!inChat && (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-[1.125rem]"
              >
                <path d="M8.5 13V4.5a1.6 1.6 0 0 1 3.2 0V10m0-2a1.6 1.6 0 0 1 3.2 0v2.8m0-1.6a1.6 1.6 0 0 1 3.2 0v2.6m0-.9a1.55 1.55 0 0 1 3.1 0v3.8c0 4.1-2.6 6.8-6.8 6.8h-.9c-2.8 0-4.4-1.1-6-3l-4.2-5.3c-1.3-1.8.8-3.5 2.4-2.2l2.8 2.4" />
              </svg>
            )}
            {mode.label}
            <ChevronDownIcon size={14} />
          </MenuTrigger>
          <MenuContent align="start" label="Touch mode" className="w-[17rem]">
            <MenuRadioGroup
              value={mode.id}
              onValueChange={(id) => {
                const next = modes.find((item) => item.id === id);
                if (next) choose(next);
              }}
            >
              {modes.map(({ id, label, hint }) => (
                <MenuRadioItem key={id} value={id} closeOnClick aria-label={label}>
                  <span className="block font-medium">{label}</span>
                  <span className="block text-note text-reed">{hint}</span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            {placed && (
              <MenuItem onClick={() => tip?.releasePose()}>
                <UndoIcon size={16} /> Release pose
              </MenuItem>
            )}
            <MenuSeparator />
            <p className="px-2.5 py-1.5 text-note text-reed">{TURN_HINT}</p>
          </MenuContent>
        </Menu>
      )}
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
        aria-description={`Aim with the arrow keys. Hold Space to press and use the arrows to drag. Shift moves in finer steps. ${styling ? "" : mode.hint}`}
        className="pointer-events-none absolute inset-x-3 top-16 z-(--z-raised) mx-auto w-fit rounded-lg bg-canvas px-3 py-1.5 text-note text-ink shadow-leaf not-focus-visible:sr-only"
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
