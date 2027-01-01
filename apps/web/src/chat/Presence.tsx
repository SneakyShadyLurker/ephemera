import { useLayoutEffect, useRef, useState } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { useReducedMotion } from "@/app/reduced-motion.ts";
import { LamplightRim } from "@/components/lamplight.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { ChatFigureLink } from "../figure/FigureLink.tsx";
import { FullPortrait, Leaf, Portrait } from "../portraits/Portrait.tsx";
import { PortraitViewer } from "../portraits/PortraitViewer.tsx";
import { CastPanel } from "./Cast.tsx";
import { useCastVisible } from "./cast-ui.ts";
import { useChatCharacter } from "./character.ts";
import { StageSlot, useCharacterView, useStoryPortrait } from "./character-view.tsx";
import { type SceneColumn, SceneFrame, useSceneColumn } from "./Scene.tsx";
import { useChat } from "./session.ts";

/**
 * The portrait's column in each placement: the button under it takes the same width. Once the
 * story is wider than the prose's measure, the float grows into the width the measure leaves,
 * less the gap, up to its widest column. The float is never wider than a 2:3 leaf
 * `--portrait-tallest` high, so a short reply beside it stays in view.
 */
const COLUMN = {
  float:
    "w-[min(--spacing(28),calc(var(--portrait-tallest)*2/3))] desktop:w-[min(--spacing(40),calc(var(--portrait-tallest)*2/3))] @story-column/story:w-[min(clamp(--spacing(40),calc(100cqi-var(--container-story)-var(--gap-presence)),var(--container-portrait)),calc(var(--portrait-tallest)*2/3))]",
  band: "w-24",
} as const;

/**
 * The character, present once. Tablet and desktop: the portrait floats at the
 * head of the latest reply shown, or of the story while there is none, so
 * that reply's text wraps around it and it moves down the story with each new
 * reply; the header names the character. Phones: a band at the latest reply
 * that scrolls away, after which the header carries a small portrait; without
 * art, the name alone in the story face. The pending turn takes its place
 * immediately, without replaying an imported portrait's entrance.
 * On desktop the reply's pictures (Scene.tsx) develop inside the portrait's
 * frame, or in one of their own without a portrait. The cast's roster follows,
 * in the float's column or across the band, whenever it has someone to list,
 * portrait or not.
 * With the 3D figure chosen (character-view.tsx) and no room beside the
 * story for its stage, the stage opens the latest reply as a band, the
 * portrait at its start unless the figure stands alone.
 */
