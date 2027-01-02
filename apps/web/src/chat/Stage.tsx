import { type CharacterSummary, replyGesture } from "@ephemera/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDownIcon,
  FigureIcon,
  GroupIcon,
  TurnLeftIcon,
  TurnRightIcon,
} from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { cn } from "@/lib/cn";
import { EyeControls } from "../figure/EyeControls.tsx";
import { ChatFigureLink } from "../figure/FigureLink.tsx";
import type { Sitter } from "../figure/match.ts";
import { FIGURE_GESTURES, Touch } from "../figure/Touch.tsx";
import { TOGETHER, useFigureChoice } from "../figure/use-figure-choice.ts";
import { canSeat, type StudioFailure, useStudio } from "../figure/use-studio.ts";
import { Leaf } from "../portraits/Portrait.tsx";
import { useSettings } from "../settings/settings.ts";
import { lastReply } from "./messages.ts";
import { chatStore, useChat } from "./session.ts";
import { shownReply } from "./shown-reply.ts";

/*
 * The chat's figure (character-view.tsx says when and where). By night its
 * room fades into the page like a pool of lamplight; by day the room is a
 * window in the portrait's frame. The styles are `stage` in styles.css.
 */

/** Radians one press of a turn button takes, as on the figure's page. */
const TURN = Math.PI / 6;

export function Stage({
  character,
  sitters,
  place,
  onFailure,
}: {
  character: CharacterSummary;
  /** Null until the saved measurements are here. */
  sitters: readonly Sitter[] | null;
  place: "side" | "band";
  onFailure: (failure: StudioFailure) => void;
}) {
  const writing = useChat((state) => state.generating);
  const [lit, setLit] = useState(false);
  const stage = useRef<HTMLElement>(null);
  useWheelToStory(stage, place);
  useTurnIsNoScroll(stage);
  return (
    <section
      ref={stage}
      aria-label={`${character.name} in 3D`}
      data-stage={place}
      data-lit={lit ? "" : undefined}
      data-writing={writing ? "" : undefined}
      className="stage group/stage @container/stage"
    >
      {/* Who is on the way, as no more than light and colour. */}
      {character.portrait !== null && (
        <div aria-hidden="true" data-stage-poster="">
          <Leaf id={character.id} name={character.name} version={character.portrait} />
        </div>
      )}
      {sitters !== null && canSeat(sitters) ? (
        <Figures
          character={character}
          sitters={sitters}
          place={place}
          lit={lit}
          onLit={setLit}
          onFailure={onFailure}
        />
      ) : (
        <Waiting>Setting up the studio</Waiting>
      )}
    </section>
  );
}

/** Says what is being prepared, once the wait is long enough to notice. */
function Waiting({ children }: { children: string }) {
  return (
    <div data-stage-wait="" className="arrive">
      <p role="status" className="text-note text-reed">
        {children}
      </p>
      <span aria-hidden="true" className="relative block h-px w-24 overflow-hidden bg-rush">
        <span className="lamplight-edge" />
      </span>
    </div>
  );
}

