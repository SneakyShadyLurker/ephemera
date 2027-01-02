import {
  DEFAULT_SETTINGS,
  FIGURE_MOTIONS,
  FIGURE_STATES,
  FIGURE_VIEWS,
  type FigureMotion,
  type FigureState,
  type FigureView,
  GESTURES,
} from "@ephemera/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useCoarsePointer, useFormFactor } from "@/app/form-factor.ts";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { useReducedMotion } from "@/app/reduced-motion.ts";
import { MinusIcon, PlusIcon, SettingsIcon, TurnLeftIcon, TurnRightIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerCloseIcon,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import { sentence } from "@/lib/text";
import { LEAF_EDGE } from "../portraits/Portrait.tsx";
import { EyeControls } from "./EyeControls.tsx";
import type { Girths } from "./FigureFacts.tsx";
import { type DressingRoom, HairTools } from "./HairTools.tsx";
import type { Sitter } from "./match.ts";
import type { Pose } from "./render/orbit.ts";
import { FIGURE_GESTURES, Touch } from "./Touch.tsx";
import { canSeat, type FaceFocus, type StudioFailure, useStudio } from "./use-studio.ts";

const FAILURES: Record<StudioFailure, string> = {
  graphics:
    "You can still edit measurements here. For a 3D preview, open this card on a device with WebGPU and graphics acceleration enabled.",
  load: "The figure could not be loaded.",
  lost: "The browser stopped the graphics device.",
  fit: "Could not build the matched face. Try again or remove the match.",
};

const isView = (value: string | null | undefined): value is FigureView =>
  FIGURE_VIEWS.some((view) => view === value);

const STATES: readonly (readonly [FigureState, string])[] = [
  ["relaxed", "Relaxed"],
  ["cold", "Cold"],
  ["semi", "Semi"],
  ["aroused", "Aroused"],
];
const isState = (value: string | undefined): value is FigureState =>
  FIGURE_STATES.some((s) => s === value);

const isMotion = (value: string | undefined): value is FigureMotion =>
  FIGURE_MOTIONS.some((m) => m === value);

/** Radians one press of a turn button takes. */
const TURN = Math.PI / 6;

interface FigurePlateProps {
  room?: DressingRoom | null;
  sitters: readonly Sitter[];
  reading: boolean;
  defaultMotion?: FigureMotion;
  defaultView?: FigureView | null;
  /** Frame one person after an explicit portrait match or appearance shortcut. */
  focusFace?: FaceFocus | null;
  /** Null while opening, false if the figure cannot be drawn. */
  onAvailable: (available: boolean | null) => void;
  /** What the picture shows, for whoever does not see it. */
  label: string;
  onBuilt: (id: string, girths: Girths) => void;
  className?: string;
}

/** Unmount the canvas and its controls before an ineligible row can be presented. */
export function FigurePlate(props: FigurePlateProps) {
  return canSeat(props.sitters) ? <StudioPlate {...props} /> : null;
}

/**
 * The studio's window: whoever is shown, standing side by side at their true
 * sizes, and the controls for turning them. The heavy code, the body model and
 * the graphics device live only while this is on screen.
 */
function StudioPlate({
  room,
  sitters,
  reading,
  defaultMotion = DEFAULT_SETTINGS.figureMotion,
  defaultView = DEFAULT_SETTINGS.figureView,
  focusFace = null,
  onAvailable,
  label,
  onBuilt,
  className,
}: FigurePlateProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [pose, setPose] = useState<Pose | null>(
    defaultView ?? (defaultMotion === "standing" ? "front" : "turned"),
  );
  const [requestedClothes, setClothed] = useState(false);
  // Clothed and Clay are tools for working on the figures. A production build leaves both controls out.
  const devTools = import.meta.env.DEV;
  const clothed = devTools && requestedClothes;
  const [bodyState, setBodyState] = useState<FigureState>("relaxed");
  const [motion, setMotion] = useState(defaultMotion);
  const [actor, setActor] = useState<string>();
  const performer = sitters.find((s) => s.id === actor) ?? sitters[0];
  const form = useFormFactor();
  const compact = useCoarsePointer() && form !== "desktop";
  const [freeDrag, setFreeDrag] = useState(false);
  // While styling, the measurements are out of view. A vertical drag
  // through the hair belongs to the tool, even on a scrolling phone.
  const scrolls = !room && compact && !freeDrag;
  const [rendering, setRendering] = useState(["trace"]);
  const reducedMotion = useReducedMotion();
  const { studio, failure, again, visible, state, status } = useStudio({
    canvas,
    controls,
    sitters,
    reading,
    motion,
    defaultView,
    tracing: rendering.includes("trace"),
    slow: rendering.includes("slow"),
    bodyState,
    clothed,
    clay: devTools && rendering.includes("clay"),
    focusFace,
    onBuilt,
    onPose: setPose,
  });
  const standing = state === "ready";
  const open = failure !== null ? false : studio !== null ? true : null;
  useEffect(() => onAvailable(open), [open, onAvailable]);

  const look = (next: Pose) => studio?.look(next, !reducedMotion);

  return (
    <div
      data-figure={state}
      aria-busy={state === "building"}
      className={cn(
        "relative isolate grid min-h-min overflow-hidden rounded-xl bg-canvas text-ink desktop:min-h-0",
        LEAF_EDGE,
        failure ? "h-auto desktop:self-start" : className,
      )}
    >
      {failure === null ? (
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          aria-description={
            room
              ? "Tap or drag hair to style it. Drag the background to turn."
              : scrolls
                ? "Swipe up to reach measurements. Enable Free drag in Controls to drag in all directions."
                : FIGURE_GESTURES
          }
          data-story-scroll={scrolls ? "" : undefined}
          className={cn(
            "peer absolute inset-0 size-full cursor-grab bg-canvas text-ink outline-none data-over-figure:cursor-pointer active:cursor-grabbing",
            scrolls ? "touch-pan-y" : "touch-none",
            visible
              ? "opacity-100 transition-opacity duration-(--duration-panel-in) motion-reduce:transition-none"
              : "opacity-0",
            !standing && "pointer-events-none",
          )}
        />
      ) : (
        <InlineStatus
          tone={failure === "graphics" ? "status" : "error"}
          className="m-auto grid max-w-empty justify-items-center gap-2 p-4 text-center desktop:p-6"
          actions={
            failure === "graphics" ? undefined : (
              <Button variant="outline" onClick={again}>
                Try again
              </Button>
            )
          }
        >
          {failure === "graphics" && (
            <strong className="font-medium text-ink">3D preview unavailable</strong>
          )}
          {FAILURES[failure]}
        </InlineStatus>
      )}
      {open && <EyeControls studio={studio} sitters={sitters} ready={standing} hidden={!!room} />}
      {open && <Touch studio={studio} ready={standing} styling={!!room} />}
      {failure === null && (
        <div
          ref={controls}
          className="@container/controls pointer-events-none z-(--z-raised) mx-3 mt-48 mb-3 flex items-end gap-2 self-end max-tablet:flex-wrap desktop:mt-0 touch:mt-0 touch:items-center max-[22rem]:mx-2 max-[22rem]:gap-1"
        >
          {room && studio && sitters[0] ? (
            <HairTools
              studio={studio}
              hair={sitters[0].spec.hair}
              room={room}
              ready={standing}
              reduced={reducedMotion}
            />
          ) : (
            <PlateOptions
              compact={compact}
              standing={standing}
              freeDrag={freeDrag}
              onDrag={setFreeDrag}
            >
              <ToggleGroup
                aria-label="View"
                disabled={!standing}
                value={isView(pose) ? [pose] : []}
                onValueChange={(value) => {
                  const next = value[0];
                  look(isView(next) ? next : "turned");
                }}
              >
                {FIGURE_VIEWS.map((view) => (
                  <ToggleGroupItem key={view} value={view} labelled>
                    {sentence(view)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {devTools && (
                <ToggleGroup
                  aria-label="Clothing"
                  disabled={!standing}
                  value={[clothed ? "clothed" : "bare"]}
                  onValueChange={(value) => {
                    const next = value[0];
                    if (next === "bare" || next === "clothed") setClothed(next === "clothed");
                  }}
                >
                  <ToggleGroupItem value="bare" labelled>
                    Bare
                  </ToggleGroupItem>
                  <ToggleGroupItem value="clothed" labelled>
                    Clothed
                  </ToggleGroupItem>
                </ToggleGroup>
              )}
              {!clothed && (
                <ToggleGroup
                  aria-label="State"
                  disabled={!standing}
                  value={[bodyState]}
                  onValueChange={(value) => {
                    const next = value[0];
                    if (isState(next)) setBodyState(next);
                  }}
                >
                  {STATES.map(([stateKey, name]) => (
                    <ToggleGroupItem
                      key={stateKey}
                      value={stateKey}
                      labelled
                      className="@max-[20rem]/controls:px-1.5"
                    >
                      {name}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
              <ToggleGroup
                aria-label="Motion"
                className="max-w-full flex-wrap"
                disabled={!standing}
                value={[motion]}
                onValueChange={(value) => {
                  const next = value[0];
                  if (isMotion(next)) setMotion(next);
                }}
              >
                {FIGURE_MOTIONS.map((key) => (
                  <ToggleGroupItem
                    key={key}
                    value={key}
                    labelled
                    className="@max-[20rem]/controls:px-1.5"
                  >
                    {sentence(key)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {performer && !reducedMotion && (motion === "idle" || motion === "standing") && (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        variant="outline"
                        size="text"
                        className="rounded-lg"
                        disabled={!standing}
                      />
                    }
                  >
                    Gesture
                  </MenuTrigger>
                  <MenuContent label="Play a gesture" align="start">
                    {sitters.length > 1 && (
                      <>
                        <MenuRadioGroup value={performer.id} onValueChange={setActor}>
                          {sitters.map((s) => (
                            <MenuRadioItem key={s.id} value={s.id} closeOnClick={false}>
                              {s.name}
                            </MenuRadioItem>
                          ))}
                        </MenuRadioGroup>
                        <MenuSeparator />
                      </>
                    )}
                    {GESTURES.map((cue) => (
                      <MenuItem key={cue} onClick={() => studio?.gesture(performer.id, cue)}>
                        {cue}
                      </MenuItem>
                    ))}
                  </MenuContent>
                </Menu>
              )}
              <ToggleGroup
                aria-label="Rendering"
                multiple
                disabled={!standing}
                value={rendering}
                onValueChange={setRendering}
              >
                {devTools && (
                  <ToggleGroupItem
                    value="clay"
                    labelled
                    title="Inspect the sculpture in one matte colour, without skin textures or pubic hair."
                  >
                    Clay
                  </ToggleGroupItem>
                )}
                <ToggleGroupItem
                  value="slow"
                  labelled
                  className="@max-[44rem]/controls:px-2"
                  title="Play the pose and its physical response at quarter speed."
                >
                  ¼ speed
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="trace"
                  labelled
                  className="@max-[19rem]/controls:touch:px-1"
                  title="Trace additional light bounces during motion. Uses more GPU time."
                >
                  Path tracing
                </ToggleGroupItem>
              </ToggleGroup>
            </PlateOptions>
          )}
          <div
            role="toolbar"
            aria-label="Turn and zoom"
            className={cn(
              "pointer-events-auto ml-auto flex shrink-0 gap-0.5 rounded-lg border border-rush bg-canvas p-0.5",
              room && "absolute right-3 top-3",
            )}
          >
            {(
              [
                ["Turn left", TurnLeftIcon, () => studio?.orbit.rotate(-TURN, 0)],
                ["Turn right", TurnRightIcon, () => studio?.orbit.rotate(TURN, 0)],
                ["Closer", PlusIcon, () => studio?.orbit.zoom(0.8)],
                ["Further", MinusIcon, () => studio?.orbit.zoom(1.25)],
              ] as const
            ).map(([name, Icon, act]) => (
              <Button
                key={name}
                variant="quiet"
                size="icon"
                aria-label={name}
                disabled={!standing}
                onClick={act}
                className="size-8 rounded-sm touch:size-11"
              >
                <Icon size={16} />
              </Button>
            ))}
          </div>
        </div>
      )}
      <div
        aria-live="polite"
        className={cn(
          "pointer-events-none absolute inset-0 z-(--z-raised) m-auto h-fit max-w-full p-4 text-center text-note text-reed",
          (visible || state !== "building") && "sr-only",
        )}
      >
        {state === "building" ? status : state === "ready" ? "The figure is ready." : ""}
      </div>
      {state === "building" && (
        <div aria-hidden="true" className="lamplight-late absolute inset-x-0 top-0 h-px bg-rush">
          <span className="lamplight-edge" />
        </div>
      )}
    </div>
  );
}

/** Leave the canvas and the four camera buttons clear on a touch screen. */
function PlateOptions({
  compact,
  standing,
  freeDrag,
  onDrag,
  children,
}: {
  compact: boolean;
  standing: boolean;
  freeDrag: boolean;
  onDrag: (free: boolean) => void;
  children: ReactNode;
}) {
  if (!compact) {
    return (
      <div className="contents flex-wrap items-center gap-2 *:pointer-events-auto tablet:flex">
        {children}
      </div>
    );
  }
  return (
    <Drawer showSwipeHandle>
      <DrawerTrigger
        render={
          <Button
            variant="outline"
            size="text"
            className="pointer-events-auto rounded-lg @max-[19rem]/controls:px-1"
          />
        }
        disabled={!standing}
      >
        <SettingsIcon size={16} className="@max-[19rem]/controls:hidden" />
        Controls
      </DrawerTrigger>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>Figure controls</DrawerTitle>
          <DrawerCloseIcon label="Close controls" />
        </DrawerHeader>
        <div className="@container/controls grid grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto overscroll-contain px-4 pt-4 pb-[calc(1rem+var(--safe-bottom))] *:flex-wrap [&_[role=group]>button]:min-w-11 [&_[role=group]>button]:grow [&_[role=group]>button]:justify-center">
          {children}
          <div className="flex items-center gap-3 border-rush border-t pt-3">
            <Button
              variant="outline"
              aria-pressed={freeDrag}
              className="aria-pressed:border-dusk-line aria-pressed:bg-surface-selected"
              onClick={() => onDrag(!freeDrag)}
            >
              Free drag
            </Button>
            <p className="min-w-0 flex-1 text-note text-reed">
              {freeDrag
                ? "Drag in any direction. Swipe outside the figure to scroll."
                : "Swipe up for measurements. Turn on Free drag to tilt and pull."}
            </p>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