export function Presence({
  placement,
  anchorId,
  streaming = false,
}: {
  placement: "float" | "band";
  /** The reply it opens; absent at the head of a story without one. */
  anchorId?: string;
  streaming?: boolean;
}) {
  const character = useChatCharacter();
  const desktop = useFormFactor() === "desktop";
  const cast = useCastVisible();
  const portraitColumn = useRef<HTMLDivElement>(null);
  const { view, place, missing } = useCharacterView();
  const banded = place === "band";
  const framed = useStoryPortrait();
  const scenes = useSceneColumn(anchorId, framed);
  const below = useBelowPlate();
  const band = useReplyRoom(banded && !streaming);
  const inReply = anchorId !== undefined;
  if (character === undefined) return null;
  const name = character.name;

  const size = placement === "float" && desktop && !banded ? "full" : "fit";
  const art = character.portrait !== null && view !== "figure" && (
    // On phones the band's portrait drives the header's: its exit is a view timeline.
    <div
      className={cn(
        "portrait-frame relative isolate shrink-0",
        placement === "band" && "[view-timeline:--presence_block]",
      )}
    >
      {placement === "float" && !banded && <PortraitOrbit streaming={streaming} />}
      {/* A picture over it takes its place; the next reply brings it back. */}
      <div inert={framed && scenes !== null && scenes.arts.length > 0}>
        <PortraitViewer
          label={`Portrait of ${name}`}
          art={<FullPortrait id={character.id} version={character.portrait} shown={size} />}
          className={banded ? "stage-leaf" : COLUMN[placement]}
        >
          <Portrait
            id={character.id}
            name={character.name}
            version={character.portrait}
            size={size}
            className="shadow-leaf"
            // The chat's one portrait: there whenever the story is scrolled back to it.
            lazy={false}
          />
        </PortraitViewer>
      </div>
      {framed && scenes !== null && <SceneFrame scenes={scenes} />}
      {/* The reply's one light on tablet and desktop; phones carry it on the nameplate's hairline. */}
      {placement === "float" && !banded && <ReplyRim />}
    </div>
  );
  // On its band the portrait stands with the figure, and what is left of the presence follows.
  if (banded) {
    return (
      <>
        <div
          key={character.id}
          ref={band}
          data-presence=""
          data-stage-band={view}
          className="stage-band"
        >
          <StageSlot />
          {art && <div className="absolute inset-s-0 top-1/2 -translate-y-1/2">{art}</div>}
        </div>
        {placement === "band"
          ? cast && <CastPanel placement="band" />
          : (scenes !== null || cast) && (
              <div ref={below} data-presence="" className={cn(BESIDE, "grid gap-2", COLUMN.float)}>
                {scenes !== null && <OwnFrame scenes={scenes} />}
                {cast && <CastPanel placement="float" />}
              </div>
            )}
      </>
    );
  }
  const portrait = framed && art;

  // After the portrait's viewer in the tab order.
  const roster = placement === "float" && cast;
  const note = placement === "float" && missing !== null;
  const column = (portrait || scenes !== null || roster || note) && (
    <div ref={portraitColumn} className={cn("grid shrink-0 gap-2", COLUMN[placement])}>
      {portrait || (scenes !== null && <OwnFrame scenes={scenes} />)}
      {note && <FigureNote className="justify-self-center" />}
      {roster && <CastPanel placement="float" />}
    </div>
  );

  if (placement === "float") {
    return (
      column && (
        <div key={character.id} ref={below} data-presence="" className={BESIDE}>
          {column}
        </div>
      )
    );
  }
  if (inReply && portrait) {
    return (
      <div key={character.id} data-presence="" className="flex items-start gap-4 pb-4">
        {column}
        <div className="min-w-0 flex-1">
          <CastPanel placement="band" portraitColumn={portraitColumn} />
          {!cast && <MoonChart streaming={streaming} />}
          <FigureNote className="float-right" />
        </div>
      </div>
    );
  }
  const head = portrait ? (
    <div className="flex items-end gap-4">
      {column}
      <p
        aria-hidden="true"
        className={cn("min-w-0 wrap-break-word font-story text-band text-narration", BAND_NAME)}
      >
        {name}
      </p>
    </div>
  ) : (
    <p
      aria-hidden="true"
      className={cn("wrap-break-word font-story text-heading text-narration", BAND_NAME)}
    >
      {name}
    </p>
  );
  // The band's roster spans its whole width, under the portrait and the name.
  return (
    <div
      key={character.id}
      data-presence=""
      className={cn(!inReply && "-mt-2", portrait ? "pb-4" : "pb-3", cast && "touch:pb-1")}
    >
      {inReply ? column : head}
      <FigureNote className="-ml-2" />
      {cast && <CastPanel placement="band" />}
    </div>
  );
}

/**
 * The column beside a reply: on tablets the text wraps round it; on desktop,
 * a docked Session included, the prose keeps a column of its own and this one
 * stays under the stuck nameplate, one line or two (`useBelowPlate`), while a
 * long reply scrolls past.
 */
const BESIDE =
  "float-left mt-1 mr-8 mb-4 desktop:sticky desktop:top-[calc(1.25rem+var(--plate,1.75rem))] desktop:mr-(--gap-presence)";

/**
 * Where a figure was chosen and none is shown: the way to one. The chat asks
 * no model by itself, so a card nobody has measured leads to its figure's page.
 */
function FigureNote({ className }: { className: string }) {
  const id = useChatCharacter()?.id;
  const { missing, reopen } = useCharacterView();
  if (id === undefined || missing === null) return null;
  return missing === "unread" ? (
    <ChatFigureLink
      id={id}
      className={cn(buttonVariants({ variant: "link", size: "text" }), "arrive", className)}
    >
      Set up the figure
    </ChatFigureLink>
  ) : (
    <div className={cn("arrive grid justify-items-center text-center", className)}>
      <p className="text-note text-reed">The 3D preview stopped.</p>
      <Button size="text" onClick={reopen}>
        Show the figure
      </Button>
    </div>
  );
}

