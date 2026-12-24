import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useChatCharacter } from "./character.ts";
import { photoOffer } from "./photo-offer.ts";
import { pressScene, useScenePress } from "./Scene.tsx";
import { useChat } from "./session.ts";

/**
 * Under the newest turn's words when its exchange talks about a photo: one
 * press develops that photo after the turn, as Picture this scene does the
 * moment (Scene.tsx). It arrives once, as a small print sliding out and
 * developing while one light passes along the edge, then rests; swiping to
 * another reply that has a photo too keeps it in place.
 */
export function PhotoOffer({ enter, className }: { enter: boolean; className?: string }) {
  const photo = useChat(photoOffer);
  const { offered, disabled, describedBy } = useScenePress();
  // A picture is always of the chat's character: a chat without one has none to offer.
  const character = useChatCharacter();
  if (photo === null || !offered || character === undefined) return null;
  return (
    <PhotoButton
      kind={photo.kind}
      enter={enter}
      className={className}
      disabled={disabled}
      describedBy={describedBy}
      // A keyboard press has no pointer detail; the new plate then takes the focus over.
      onPress={(keyboard) => pressScene({ photo }, keyboard)}
    />
  );
}

function PhotoButton({
  kind,
  enter,
  className,
  disabled,
  describedBy,
  onPress,
}: {
  kind: "selfie" | "photo";
  enter: boolean;
  className: string | undefined;
  disabled: boolean;
  describedBy: string | undefined;
  onPress: (keyboard: boolean) => void;
}) {
  // Its entrance belongs to its arrival: returning to the chat finds it at rest.
  const [arriving] = useState(enter);
  return (
    <div
      data-photo-offer=""
      data-arriving={arriving ? "" : undefined}
      className={cn("photo-offer font-sans", arriving && "arrive", className)}
    >
      <Button
        variant="outline"
        aria-describedby={describedBy}
        disabled={disabled}
        focusableWhenDisabled
        onClick={(event) => onPress(event.detail === 0)}
        className="h-11 gap-3 pr-4 pl-3"
      >
        <PrintMark />
        Develop this {kind}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
        >
          {arriving && <span className="lamplight-edge" />}
        </span>
      </Button>
    </div>
  );
}

/** An instant print: the figure of the scene icon on a plate with the wide foot such prints have. */
function PrintMark() {
  return (
    <svg
      viewBox="0 0 24 30"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-print=""
      className="h-7.5 w-6"
    >
      <rect x="1.5" y="1.5" width="21" height="27" rx="2.5" className="fill-surface" />
      <path d="M5 5h14v16H5z" data-print-paper="" stroke="none" />
      <g data-print-image="">
        <circle cx="12" cy="11" r="2.5" />
        <path d="M5 19.5c2-2.6 4.3-3.9 7-3.9s5 1.3 7 3.9" />
      </g>
    </svg>
  );
}
