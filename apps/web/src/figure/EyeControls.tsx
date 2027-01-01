import { useEffect, useRef, useState } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { ChevronDownIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import type { EyeExpression } from "./body/eyes.ts";
import type { Sitter } from "./match.ts";
import type { Studio } from "./open.ts";

const expressions = [
  ["natural", "Natural"],
  ["squint", "Squint"],
  ["wide", "Wide"],
  ["watery", "Watery"],
  ["cry", "Crying"],
] as const;

function EyeGlyph({ mood }: { mood: EyeExpression }) {
  const opening = mood === "squint" ? 5 : mood === "wide" ? 15 : 11;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 32 28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5 shrink-0"
    >
      <path d={`M2 13Q16 ${13 - opening} 30 13Q16 ${13 + opening} 2 13Z`} />
      <ellipse
        cx="16"
        cy="13"
        rx="4"
        ry={Math.min(4, opening * 0.46)}
        fill="currentColor"
        stroke="none"
      />
      <circle cx="17.5" cy="12" r="1" fill="var(--canvas)" stroke="none" />
      {(mood === "cry" || mood === "watery") && (
        <path d="M7 16Q16 23 25 16" className="text-dusk" />
      )}
      {mood === "cry" && (
        <path d="M24 18q-5 7 0 7t0-7Z" fill="currentColor" stroke="none" className="text-dusk" />
      )}
    </svg>
  );
}

/** Transient direction for this sitting, separate from a person's anatomy.
 * Reapply it when a new fit replaces the rig under the same name. */
export function EyeControls({
  studio,
  sitters,
  ready,
  hidden,
  inChat = false,
}: {
  studio: Studio | null;
  sitters: readonly Sitter[];
  ready: boolean;
  hidden: boolean;
  inChat?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const compact = useFormFactor() !== "desktop" || inChat;
  const wink = useRef<"left" | "right" | undefined>(undefined);
  const [chosen, choose] = useState<string>();
  const [moods, setMoods] = useState<Map<string, EyeExpression>>(() => new Map());
  const person = sitters.find(({ id }) => id === chosen) ?? sitters[0];
  useEffect(() => {
    if (ready) for (const { id } of sitters) studio?.express(id, moods.get(id) ?? "natural");
  }, [ready, studio, sitters, moods]);
  // A chat band can scroll away while the menu closes. Preserve the
  // expression for this sitting, but never replay the menu or a wink.
  useEffect(() => {
    if (hidden || !person) {
      wink.current = undefined;
      setOpen(false);
    }
  }, [hidden, person]);
  if (!person || hidden) return null;
  const { id } = person;
  const mood = moods.get(id) ?? "natural";
  const label = expressions.find(([value]) => value === mood)?.[1] ?? "Natural";
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(opened) => {
        // The popover can cover the face on a phone. Wait until it is gone
        // before starting a gesture that only lasts a fraction of a second.
        if (!opened && wink.current) {
          studio?.express(id, mood, wink.current);
          wink.current = undefined;
        }
      }}
    >
      <PopoverTrigger
        aria-label={`Eyes, ${label}`}
        disabled={!ready}
        title={inChat ? `Eye expression · ${label}` : undefined}
        className={cn(
          buttonVariants({ variant: "quiet", size: "text" }),
          "absolute top-3 z-(--z-raised) rounded-lg border-rush bg-canvas/95 px-2.5 text-ink shadow-leaf data-popup-open:bg-surface-selected",
          inChat
            ? "inset-e-[calc(0.75rem+var(--bar-end,0rem))] size-9 px-0 opacity-(--bar) transition-opacity duration-(--duration-arrive) touch:size-11"
            : "right-3",
          mood !== "natural" && "border-dusk-line text-dusk",
        )}
      >
        <EyeGlyph mood={mood} />
        {!inChat && (
          <>
            {mood === "natural" ? "Eyes" : label}
            <ChevronDownIcon size={14} />
          </>
        )}
      </PopoverTrigger>
      <PopoverContent align={compact ? "end" : "start"} className="w-[17rem] gap-2 p-2.5">
        <PopoverTitle className="px-1 text-ui font-medium text-ink">Eye expression</PopoverTitle>
        {sitters.length > 1 && (
          <Select<string>
            value={id}
            onValueChange={(v) => {
              if (v) choose(v);
            }}
          >
            <SelectTrigger aria-label="Expression for" placeholder="Choose a person">
              <span className="truncate">{person.name}</span>
            </SelectTrigger>
            <SelectContent label="Expression for">
              {sitters.map((sitter) => (
                <SelectItem key={sitter.id} value={sitter.id}>
                  {sitter.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <ToggleGroup
          aria-label="Eye expression"
          className="grid grid-cols-2"
          value={[mood]}
          onValueChange={([next]) => {
            const value = expressions.find(([key]) => key === next)?.[0] ?? "natural";
            setMoods((prev) => new Map(prev).set(id, value));
            if (compact) setOpen(false);
          }}
        >
          {expressions.map(([value, name]) => (
            <ToggleGroupItem
              key={value}
              value={value}
              labelled
              className="justify-center px-1 first:col-span-2"
            >
              <EyeGlyph mood={value} />
              {name}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="grid grid-cols-2 gap-1">
          {(["left", "right"] as const).map((side) => (
            <Button
              key={side}
              size="text"
              variant="outline"
              onClick={() => {
                if (!compact) studio?.express(id, mood, side);
                else {
                  wink.current = side;
                  setOpen(false);
                }
              }}
            >
              Wink {side}
            </Button>
          ))}
        </div>
        <p className="px-1 pb-0.5 text-meta text-reed">
          {inChat ? "Only while this figure is open" : "Only for this sitting"}
        </p>
      </PopoverContent>
    </Popover>
  );
}