/**
 * When Session moves the figure over a short reply, fit both under the
 * nameplate without moving the reader. A long reply keeps a full-size
 * figure to scroll back to. Never chase the growing text during a stream.
 */
function useReplyRoom(enabled: boolean) {
  const [band, setBand] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!band || !enabled) return;
    const turn = band.closest<HTMLElement>("[data-message]");
    const story = turn?.closest<HTMLElement>('[role="log"] > div');
    const frame = story?.firstElementChild;
    if (!turn || !story || !frame) return;
    const measureRoom = () => {
      const style = getComputedStyle(frame);
      const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      const rest = turn.getBoundingClientRect().height - band.getBoundingClientRect().height;
      const room = Math.floor(story.clientHeight - padding - rest);
      // Below 13rem there's too little figure left above the camera controls.
      const next = room >= 13 * Number.parseFloat(style.fontSize) ? `${room}px` : "";
      if (band.style.getPropertyValue("--room") !== next) band.style.setProperty("--room", next);
    };
    measureRoom();
    // Fit on placement, reply completion and changes to the story viewport.
    // Following the turn's own height would resize the canvas on every
    // frame of a reasoning disclosure and every line of an edit.
    const observer = new ResizeObserver(measureRoom);
    observer.observe(story);
    return () => {
      observer.disconnect();
      band.style.removeProperty("--room");
    };
  }, [band, enabled]);
  return setBand;
}

/** Tells the column how tall the nameplate over it is, as `--plate`; a long name wraps to two lines. */
function useBelowPlate() {
  const [column, setColumn] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const plate = column?.closest("[data-message]")?.querySelector("[data-speaker]");
    if (!column || !plate) return;
    const place = () =>
      column.style.setProperty("--plate", `${plate.getBoundingClientRect().height}px`);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(plate);
    return () => observer.disconnect();
  }, [column]);
  return setColumn;
}

/** A frame that holds pictures alone, at the portrait's size. */
function OwnFrame({ scenes }: { scenes: SceneColumn }) {
  return (
    <div className="portrait-frame relative isolate aspect-[2/3] rounded-lg bg-surface">
      <SceneFrame scenes={scenes} />
    </div>
  );
}

/** Beside an earlier reply: the pictures of it, like a plate in a book. */
export function PictureColumn({ anchorId }: { anchorId: string }) {
  const scenes = useSceneColumn(anchorId, false);
  const below = useBelowPlate();
  if (scenes === null) return null;
  return (
    <div ref={below} data-pictures="" className={cn(BESIDE, COLUMN.float)}>
      <OwnFrame scenes={scenes} />
    </div>
  );
}

/** Let short replies finish their glint. A retry restarts only the art, and a hidden tab drops it. */
function useOrbitGlint(streaming: boolean) {
  const reduced = useReducedMotion();
  const previous = useRef(false);
  const [run, setRun] = useState(0);
  useLayoutEffect(() => {
    const starting = streaming && !previous.current;
    previous.current = streaming;
    if (reduced || document.hidden) setRun(0);
    else if (starting) setRun((current) => current + 1);
  }, [streaming, reduced]);
  useLayoutEffect(() => {
    if (!run) return;
    const cancel = () => setRun(0);
    document.addEventListener("visibilitychange", cancel);
    return () => document.removeEventListener("visibilitychange", cancel);
  }, [run]);
  return { run, lit: run ? "" : undefined, finish: () => setRun(0) };
}

