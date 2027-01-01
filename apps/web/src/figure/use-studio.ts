import {
  canShowFigure,
  type FigureMotion,
  type FigureState,
  type FigureView,
} from "@ephemera/core";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/app/reduced-motion.ts";
import type { Girths } from "./FigureFacts.tsx";
import { loadStudio } from "./loader.ts";
import type { Sitter } from "./match.ts";
import type { Studio } from "./open.ts";
import type { Pose } from "./render/orbit.ts";

/*
 * A studio on a canvas for as long as its component is mounted: opened, fed
 * the people it shows and painted in the page's colours. The figure's page
 * (FigurePlate) and the chat's stage (chat/Stage.tsx) put their own controls
 * around it.
 */

/** Why there is no picture: the browser cannot draw it, it did not load, or the device was taken back. */
export type StudioFailure = "graphics" | "load" | "lost" | "fit";

export interface FaceFocus {
  personId: string;
  feature?: "Hair" | "Eyes";
  nonce: number;
}

/** Whether a studio may show these people: there is someone, and everyone is an adult by the card. */
export const canSeat = (sitters: readonly Sitter[]): boolean =>
  sitters.length > 0 && sitters.every(({ spec }) => canShowFigure(spec));

interface StudioOptions {
  canvas: RefObject<HTMLCanvasElement | null>;
  /** The page's own bar over the foot of the canvas, which the framing keeps clear of. */
  controls?: RefObject<HTMLElement | null>;
  sitters: readonly Sitter[];
  reading?: boolean;
  motion: FigureMotion;
  /** The view a new row opens in; null leaves it to the pose. */
  defaultView: FigureView | null;
  tracing?: boolean;
  slow?: boolean;
  bodyState?: FigureState;
  clothed?: boolean;
  clay?: boolean;
  /** Frame one person after an explicit portrait match or appearance shortcut. */
  focusFace?: FaceFocus | null;
  onBuilt?: (id: string, girths: Girths) => void;
  /** Told of every fixed view taken, and of null once someone takes the view into their own hands. */
  onPose?: (pose: Pose | null) => void;
}

/** `onBuilt` and `onPose` must be stable: a new one starts the work they report on again. */
export function useStudio({
  canvas,
  controls,
  sitters,
  reading = false,
  motion,
  defaultView,
  tracing = true,
  slow = false,
  bodyState = "relaxed",
  clothed = false,
  clay = false,
  focusFace = null,
  onBuilt,
  onPose,
}: StudioOptions) {
  const lastView = useRef<string | null>(null);
  const handledFocus = useRef<number>(focusFace?.nonce ?? 0);
  const [studio, setStudio] = useState<Studio | null>(null);
  const [failure, setFailure] = useState<StudioFailure | null>(null);
  /** Whose body is being calculated; null once everyone stands. */
  const [building, setBuilding] = useState<string | null>(null);
  const [presented, setPresented] = useState<{ row: string; wanted: string } | null>(null);
  const reducedMotion = useReducedMotion();
  const matched = sitters.some(({ fit }) => !!fit);

  // A failure closes the studio, whatever it was busy with; clearing it (Try again) opens another.
  const failed = failure !== null;
  useEffect(() => {
    if (failure === "fit" && !matched) setFailure(null);
  }, [failure, matched]);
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
        made.controls = controls?.current ?? null;
        made.orbit.freed = () => onPose?.(null);
        made.posed = (pose) => onPose?.(pose);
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
  }, [failed, canvas, controls, onPose]);

  useBackdrop(studio, canvas);

  useEffect(() => {
    studio?.setClothed(clothed);
  }, [studio, clothed]);

  useEffect(() => {
    studio?.setState(bodyState);
  }, [studio, bodyState]);

  useEffect(() => {
    if (studio === null) return;
    studio.setMotion(motion, reducedMotion, slow);
    // Set the preset before show frames the first row. Later motion changes,
    // edits and row switches leave the saved starting view alone.
    if (lastView.current === null && defaultView !== null) studio.look(defaultView, false);
  }, [studio, motion, reducedMotion, slow, defaultView]);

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
      // Only a deliberate action requests a close-up. Reopening a saved
      // match uses the same starting view as any other figure.
      const focusNewFace =
        focusFace !== null &&
        handledFocus.current !== focusFace.nonce &&
        people.length === 1 &&
        people[0]?.id === focusFace.personId &&
        (!!focusFace.feature || people[0]?.fit !== undefined);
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
          onBuilt?.(id, {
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
          studio.look("face", !!focusFace.feature && !reducedMotion);
        }
      } catch {
        if (!life.signal.aborted) setFailure(people.some(({ fit }) => !!fit) ? "fit" : "load");
      }
    };
    void build();
    return () => life.abort();
  }, [studio, reading, stableSitters, row, wanted, focusFace, onBuilt, clay, reducedMotion]);

  const visible = presented?.row === row;
  const standing = !reading && presented?.wanted === wanted && building === null;
  return {
    studio,
    failure,
    /** Opens another studio after a failure. */
    again: () => setFailure(null),
    /** The row on the canvas is the one asked for, if not yet with its latest edit. */
    visible,
    state: failure !== null ? "failed" : standing ? "ready" : "building",
    status: reading
      ? "Reading measurements from the card"
      : building === null
        ? "Setting up the studio"
        : `Building ${building}`,
  } as const;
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
