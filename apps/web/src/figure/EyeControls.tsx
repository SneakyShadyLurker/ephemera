import { useEffect, useState } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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

/** Transient direction for this sitting, separate from a person's anatomy.
 * Reapply it when a new fit replaces the rig under the same name. */
export function EyeControls({
  studio,
  sitters,
  ready,
  hidden,
}: {
  studio: Studio | null;
  sitters: readonly Sitter[];
  ready: boolean;
  hidden: boolean;
}) {
  const [chosen, choose] = useState<string>();
  const [moods, setMoods] = useState<Map<string, EyeExpression>>(() => new Map());
  const person = sitters.find(({ id }) => id === chosen) ?? sitters[0];
  useEffect(() => {
    if (ready) for (const { id } of sitters) studio?.express(id, moods.get(id) ?? "natural");
  }, [ready, studio, sitters, moods]);
  if (!person || hidden) return null;
  const { id } = person;
  const mood = moods.get(id) ?? "natural";
  const label = expressions.find(([value]) => value === mood)?.[1] ?? "Natural";
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Eyes, ${label}`}
        disabled={!ready}
        className={cn(
          buttonVariants({ variant: "quiet", size: "text" }),
          "absolute top-3 right-3 z-(--z-raised) rounded-lg border-rush bg-canvas/95 px-2.5 text-ink shadow-leaf data-popup-open:bg-surface-selected",
        )}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="size-4"
        >
          <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" />
          <circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" />
        </svg>
        {mood === "natural" ? "Eyes" : label}
        <ChevronDownIcon size={14} />
      </PopoverTrigger>
      <PopoverContent title="Eye expression" align="end" className="w-60 gap-2 p-2">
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
          }}
        >
          {expressions.map(([value, name]) => (
            <ToggleGroupItem
              key={value}
              value={value}
              labelled
              className="justify-center first:col-span-2"
            >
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
              onClick={() => studio?.express(id, mood, side)}
            >
              Wink {side}
            </Button>
          ))}
        </div>
        <p className="px-1 pb-0.5 text-note text-reed">Only for this sitting</p>
      </PopoverContent>
    </Popover>
  );
}
