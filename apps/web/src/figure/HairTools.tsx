import {
  compactDressing,
  DRESSING_LIMITS,
  type FigureHair,
  type FigureUserOverrides,
  HAIR_TOOLS,
  type HairCondition,
  type HairDressing,
  type HairStroke,
} from "@ephemera/core";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, CloseIcon, SettingsIcon, UndoIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { canPart, fibreOf } from "./body/fibre.ts";
import { clamp } from "./body/model.ts";
import { PIN_LENGTH } from "./body/recipes.ts";
import { moveTie, tieOf } from "./body/ties.ts";
import type { Studio } from "./open.ts";
import type { FigurePerson } from "./people.ts";

interface Styling {
  dressing: HairDressing;
  hairCondition: HairCondition | "From card";
}

/** Only the editor knows how to merge into the outstanding anatomy draft.
 * The stage keeps its own history so Cancel can restore the entry draft. */
export interface HairSession {
  person: FigurePerson;
  trigger: HTMLElement;
  initial: Styling;
  patch: (edits: Styling) => FigureUserOverrides | null;
  stage: (edits: Styling) => void;
}

export interface DressingRoom {
  session: HairSession;
  preview: (edits: Styling) => void;
  close: (keep?: Styling) => void;
}

type Tool = HairStroke["tool"];
const tools: Record<Tool, [string, string, string]> = {
  brush: [
    "Brush",
    "Drag a lock to guide its fall.",
    "M5 10 12 3a4 4 0 0 1 6 6l-7 7-6-6Zm3 3-6 7 2 2 7-6M11 7l1 1m2-4 1 1m-1 5 1 1m2-4 1 1",
  ],
  comb: [
    "Comb",
    "Draw through a lock to smooth its curl.",
    "M3 7a2 2 0 0 1 2-2h15a1 1 0 0 1 1 1v3H3Zm0 2v10m3-10v9m3-9v9m3-9v9m3-9v9m3-9v9m3-9v10",
  ],
  curl: [
    "Curl",
    "Tap a lock to give it more curl.",
    "M5 3c5 0 12 2 12 6s-10 5-10 1c0-3 10-1 10 4s-9 5-9 2c0-2 7-1 8 5",
  ],
  cut: [
    "Trim",
    "Tap a lock to shorten it by the selected amount.",
    "M9 15 21 3M9 9l12 12M9 6.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm0 11a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  ],
  pin: [
    "Pin",
    "Drag a lock to clip it against the head.",
    "M4 17 16 4a3 3 0 1 1 4 4L7 21m0-4 3-3 2-1 2-3 3-2",
  ],
  tie: [
    "Tie",
    "Drag a section to gather it into a small tail.",
    "M4 10Q12-4 20 10M5 9q7 5 14 0m-14 3Q12 26 19 12M4 13q8-5 16 0M12 5v3m0 7v5",
  ],
  release: [
    "Release",
    "Pull a lock free of its tie or clip.",
    "M4 4c0 8 6 6 6 16M10 4c-1 8 5 8 4 16M16 4c-1 4 1 6 5 8m-5 0h5V7",
  ],
  mist: [
    "Mist",
    "Tap a section to dampen and group its strands.",
    "M7 6s-4 6-4 9a4 4 0 0 0 8 0c0-3-4-9-4-9Zm10-3s-3 4-3 6a3 3 0 0 0 6 0c0-2-3-6-3-6Zm0 13v.2m3 3v.2M14 21v.2",
  ],
};
const sections: Record<string, HairStroke["root"]> = {
  Crown: [0, 99, 0],
  Front: [0, 68, 80],
  "Left temple": [66, 35, 53],
  "Right temple": [-66, 35, 53],
  Back: [0, 47, -78],
  Nape: [0, -58, -61],
};

/** Give immediate feedback to a slider without rebuilding the groom
 * until the drag ends. Keyboard steps commit individually. */
function Setting({
  label,
  value,
  min,
  max,
  unit,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  change: (n: number) => void;
}) {
  const [preview, show] = useState<number>();
  const number = preview ?? value;
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-note">
        <span>{label}</span>
        <span className="text-reed tabular-nums">
          {number}
          {unit}
        </span>
      </div>
      <Slider
        thumbLabel={label}
        min={min}
        max={max}
        step={1}
        value={number}
        centered={min === -max}
        onValueChange={(n) => show(n)}
        onValueCommitted={(n) => {
          show(undefined);
          if (n !== value) change(n);
        }}
      />
    </div>
  );
}

