import {
  canShowFigure,
  DEFAULT_SETTINGS,
  FIGURE_MOTIONS,
  FIGURE_STATES,
  FIGURE_VIEWS,
  type FigureMotion,
  type FigureState,
  type FigureView,
} from "@ephemera/core";
import { type RefObject, useEffect, useRef, useState } from "react";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { useReducedMotion } from "@/app/reduced-motion.ts";
import { MinusIcon, PlusIcon, TurnLeftIcon, TurnRightIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import { sentence } from "@/lib/text";
import { LEAF_EDGE } from "../portraits/Portrait.tsx";
import type { Girths } from "./FigureFacts.tsx";
import { loadStudio } from "./loader.ts";
import type { Sitter } from "./match.ts";
import type { Studio } from "./open.ts";
import type { Pose } from "./render/orbit.ts";

/** Why there is no picture: the browser cannot draw it, it did not load, or the device was taken back. */
type Failure = "graphics" | "load" | "lost" | "fit";
const FAILURES: Record<Failure, string> = {
  graphics:
    "This browser gives no WebGPU, which figures are drawn with. A current Chrome or Edge with graphics acceleration on can show them.",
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

export interface FaceFocus {
  personId: string;
  nonce: number;
}

interface FigurePlateProps {
  sitters: readonly Sitter[];
  reading: boolean;
  defaultMotion?: FigureMotion;
  defaultView?: FigureView | null;
  /** Set when the user explicitly applies a new reconstructed face crop to frame that sitter. */
  focusFace?: FaceFocus | null;
  onAvailable: (available: boolean) => void;
  /** What the picture shows, for whoever does not see it. */
  label: string;
  onBuilt: (id: string, girths: Girths) => void;
  className?: string;
}

/** Unmount the canvas and its controls before an ineligible row can be presented. */
export function FigurePlate(props: FigurePlateProps) {
  if (!props.sitters.length || props.sitters.some(({ spec }) => !canShowFigure(spec))) return null;
  return <StudioPlate {...props} />;
}

/**
 * The studio's window: whoever is shown, standing side by side at their true
 * sizes, and the controls for turning them. The heavy code, the body model and
 * the graphics device live only while this is on screen.
 */
function StudioPlate({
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
  const lastView = useRef<string | null>(null);
  const handledFocus = useRef<number>(focusFace?.nonce ?? 0);
  const [studio, setStudio] = useState<Studio | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  /** Whose body is being calculated; null once everyone stands. */
  const [building, setBuilding] = useState<string | null>(null);
  const [presented, setPresented] = useState<{ row: string; wanted: string } | null>(null);
  const [pose, setPose] = useState<Pose | null>(
    defaultView ?? (defaultMotion === "standing" ? "front" : "turned"),
  );
  const [requestedClothes, setClothed] = useState(false);
  const matched = sitters.some(({ fit }) => !!fit);
  // Clothed and Clay are tools for working on the figures. A production build leaves both controls out.
  const devTools = import.meta.env.DEV;
  const clothed = devTools && requestedClothes;
  const [bodyState, setBodyState] = useState<FigureState>("relaxed");
  const [motion, setMotion] = useState(defaultMotion);
  const [rendering, setRendering] = useState(["trace"]);
  const tracing = rendering.includes("trace");
  const clay = devTools && rendering.includes("clay");
  const reducedMotion = useReducedMotion();

  // A failure closes the studio, whatever it was busy with; clearing it (Try again) opens another.
  const failed = failure !== null;
  useEffect(() => {
    onAvailable(studio !== null && !failed);
    if (failure === "fit" && !matched) setFailure(null);
  }, [studio, failed, failure, matched, onAvailable]);
  useEffect(() => {
    const element = canvas.current;
    if (failed || element === null) return;
    const life = new AbortController();
    let opened: Studio | null = null;
    const open = async () => {
      if (!("gpu" in navigator)) return setFailure("graphics");
      try {
        const { openStudio } = await loadStudio();
        life.signal.throwIfAborted();
        const made = await openStudio(element, () => setFailure("lost"), life.signal);
        // It may have been finished just as the page was left.
        if (life.signal.aborted) return made.dispose();
        opened = made;
        made.controls = controls.current;
        made.orbit.freed = () => setPose(null);
        made.posed = setPose;
        setStudio(made);
      } catch (error) {
        if (life.signal.aborted) return;
        setFailure(error instanceof Error && error.name === "NoGraphics" ? "graphics" : "load");
      }
    };
    void open();
    return () => {
      life.abort();
      opened?.dispose();
      lastView.current = null;
      setStudio(null);
      setPresented(null);
      setBuilding(null);
    };
  }, [failed]);

  useBackdrop(studio, canvas);

  useEffect(() => {
    studio?.setClothed(clothed);
  }, [studio, clothed]);

  useEffect(() => {
    studio?.setState(bodyState);
  }, [studio, bodyState]);

  useEffect(() => {
    if (studio === null) return;
    studio.setMotion(motion, reducedMotion);
    // Set the preset before show frames the first row. Later motion changes,
    // edits and row switches leave the saved starting view alone.
    if (lastView.current === null && defaultView !== null) studio.look(defaultView, false);
  }, [studio, motion, reducedMotion, defaultView]);

  useEffect(() => {
    studio?.setTracing(tracing);
  }, [studio, tracing]);

  // Stabilized by deterministic spec digests so reporting built girths never restarts building.
  const wanted = JSON.stringify([clay, sitters.map(({ id, specKey }) => [id, specKey])]);
  // Keep the last complete picture during edits to the same people. A
  // portrait change or a different selection must hide it immediately.
  const row = sitters.map(({ id, fit }) => `${id}:${fit?.faceId ?? ""}`).join("|");
  const [trackedWanted, setTrackedWanted] = useState(wanted);
  const [stableSitters, setStableSitters] = useState(sitters);
  if (trackedWanted !== wanted) {
    setTrackedWanted(wanted);
    setStableSitters(sitters);
    // A cached selection can skip the build loop's progress updates.
    setBuilding(null);
  }
  useEffect(() => {
    if (studio === null || reading || stableSitters.length === 0) return;
    const life = new AbortController();
    const people = stableSitters;
    const build = async () => {
      // Only a newly applied crop requests a close-up. Reopening a saved
      // match uses the same starting view as any other figure.
      const focusNewFace =
        focusFace !== null &&
        handledFocus.current !== focusFace.nonce &&
        people.length === 1 &&
        people[0]?.id === focusFace.personId &&
        people[0]?.fit !== undefined;
      const keepView = lastView.current === row;
      // Build the selected row together. Never reveal a provisional body,
      // an empty stage, or one member of a group waiting for the others.
      setPresented((previous) => (previous?.row === row ? previous : null));
      if (people.some((one) => !studio.knows(one.id, one.spec, one.fit?.portrait, clay)))
        studio.hold();
      try {
        for (const { id, name, spec, specKey, fit } of people) {
          if (!studio.knows(id, spec, fit?.portrait, clay)) setBuilding(name);
          const { chest, underbust, waist, hips } = await studio.invite(
            id,
            spec,
            life.signal,
            fit?.portrait,
            clay,
          );
          life.signal.throwIfAborted();
          onBuilt(id, {
            specKey,
            chest: Math.round(chest),
            underbust: Math.round(underbust),
            waist: Math.round(waist),
            hips: Math.round(hips),
          });
        }
        studio.show(
          people.map(({ id }) => id),
          !keepView,
          () => {
            if (life.signal.aborted) return;
            lastView.current = row;
            setPresented({ row, wanted });
            setBuilding(null);
          },
        );
        if (focusNewFace && focusFace !== null) {
          handledFocus.current = focusFace.nonce;
          studio.look("face", false);
        }
      } catch {
        if (!life.signal.aborted) setFailure(people.some(({ fit }) => !!fit) ? "fit" : "load");
      }
    };
    void build();
    return () => life.abort();
  }, [studio, reading, stableSitters, row, wanted, focusFace, onBuilt, clay]);

  const look = (next: Pose) => studio?.look(next, !reducedMotion);
  const again = () => setFailure(null);
  const visible = presented?.row === row;
  const standing = !reading && presented?.wanted === wanted && building === null;
  const state = failure !== null ? "failed" : standing ? "ready" : "building";
  const status = reading
    ? "Reading measurements from the card"
    : building === null
      ? "Setting up the studio"
      : `Building ${building}`;

  return (
    <div
      data-figure={state}
      aria-busy={state === "building"}
      className={cn(
        "relative isolate grid min-h-min overflow-hidden rounded-xl bg-canvas text-ink desktop:min-h-0",
        LEAF_EDGE,
        className,
      )}
    >
      {failure === null ? (
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          className={cn(
            "absolute inset-0 size-full cursor-grab touch-none bg-canvas text-ink outline-none active:cursor-grabbing",
            visible
              ? "opacity-100 transition-opacity duration-(--duration-panel-in) motion-reduce:transition-none"
              : "opacity-0",
            !standing && "pointer-events-none",
          )}
        />
      ) : (
        <InlineStatus
          tone="error"
          className="m-auto grid max-w-empty justify-items-center gap-3 p-6 text-center"
          actions={
            failure === "graphics" ? undefined : (
              <Button variant="outline" onClick={again}>
                Try again
              </Button>
            )
          }
        >
          {FAILURES[failure]}
        </InlineStatus>
      )}
      {failure === null && (
        <div
          ref={controls}
          className="@container/controls pointer-events-none z-(--z-raised) mx-3 mt-48 mb-3 flex items-end gap-2 self-end max-tablet:flex-wrap desktop:mt-0"
        >
          <div className="contents flex-wrap items-center gap-2 *:pointer-events-auto tablet:flex">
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
                value="trace"
                labelled
                className="@max-[19rem]/controls:touch:w-15 @max-[19rem]/controls:touch:px-1"
                title="Trace additional light bounces during motion. Uses more GPU time."
              >
                Path tracing
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div
            role="toolbar"
            aria-label="Turn and zoom"
            className="pointer-events-auto ml-auto flex shrink-0 gap-0.5 rounded-lg border border-rush bg-canvas p-0.5"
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

/** Keeps the studio's backdrop in the page's colours, whichever scheme or palette it changes to. */
function useBackdrop(studio: Studio | null, canvas: RefObject<HTMLCanvasElement | null>) {
  useEffect(() => {
    if (studio === null) return;
    const paint = () => {
      if (canvas.current !== null) studio.paper(canvas.current);
    };
    paint();
    const root = new MutationObserver(paint);
    root.observe(document.documentElement, { attributes: true });
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", paint);
    return () => {
      root.disconnect();
      scheme.removeEventListener("change", paint);
    };
  }, [studio, canvas]);
}