function Figures({
  character,
  sitters,
  place,
  lit,
  onLit,
  onFailure,
}: {
  character: CharacterSummary;
  sitters: readonly Sitter[];
  place: "side" | "band";
  lit: boolean;
  onLit: (lit: boolean) => void;
  onFailure: (failure: StudioFailure) => void;
}) {
  const { figureMotion, figureView } = useSettings();
  const [one, setChosen] = useFigureChoice(character.id, sitters, figureMotion);
  const [freeDrag, setFreeDrag] = useState(false);
  const shown = one === undefined ? sitters : [one];
  const canvas = useRef<HTMLCanvasElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const { studio, failure, visible, status, state } = useStudio({
    canvas,
    controls,
    sitters: shown,
    motion: figureMotion,
    defaultView: figureView,
  });
  const near = useNear(canvas);
  // Consume the reply once, in the same store transition that finishes it.
  // Never replay it on a swipe, a remount or a return to the stage.
  useEffect(() => {
    if (!near || !visible || !studio || (figureMotion !== "idle" && figureMotion !== "standing"))
      return;
    return chatStore.subscribe((now, before) => {
      if (
        !before.generating ||
        now.generating ||
        now.generationEnd !== "complete" ||
        before.generationMode === "impersonate" ||
        document.hidden
      )
        return;
      const message = lastReply(now);
      if (!message || message.greeting) return;
      const answer = shownReply(message);
      if (answer.status !== "complete") return;
      const action = replyGesture(answer.text, sitters);
      if (action) studio.gesture(action.id, action.cue);
    });
  }, [near, visible, studio, figureMotion, sitters]);
  // The controls belong to a figure: nothing of them is there before the first one is.
  const [arrived, setArrived] = useState(false);
  if (visible && !arrived) setArrived(true);
  // A column's framing does not fit a band, nor the other way round, once a hand has tilted it.
  const placed = useRef(place);
  useEffect(() => {
    if (studio === null || placed.current === place) return;
    placed.current = place;
    studio.look(figureView ?? (figureMotion === "standing" ? "front" : "turned"), false);
  }, [studio, place, figureView, figureMotion]);
  useEffect(() => onLit(visible), [visible, onLit]);
  useEffect(() => {
    if (failure !== null) onFailure(failure);
  }, [failure, onFailure]);
  const names = new Intl.ListFormat("en-GB").format(shown.map(({ name }) => name));
  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Figure of ${names}`}
        aria-description={FIGURE_GESTURES}
        data-standing-group={figureMotion === "standing" && shown.length > 1 ? "" : undefined}
        data-story-scroll={freeDrag ? undefined : ""}
        className={cn("data-over-figure:cursor-pointer!", freeDrag && "touch-none!")}
        // Out of view it takes no room, and the studio draws no frames for it.
        hidden={lit && !near}
      />
      <Touch studio={studio} inChat ready={state === "ready"} hidden={!visible || !near} />
      <EyeControls
        studio={studio}
        sitters={shown}
        ready={state === "ready"}
        hidden={!visible || !near}
        inChat
      />
      {!visible && <Waiting>{status}</Waiting>}
      <div
        ref={controls}
        role="toolbar"
        aria-label={`${character.name}’s figure`}
        data-stage-bar=""
        data-multiple={sitters.length > 1 ? "" : undefined}
        inert={!arrived}
      >
        {sitters.length > 1 && (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="text"
                  className="min-w-0 max-w-32 shrink gap-1 px-2 no-underline @max-[13.5rem]/stage:px-0 touch:min-w-11"
                />
              }
              aria-label="Who is shown"
            >
              <span className="truncate @max-[13.5rem]/stage:hidden">
                {one?.name ?? "Together"}
              </span>
              <GroupIcon size={16} className="hidden @max-[13.5rem]/stage:block" />
              <ChevronDownIcon size={16} />
            </MenuTrigger>
            <MenuContent label="Who is shown" align="center">
              <MenuRadioGroup
                value={one?.id ?? TOGETHER}
                onValueChange={(value: string) => setChosen(value)}
              >
                <MenuRadioItem value={TOGETHER} closeOnClick>
                  Together
                </MenuRadioItem>
                {sitters.map(({ id, name }) => (
                  <MenuRadioItem key={id} value={id} closeOnClick>
                    {name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        )}
        {(
          [
            ["Turn left", TurnLeftIcon, -TURN],
            ["Turn right", TurnRightIcon, TURN],
          ] as const
        ).map(([name, Icon, turn]) => (
          <Button
            key={name}
            size="icon"
            aria-label={name}
            disabled={!visible}
            focusableWhenDisabled
            onClick={() => studio?.orbit.rotate(turn, 0)}
            className="size-8 rounded-sm touch:size-11"
          >
            <Icon size={16} />
          </Button>
        ))}
        <Button
          variant="quiet"
          size="text"
          aria-description="Drag in all directions over the figure. Turn off to scroll the story here."
          aria-pressed={freeDrag}
          disabled={!visible}
          className="col-span-2 hidden rounded-sm px-2.5 aria-pressed:bg-surface-selected aria-pressed:text-ink touch:inline-flex"
          onClick={() => setFreeDrag((value) => !value)}
        >
          Free drag
        </Button>
        <ChatFigureLink
          id={character.id}
          aria-label="Open figure"
          className={cn(
            buttonVariants(),
            "h-8 gap-1.5 rounded-sm px-2.5 text-note @max-[22rem]/stage:w-8 @max-[22rem]/stage:px-0 touch:min-w-11 touch:w-11 touch:px-0",
          )}
        >
          <FigureIcon size={16} />
          <span className="@max-[22rem]/stage:hidden touch:hidden">Open figure</span>
        </ChatFigureLink>
      </div>
    </>
  );
}

/** Whether the stage is in view, or nearly: a band scrolls away with its reply. */
function useNear(canvas: { readonly current: HTMLCanvasElement | null }): boolean {
  const [near, setNear] = useState(true);
  useEffect(() => {
    const stage = canvas.current?.parentElement;
    if (!stage) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? true),
      { rootMargin: "25% 0px", scrollMargin: "25% 0px" },
    );
    observer.observe(stage);
    return () => observer.disconnect();
  }, [canvas]);
  return near;
}

/**
 * The wheel belongs to the story, over the figure too: the studio, which
 * zooms with it on its own page, never hears of it here. The story learns of
 * the reader's hand as if the pointer were over its text, and beside it, where
 * the browser has nothing to scroll, goes along.
 */
function useWheelToStory(
  stage: { readonly current: HTMLElement | null },
  place: "side" | "band",
): void {
  useLayoutEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      event.stopPropagation();
      const story = document.querySelector<HTMLElement>('[role="log"] > div');
      if (event.ctrlKey || story === null) return;
      story.dispatchEvent(new WheelEvent("wheel", event));
      if (place === "band") return;
      const line = Number.parseFloat(getComputedStyle(story).lineHeight) || 24;
      const step = [1, line, story.clientHeight][event.deltaMode] ?? 1;
      story.scrollBy({ top: event.deltaY * step, behavior: "instant" });
    };
    element.addEventListener("wheel", onWheel, { capture: true, passive: true });
    return () => element.removeEventListener("wheel", onWheel, { capture: true });
  }, [stage, place]);
}

/** How far a finger goes before it is clear which way, in CSS pixels. */
const CLEAR = 8;

/**
 * A finger that turns the figure drifts up and down as it goes. Over a band,
 * which lies in the story, that must not read as the reader scrolling away
 * from a reply being written: the story hears of an up or down stroke only.
 */
function useTurnIsNoScroll(stage: { readonly current: HTMLElement | null }): void {
  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    let from: { x: number; y: number } | undefined;
    let scrolls = false;
    const onStart = (event: TouchEvent) => {
      const finger = event.touches[0];
      from = finger && { x: finger.clientX, y: finger.clientY };
      scrolls = false;
    };
    const onMove = (event: TouchEvent) => {
      const finger = event.touches[0];
      if (!(event.target instanceof HTMLCanvasElement) || !from || !finger || scrolls) return;
      if (!event.target.hasAttribute("data-story-scroll")) {
        event.stopPropagation();
        return;
      }
      const across = Math.abs(finger.clientX - from.x);
      const along = Math.abs(finger.clientY - from.y);
      scrolls = along >= CLEAR && along > across;
      if (!scrolls) event.stopPropagation();
    };
    const options = { capture: true, passive: true };
    element.addEventListener("touchstart", onStart, options);
    element.addEventListener("touchmove", onMove, options);
    return () => {
      element.removeEventListener("touchstart", onStart, options);
      element.removeEventListener("touchmove", onMove, options);
    };
  }, [stage]);
}