/** Only the ends of the orbit show beyond the 2:3 portrait. The art itself stays untouched. */
function PortraitOrbit({ streaming }: { streaming: boolean }) {
  const glint = useOrbitGlint(streaming);
  return (
    <svg
      key={glint.run}
      data-orbit-lit={glint.lit}
      viewBox="0 0 240 300"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="pointer-events-none absolute -left-[10%] -z-(--z-raised) h-full w-[120%] overflow-visible text-dusk-line"
    >
      <g transform="rotate(-31 120 150)" stroke="currentColor">
        <ellipse cx="120" cy="150" rx="131" ry="46" opacity=".53" />
        <ellipse cx="120" cy="150" rx="135" ry="51" opacity=".48" strokeDasharray="1 4" />
      </g>
      <g fill="currentColor">
        <path data-orbit-star="" d="M10 173q1 9 8 10-7 1-8 10-1-9-8-10 7-1 8-10Z" />
        <path
          data-orbit-star=""
          onAnimationEnd={glint.finish}
          d="M231 107q1 8 7 9-6 1-7 9-1-8-7-9 6-1 7-9Z"
        />
        <circle cx="7" cy="165" r="1.5" />
        <circle cx="232" cy="135" r="1.5" />
        <circle cx="226" cy="143" r="1" />
      </g>
    </svg>
  );
}

const MOON_ORBIT = "M3 103C77 132 181 106 224 22";

/** The phone band's open sky belongs to the cast as soon as the roster has anything to say. */
function MoonChart({ streaming }: { streaming: boolean }) {
  const glint = useOrbitGlint(streaming);
  return (
    <svg
      key={glint.run}
      data-orbit-lit={glint.lit}
      viewBox="0 0 240 144"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="moon-chart pointer-events-none h-36 w-full text-dusk-line"
    >
      <g stroke="currentColor" strokeWidth=".8">
        <path opacity=".36" d={MOON_ORBIT} />
        <path
          data-orbit-glint=""
          opacity="0"
          d={MOON_ORBIT}
          pathLength="100"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray="5 106"
        />
        <path opacity=".36" d="M87 31a49 49 0 1 1-8 66" />
        <circle cx="120" cy="68" r="42" strokeDasharray="1 4" opacity=".62" />
        <path opacity=".42" d="m9 64 28-29 21 24 31-10m74 40 22 17 20-30 27 9" />
      </g>
      <g fill="currentColor">
        <path d="M131 42a28 28 0 1 0 14 36 19.5 19.5 0 0 1-14-36Z" opacity=".72" />
        <path d="M136 49q1 10 9 11-8 1-9 11-1-10-9-11 8-1 9-11ZM37 24q1 10 9 11-8 1-9 11-1-10-9-11 8-1 9-11Zm168 44q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8Z" />
        <circle cx="9" cy="64" r="1.5" />
        <circle cx="58" cy="59" r="2.5" />
        <circle cx="89" cy="49" r="1.75" />
        <circle cx="163" cy="89" r="1.5" />
        <circle cx="185" cy="106" r="2.5" />
        <circle cx="232" cy="85" r="1.5" />
        <circle data-orbit-star="" onAnimationEnd={glint.finish} cx="224" cy="22" r="2.5" />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          d="M25 93h0m31-11h0m42 45h0m51-111h0m34 20h0m9 13h0m20 70h0m-65-57h0"
        />
      </g>
    </svg>
  );
}

/**
 * The band's name gives way, as the header's title does, while a turn of the
 * character's names them in the story (Thread's NameShown), so a name never
 * shows twice; it keeps its room, so nothing below moves.
 */
const BAND_NAME =
  "transition-opacity duration-(--duration-quick) ease-fade [[data-name-shown]_&]:opacity-0";

/**
 * The floating portrait's rim: busy while a reply (or Write for me's
 * draft) is written, closing when that generation completes and fading when
 * it is stopped or fails; a still faint ring while
 * the owner writes in the composer.
 */
function ReplyRim() {
  const writing = useChat((state) => state.generating);
  const settled = useChat((state) => state.generationEnd === "complete");
  return <LamplightRim busy={writing} settled={settled} listen />;
}

/**
 * The phone header's small portrait: it fades in as the band's portrait
 * leaves view, driven by scrolling alone, in a reserved slot. On a narrow
 * header it gives that slot to the name while no nameplate in view says it.
 */
export function HeaderPortrait() {
  const character = useChatCharacter();
  if (character?.portrait == null) return null;
  return (
    <span
      aria-hidden="true"
      data-presence-header=""
      className="presence-in relative isolate shrink-0 @max-[24rem]/chat:hidden @max-[30rem]/chat:[main:not([data-name-shown])_&]:hidden"
    >
      <Leaf id={character.id} name={character.name} version={character.portrait} className="w-8" />
    </span>
  );
}
