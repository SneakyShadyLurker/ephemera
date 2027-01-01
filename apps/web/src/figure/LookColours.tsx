import {
  copyIris,
  describeEyes,
  EYE_SWATCHES,
  type FigureEyes,
  type FigureUserOverrides,
  HAIR_SWATCHES,
  hairPigment,
  hexToLinearRgb,
  type Iris,
  linearRgbToHex,
  type Rgb,
} from "@ephemera/core";
import { type ReactNode, useState } from "react";
import { CheckIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { RadioSegment, RadioSegments } from "@/components/ui/radio-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import { COMPACT_FIELD } from "../sheet/fields.ts";
import { type HairPigment, HairSwatch, IrisSwatch } from "./LookSwatches.tsx";

type HairColour = NonNullable<FigureUserOverrides["hairColour"]>;
type EyeColour = NonNullable<FigureUserOverrides["eyeColour"]>;

function ColourStop({
  label,
  value,
  change,
}: {
  label: string;
  value: Rgb;
  change: (value: [number, number, number]) => void;
}) {
  const hex = linearRgbToHex(value);
  const [typing, setTyping] = useState<string>();
  const input = (next: string) => {
    const rgb = hexToLinearRgb(next);
    if (rgb) change(rgb);
  };
  return (
    <div className="flex min-w-0 items-center gap-1">
      <input
        type="color"
        aria-label={label}
        className="colour-swatch"
        value={hex}
        onChange={(event) => input(event.target.value)}
      />
      <label className="grid min-w-0 flex-1 text-meta text-reed">
        <span className="pl-1.5">{label}</span>
        <input
          aria-label={`${label}, hex`}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={typing ?? hex}
          aria-invalid={typing !== undefined && !hexToLinearRgb(typing)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setTyping(event.target.value);
            input(event.target.value);
          }}
          onBlur={() => setTyping(undefined)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          className={cn(
            COMPACT_FIELD,
            "min-w-0 border-transparent bg-transparent px-1.5 font-mono text-meta text-ink uppercase hover:border-rush focus:bg-canvas aria-invalid:border-ember",
          )}
        />
      </label>
    </div>
  );
}

function Palette<T>({
  label,
  choices,
  selected,
  change,
  sample,
  colour,
  source,
  reset,
  children,
}: {
  label: "Hair" | "Iris";
  choices: readonly { name: string; value: T }[];
  selected: (value: T) => boolean;
  change: (value: T) => void;
  sample: (value: T) => ReactNode;
  colour: string;
  source: string;
  reset: (() => void) | undefined;
  children: ReactNode;
}) {
  const current = choices.find(({ value }) => selected(value));
  const [hover, setHover] = useState<string>();
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-h-10 items-center justify-between gap-2">
        <div className="grid min-w-0">
          <span className="text-meta text-reed">
            {label} colour · {source}
          </span>
          <span className="text-ui font-medium text-ink first-letter:uppercase">
            {hover ?? current?.name ?? colour}
          </span>
        </div>
        {reset && (
          <Button
            variant="quiet"
            size="text"
            aria-label={`Reset ${label.toLowerCase()} colour`}
            onClick={reset}
          >
            Reset
          </Button>
        )}
      </div>
      <ToggleGroup
        aria-label={`${label} colour presets`}
        value={current ? [current.name] : []}
        className="grid grid-cols-5 border-0 bg-transparent p-0"
        onValueChange={([name]) => {
          const choice = choices.find((c) => c.name === name);
          if (choice) change(choice.value);
        }}
      >
        {choices.map(({ name, value }) => (
          <ToggleGroupItem
            key={name}
            value={name}
            title={name}
            aria-label={`${name} ${label.toLowerCase()}`}
            className="group relative w-full rounded-md touch:w-full"
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") setHover(name);
            }}
            onPointerLeave={() => setHover(undefined)}
            onFocus={() => setHover(name)}
            onBlur={() => setHover(undefined)}
          >
            <span className="grid place-items-center transition-transform duration-(--duration-quick) ease-spring motion-safe:group-hover:scale-110">
              {sample(value)}
            </span>
            {current?.name === name && (
              <span className="absolute right-0.5 bottom-0.5 grid size-4 place-items-center rounded-full bg-ink text-canvas ring-2 ring-canvas">
                <CheckIcon size={14} />
              </span>
            )}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="grid min-w-0 grid-cols-2 gap-2">{children}</div>
    </div>
  );
}

export function HairColours({
  base,
  value,
  source,
  change,
}: {
  base: HairPigment;
  value: HairColour | null;
  source: string;
  change: (value: HairColour | null) => void;
}) {
  const hair = value ?? base;
  return (
    <Palette
      label="Hair"
      source={value ? "Edited" : source}
      choices={HAIR_SWATCHES}
      selected={(rgb) => sameColour(rgb, hair.root) && sameColour(rgb, hair.tip)}
      change={(rgb) => change({ root: [...rgb], tip: [...rgb] })}
      sample={(rgb) => <HairSwatch hair={{ root: rgb, tip: rgb }} />}
      colour={hairPigment(hair)}
      reset={value ? () => change(null) : undefined}
    >
      <ColourStop
        label="Roots"
        value={hair.root}
        change={(root) => change({ root, tip: [...hair.tip] })}
      />
      <ColourStop
        label="Tips"
        value={hair.tip}
        change={(tip) => change({ tip, root: [...hair.root] })}
      />
    </Palette>
  );
}

const sameColour = (a: Rgb, b: Rgb) => linearRgbToHex(a) === linearRgbToHex(b);
type Side = "Both" | "Left" | "Right";

export function EyeColours({
  base,
  value,
  source,
  change,
}: {
  base: FigureEyes;
  value: EyeColour | null;
  source: string;
  change: (value: EyeColour | null) => void;
}) {
  const eyes = value ?? base;
  const [selected, choose] = useState<Side>(eyes.right ? "Left" : "Both");
  // Discard can bring back a saved pair after the user joined them.
  const side = selected === "Both" && eyes.right ? "Left" : selected;
  const iris = side === "Right" && eyes.right ? eyes.right : eyes;
  const update = (next: Iris) => {
    const left = side === "Right" ? eyes : next;
    const right = side === "Left" ? (eyes.right ?? eyes) : next;
    const alike = sameColour(left.inner, right.inner) && sameColour(left.outer, right.outer);
    change({ ...copyIris(left), ...(!alike && { right: copyIris(right) }) });
  };
  return (
    <>
      <RadioSegments<Side>
        aria-label="Eye to edit"
        className="grid-cols-3"
        value={side}
        onValueChange={(next) => {
          if (next === "Both" && eyes.right) change(copyIris(iris));
          choose(next);
        }}
      >
        {(["Both", "Left", "Right"] as const).map((s) => (
          <RadioSegment key={s} value={s} className="flex justify-center gap-1.5 px-1">
            {s !== "Both" && (
              <IrisSwatch
                iris={s === "Right" && eyes.right ? eyes.right : eyes}
                className="size-4"
              />
            )}
            {s}
          </RadioSegment>
        ))}
      </RadioSegments>
      <p className="text-meta text-reed">
        {eyes.right
          ? `Choose Both to use the ${side.toLowerCase()} iris for both eyes.`
          : "Left and right are the character’s own."}
      </p>
      <Palette
        label="Iris"
        source={value ? "Edited" : source}
        choices={EYE_SWATCHES}
        selected={(rgb) => sameColour(rgb.inner, iris.inner) && sameColour(rgb.outer, iris.outer)}
        change={update}
        sample={(rgb) => <IrisSwatch iris={rgb} />}
        colour={describeEyes(copyIris(iris))}
        reset={
          value
            ? () => {
                choose(base.right ? "Left" : "Both");
                change(null);
              }
            : undefined
        }
      >
        <ColourStop
          label="Centre"
          value={iris.inner}
          change={(inner) => update({ inner, outer: iris.outer })}
        />
        <ColourStop
          label="Outer rim"
          value={iris.outer}
          change={(outer) => update({ inner: iris.inner, outer })}
        />
      </Palette>
    </>
  );
}