/** Show the effective material, but submit only the user's own changes. */
export function FibreSettings({
  hair,
  dressing,
  change,
}: {
  hair: FigureHair;
  dressing: HairDressing;
  change: (next: HairDressing) => void;
}) {
  const { diameter, oil, staticCharge } = fibreOf(hair);
  return (
    <>
      <Setting
        label="Fibre diameter"
        value={Math.round(diameter)}
        unit=" µm"
        {...DRESSING_LIMITS.diameter}
        change={(n) => change({ ...dressing, diameter: n })}
      />
      <Setting
        label="Surface oil"
        value={Math.round(oil * 100)}
        unit="%"
        min={0}
        max={100}
        change={(n) => change({ ...dressing, oil: n / 100 })}
      />
      <Setting
        label="Static charge"
        value={Math.round(staticCharge * 100)}
        unit="%"
        min={0}
        max={100}
        change={(n) => change({ ...dressing, charge: n / 100 })}
      />
    </>
  );
}

const trigger = buttonVariants({
  variant: "quiet",
  size: "text",
  className:
    "gap-1.5 px-2 data-popup-open:bg-surface-selected touch:min-w-11 @max-[22rem]/controls:gap-0.5 @max-[22rem]/controls:px-1.5",
});
export function HairTools({
  studio,
  room,
  ready,
  hair,
  reduced,
}: {
  studio: Studio;
  room: DressingRoom;
  ready: boolean;
  hair: FigureHair;
  reduced: boolean;
}) {
  const { session, close } = room;
  const { id } = session.person;
  const [tool, select] = useState<Tool>("brush");
  const [settings, setSettings] = useState(false);
  const [placement, place] = useState<"part" | "tie">();
  const [radius, setRadius] = useState(22);
  const [strength, setStrength] = useState(60);
  const [area, setArea] = useState("Crown");
  const [history, setHistory] = useState({
    past: [] as Styling[],
    present: session.initial,
    future: [] as Styling[],
  });
  const { past, present, future } = history;
  const { dressing } = present;
  const { strokes = [] } = dressing;
  const full = strokes.length >= DRESSING_LIMITS.strokes;
  const tied = hair.tie === "ponytail" || hair.tie === "twintails" || hair.tie === "bun";
  const tie = tieOf(hair, 1);
  const tooShort = (tool: Tool) => (tool === "pin" || tool === "tie") && hair.length <= PIN_LENGTH;
  const first = useRef<HTMLFieldSetElement>(null);
  const framed = useRef(false);
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!ready || framed.current) return;
    framed.current = true;
    studio.look("face", !reduced);
  }, [ready, reduced, studio]);

  function record(next: typeof history) {
    setHistory(next);
    room.preview(next.present);
  }
  function change(next: HairDressing, hairCondition?: Styling["hairCondition"]) {
    record({
      past: [...past.slice(-63), present],
      present: {
        dressing: compactDressing(next),
        hairCondition: hairCondition ?? present.hairCondition,
      },
      future: [],
    });
  }
  function stroke(root: HairStroke["root"], pull: HairStroke["pull"]) {
    if (!ready) return;
    const tap = Math.hypot(...pull) < 3;
    if (placement) {
      place(undefined);
      if (placement === "part") {
        change({
          ...dressing,
          part: clamp(root[0] + (tap ? 0 : pull[0]), -DRESSING_LIMITS.part, DRESSING_LIMITS.part),
        });
      } else {
        change({ ...dressing, ...moveTie(hair, root, tap ? undefined : pull) });
      }
      return;
    }
    if (full) return;
    const direction: HairStroke["pull"] = tap
      ? [Math.sign(root[0]) * 15, root[1] > 45 ? -10 : -25, -40]
      : pull;
    change({
      ...dressing,
      strokes: [...strokes, { tool, radius, strength: strength / 100, root, pull: direction }],
    });
  }
  const draw = useEffectEvent(stroke);
  useLayoutEffect(() => {
    if (!ready) return;
    return studio.styleHair({ id, stroke: (root, pull) => draw(root, pull) });
  }, [studio, id, ready]);
  const undo = () => {
    const last = past.at(-1);
    if (last) record({ past: past.slice(0, -1), present: last, future: [present, ...future] });
  };
  const redo = () => {
    const next = future[0];
    if (next) record({ past: [...past, present], present: next, future: future.slice(1) });
  };

  return (
    <fieldset
      ref={first}
      tabIndex={-1}
      aria-label="Style hair"
      className="pointer-events-auto mx-auto grid w-full max-w-[46rem] gap-1 rounded-xl border border-rush bg-canvas/95 p-1.5 text-ink shadow-overlay outline-none"
    >
      <div className="flex flex-wrap items-center gap-x-0.5">
        {placement ? (
          <Button size="text" variant="quiet" onClick={() => place(undefined)}>
            {placement === "part" ? "Part" : "Tie"}
            <CloseIcon size={14} />
            <span className="sr-only">Cancel placement</span>
          </Button>
        ) : (
          <Popover>
            <PopoverTrigger
              className={trigger}
              aria-label={`${tools[tool][0]} · ${radius} mm, tool size and strength`}
            >
              <span className="@max-[25rem]/controls:sr-only">{tools[tool][0]} · </span>
              <span className="tabular-nums">{radius} mm</span>
              <ChevronDownIcon size={14} />
            </PopoverTrigger>
            <PopoverContent title="Tool size and strength" side="top" className="gap-1 p-3">
              <Setting
                label="Section radius"
                value={radius}
                unit=" mm"
                {...DRESSING_LIMITS.radius}
                change={setRadius}
              />
              <Setting
                label="Strength"
                value={strength}
                unit="%"
                min={15}
                max={100}
                change={setStrength}
              />
              <div className="grid gap-2 border-rush border-t pt-3">
                <Select<string>
                  value={area}
                  onValueChange={(value) => {
                    if (value) setArea(value);
                  }}
                >
                  <SelectTrigger aria-label="Hair section" placeholder="Choose a section" />
                  <SelectContent label="Hair section">
                    {Object.keys(sections).map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  disabled={!ready || full}
                  focusableWhenDisabled
                  onClick={() => {
                    const root = sections[area];
                    if (root) studio.styleSection(root);
                  }}
                >
                  {tools[tool][0]} section
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}
        <Popover open={settings} onOpenChange={setSettings}>
          <PopoverTrigger className={trigger} aria-label="Hair settings">
            <SettingsIcon size={16} />
            <span className="@max-[31rem]/controls:sr-only">Hair settings</span>
          </PopoverTrigger>
          <PopoverContent title="Hair settings" side="top" className="gap-0.5 p-3">
            {(canPart(hair) || tied) && (
              <div className="flex items-center gap-1 pb-1">
                {canPart(hair) && (
                  <Button
                    size="text"
                    variant="outline"
                    onClick={() => {
                      setSettings(false);
                      place("part");
                    }}
                  >
                    Place part
                  </Button>
                )}
                {tied && (
                  <Button
                    size="text"
                    variant="outline"
                    onClick={() => {
                      setSettings(false);
                      place("tie");
                    }}
                  >
                    Move tie
                  </Button>
                )}
              </div>
            )}
            {canPart(hair) && (
              <Setting
                label="Part position"
                value={dressing.part ?? (hair.parting === "side" ? 34 : 0)}
                unit=" mm"
                min={-DRESSING_LIMITS.part}
                max={DRESSING_LIMITS.part}
                change={(part) => change({ ...dressing, part })}
              />
            )}
            {tied && (
              <>
                <Setting
                  label="Tie across"
                  value={dressing.tieX ?? 0}
                  unit=" mm"
                  min={-DRESSING_LIMITS.tieX}
                  max={DRESSING_LIMITS.tieX}
                  change={(tieX) => change({ ...dressing, tieX })}
                />
                <Setting
                  label="Tie height"
                  value={tie.tieY}
                  unit=" mm"
                  min={tie.minY}
                  max={DRESSING_LIMITS.tieY}
                  change={(tieY) => change({ ...dressing, tieY })}
                />
              </>
            )}
            <FibreSettings hair={hair} dressing={dressing} change={change} />
            <div className="flex items-center gap-1 border-rush border-t pt-2">
              <Button
                variant="outline"
                size="text"
                title="Rinse out oil and styling, keeping cuts and pins"
                onClick={() =>
                  change(
                    {
                      ...dressing,
                      oil: 0,
                      strokes: strokes.filter(({ tool }) =>
                        ["cut", "pin", "tie", "release"].includes(tool),
                      ),
                    },
                    "Wet",
                  )
                }
              >
                Wash
              </Button>
              <Button
                variant="outline"
                size="text"
                onClick={() =>
                  change(
                    { ...dressing, strokes: strokes.filter(({ tool }) => tool !== "mist") },
                    "Dry",
                  )
                }
              >
                Dry
              </Button>
              <Button variant="quiet" size="text" className="ml-auto" onClick={() => change({})}>
                Clear styling
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            size="icon"
            aria-label="Undo hair edit"
            title="Undo"
            className="size-8 touch:size-11"
            disabled={!past.length}
            onClick={undo}
          >
            <UndoIcon size={16} />
          </Button>
          <Button
            size="icon"
            aria-label="Redo hair edit"
            title="Redo"
            className="size-8 touch:size-11"
            disabled={!future.length}
            onClick={redo}
          >
            <UndoIcon className="-scale-x-100" size={16} />
          </Button>
          <Button
            size="text"
            aria-label="Cancel"
            variant="quiet"
            title="Cancel"
            className="@max-[25rem]/controls:size-8 @max-[25rem]/controls:touch:size-11"
            onClick={() => close()}
          >
            <CloseIcon className="@min-[25rem]/controls:hidden" size={16} />
            <span className="@max-[25rem]/controls:sr-only">Cancel</span>
          </Button>
          <Button
            size="text"
            aria-label="Done"
            variant="primary"
            title="Return to anatomy edits"
            className="@max-[21rem]/controls:size-8 @max-[21rem]/controls:touch:size-11"
            onClick={() => close(present)}
          >
            <CheckIcon className="@min-[21rem]/controls:@max-[28rem]/controls:hidden" size={16} />
            <span className="@max-[21rem]/controls:sr-only">Done</span>
          </Button>
        </div>
      </div>
      <ToggleGroup
        aria-label="Hair tools"
        className="grid w-full grid-cols-4 border-0 bg-surface @min-[30rem]/controls:grid-cols-8"
        value={placement ? [] : [tool]}
        onValueChange={([next]) => {
          const key = HAIR_TOOLS.find((value) => value === next);
          if (key) {
            place(undefined);
            select(key);
          }
        }}
      >
        {HAIR_TOOLS.map((key) => (
          <ToggleGroupItem
            key={key}
            value={key}
            aria-label={tools[key][0]}
            disabled={tooShort(key)}
            title={tooShort(key) ? `Needs more than ${PIN_LENGTH * 100} cm of hair` : tools[key][0]}
            className="h-14 w-full min-w-0 touch:h-14 touch:w-full content-center justify-center gap-0.5 text-note @min-[43rem]/controls:h-9 @min-[43rem]/controls:grid-flow-col @min-[43rem]/controls:gap-1.5 @min-[43rem]/controls:touch:h-11"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.75"
              className="size-5"
            >
              <path d={tools[key][2]} />
            </svg>
            <span>{tools[key][0]}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div
        role="status"
        className="flex items-center justify-between gap-2 px-1.5 pb-0.5 text-note text-reed"
      >
        <span>
          {!ready
            ? "Fitting the hair…"
            : placement === "part"
              ? "Tap the crown or drag across it to place the part."
              : placement === "tie"
                ? "Drag the hair to shift the tie, or tap to place it."
                : full
                  ? "Stroke limit reached. Undo a stroke or clear styling."
                  : hair.tie === "bun" && (tool === "curl" || tool === "brush" || tool === "comb")
                    ? "Style loose ends, or use Release to free a pinned lock."
                    : tools[tool][1]}
        </span>
        <span className="shrink-0 tabular-nums">
          {strokes.length}/{DRESSING_LIMITS.strokes}
          <span className="sr-only"> strokes</span>
        </span>
      </div>
    </fieldset>
  );
}
