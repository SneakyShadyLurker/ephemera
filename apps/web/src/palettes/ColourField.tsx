import type { ContrastShortfall, PaletteRole } from "@ephemera/core";
import { useId, useState } from "react";
import { CautionIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { COMPACT_FIELD, FIELD_LABEL } from "../sheet/fields.ts";
import { followAgain, setColour } from "./draft.ts";
import { ROLE_LABELS } from "./roles.ts";

const HEX = /^#?([0-9a-f]{6})$/i;

/** Why a role misses its floor, in words, naming the ground it is hard to read on. */
export function shortfallText({ ground, ratio, floor }: ContrastShortfall): string {
  const on = ground.wash ? `its wash on ${ROLE_LABELS[ground.role]}` : ROLE_LABELS[ground.role];
  return `Hard to read on ${on}: ${ratio.toFixed(1)}:1, aim for ${floor}:1.`;
}

/**
 * One colour of the palette being edited: a round swatch opening the
 * system colour picker, and its hex, which may be typed. A colour that
 * follows a key colour says so; one set by hand can follow again. A colour
 * under its contrast floor says so beneath it, as advice: it saves anyway.
 */
export function ColourField({
  id,
  role,
  value,
  shortfall,
  follows,
}: {
  id: string;
  role: PaletteRole;
  value: string;
  shortfall: ContrastShortfall | undefined;
  /** For a role under All colours: the key colour it follows, and whether it is set by hand. */
  follows?: { key: string; handSet: boolean };
}) {
  const hexId = useId();
  const noteId = useId();
  const statusId = useId();
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  const [malformed, setMalformed] = useState(false);
  // A colour changed elsewhere (a key colour, Start over, the scheme) replaces the typed text.
  if (value !== shown) {
    setShown(value);
    setText(value);
    setMalformed(false);
  }
  const label = ROLE_LABELS[role];
  const described = [shortfall && noteId, malformed && `${noteId}-hex`, follows && statusId]
    .filter(Boolean)
    .join(" ");

  return (
    <div id={id} className="grid min-w-0 gap-1 scroll-mt-24">
      <div className="flex min-w-0 items-center gap-3">
        <input
          type="color"
          value={value}
          aria-label={label}
          aria-describedby={described || undefined}
          onChange={(event) => setColour(role, event.target.value.toLowerCase())}
          className="colour-swatch"
        />
        <label htmlFor={hexId} className={cn(FIELD_LABEL, "min-w-0 flex-1 wrap-break-word")}>
          {label}
        </label>
        <input
          id={hexId}
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          aria-label={`${label}, hex`}
          aria-invalid={malformed || undefined}
          onChange={(event) => {
            const typed = event.target.value;
            setText(typed);
            const match = HEX.exec(typed.trim());
            if (match?.[1] !== undefined) {
              setMalformed(false);
              setColour(role, `#${match[1].toLowerCase()}`);
            }
          }}
          onBlur={() => setMalformed(!HEX.test(text.trim()))}
          className={cn(
            COMPACT_FIELD,
            // Open on the row at rest, so a list of colours stays quiet; an edge under the pointer.
            "w-[5.75rem] shrink-0 border-transparent bg-transparent font-mono text-meta uppercase hover:border-rush focus:bg-canvas touch:w-28 touch:text-lead",
            malformed && "border-ember",
          )}
        />
      </div>
      {follows && (
        <span
          id={statusId}
          className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-11 text-meta text-reed touch:pl-14"
        >
          {follows.handSet ? (
            <>
              <span>Set by you</span>
              <Button
                variant="link"
                size="inline"
                onClick={() => followAgain(role)}
                className="text-left text-meta whitespace-normal touch:min-h-11 touch:after:inset-0"
              >
                Follow {follows.key} again
              </Button>
            </>
          ) : (
            `Follows ${follows.key}`
          )}
        </span>
      )}
      {malformed && (
        <p id={`${noteId}-hex`} className="pl-11 text-meta text-ember touch:pl-14">
          Use six hex digits, like #3a2f28. The colour stays as it was until then.
        </p>
      )}
      {shortfall && (
        <p id={noteId} className="flex items-start gap-1.5 pl-11 text-meta text-ember touch:pl-14">
          <CautionIcon size={16} className="mt-px shrink-0" />
          {shortfallText(shortfall)}
        </p>
      )}
    </div>
  );
}
