import { imagePromptModelOf } from "@ephemera/core";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { useShallow } from "zustand/shallow";
import { useFormFactor } from "@/app/form-factor.ts";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { NextIcon, PreviousIcon, SceneIcon, StopIcon } from "@/components/icons";
import { LamplightRim } from "@/components/lamplight.tsx";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { ArtCanvas } from "../creator/ArtCanvas.tsx";
import { artFailureReason, artProgress, artSkippedReason } from "../creator/progress.ts";
import { PortraitViewer } from "../portraits/PortraitViewer.tsx";
import { useSetting } from "../settings/settings.ts";
import { useChatCharacter } from "./character.ts";
import type { ScenePhoto } from "./photo-offer.ts";
import { usePictureSteps } from "./ScenePictures.tsx";
import { type SceneBitmap, useSceneBitmap } from "./scene-bitmap.ts";
import { captionOf } from "./scene-caption.ts";
import { onItsWay, type SceneItem, type ScenePassage, type SceneRun } from "./scene-slice.ts";
import { chatStore, useChat } from "./session.ts";
import { type ChatState, shownReply } from "./store.ts";

/*
 * Picture this scene in the thread (PRINCIPLES.md 1). On desktop the picture
 * belongs to the story's picture column: it develops inside the portrait's own
 * frame, so nothing moves while it is painted or when it lands, and stays
 * beside the reply it shows once the portrait has moved on. A photo the story
 * tells of is part of the story, never in the portrait's place: it follows the
 * turn, as every picture does on narrower pages and after a line of the
 * owner's: one row while it is painted, then a plate that fits the visible
 * story. The lamp's light travels the rim (closing when it is done) and a thin
 * dusk line measures the steps; the picture develops out of blur once, and a
 * quick fade brings it back after it was scrolled away. Its bytes are drawn
 * from memory onto a canvas, never given a URL, and decoded only while the
 * picture is within a viewport of view, so many pictures never hold many
 * bitmaps.
 */

/** The item's stage line, which the button names as its description while it runs. */
const stageId = (id: string) => `scene-stage-${id}`;

/** A picture shown before comes back with a quick fade, not the develop. */
const QUICK_FADE = "fade-quick";

/** The small controls beside a stage or a caption: quiet, at the caption's size. */
const CONTROL = "h-8 px-2 text-note touch:h-11";
/** The steps between one reply's pictures. */
const STEP = "size-8 rounded-full touch:size-11";

/**
 * The press whose picture brings itself into view once, if it is out of
 * view. `focus`: the pressed button leaves as the picture's place arrives, so
 * keyboard focus goes on to it, which stays however the run ends; Stop is next.
 */
let revealing: { id: string; focus: boolean } | null = null;

/**
 * The picture stopped by its own Stop, whose focus goes on to Paint it again:
 * a place that leaves with the run hands it to the one that takes over. It
 * holds for that one change; a picture of another alternate leaves with Stop,
 * and focus goes to the turn it stood under.
 */
let stoppedHere: string | null = null;

function stopHere(id: string, stop: HTMLElement, onStop: () => void) {
  let turn = stop.closest("[data-scene]")?.previousElementSibling ?? null;
  while (turn !== null && !turn.matches("[data-message]")) turn = turn.previousElementSibling;
  stoppedHere = id;
  flushSync(onStop);
  if (stoppedHere !== id) return;
  stoppedHere = null;
  if (document.activeElement !== document.body || !(turn instanceof HTMLElement)) return;
  const action = turn.querySelector<HTMLElement>("[data-reply-actions] button");
  // A turn being written has no actions yet: the turn itself holds the place.
  if (action === null) turn.tabIndex = -1;
  (action ?? turn).focus({ preventScroll: true });
}

/** Why a picture failed, in a sentence. */
const failure = (run: Extract<SceneRun, { status: "failed" }>): string =>
  artFailureReason(run.code, "picture");

/** Why ComfyUI was not asked, in a sentence. */
const skipped = (run: Extract<SceneRun, { status: "skipped" }>): string =>
  artSkippedReason(run.reason, "picture");

/**
 * What a press needs, read by both buttons that ask for a picture: a saved
 * ComfyUI address, the model its image prompt goes to as pictureScene
 * resolves it, the picture on its way, and a chat that writes no reply and,
 * for a picture of its `story`, shows a turn. A portrait needs none.
 */
export function useScenePress({ story = true }: { story?: boolean } = {}) {
  const address = useSetting((settings) => settings.comfyuiBaseUrl);
  const model = useSetting((settings) =>
    imagePromptModelOf(null, settings.imagePromptModel, settings.model),
  );
  // A picture is always of the chat's character: a chat without one has none to offer.
  const chosen = useSetting((settings) => settings.characterId !== null);
  const running = useChat((state) => state.scenes.find((item) => onItsWay(item.run))?.id);
  const ready = useChat(
    (state) => !state.generating && (!story || state.messages.length > state.memory.horizon),
  );
  return {
    offered: address !== "" && chosen,
    disabled: !ready || model === null || running !== undefined,
    describedBy: running === undefined ? undefined : stageId(running),
  };
}

/** Asks for a picture, of the moment or of what `of` names, and has its place bring itself into view. */
export function pressScene(of: { photo?: ScenePhoto; passage?: ScenePassage } = {}, focus = false) {
  const before = chatStore.getState().scenes.at(-1);
  if (of.passage !== undefined) chatStore.getState().picturePassage(of.passage);
  else chatStore.getState().pictureScene(of.photo);
  const added = chatStore.getState().scenes.at(-1);
  if (added !== undefined && added !== before) revealing = { id: added.id, focus };
}

/**
 * In the reply's action row: one picture of the moment per press, asked for
 * where the reading ends. Hidden while no ComfyUI address is saved; held
 * while a reply or a picture is on its way. The name is always the whole
 * action; `icon` and `label` say what the row has room for.
 */
export function SceneButton({
  className,
  icon,
  label,
}: {
  className: string;
  icon?: string;
  label?: string;
}) {
  const { offered, disabled, describedBy } = useScenePress();
  if (!offered) return null;
  return (
    <Tooltip label="Picture this scene">
      <Button
        variant="quiet"
        aria-label="Picture this scene"
        aria-describedby={describedBy}
        disabled={disabled}
        focusableWhenDisabled
        onClick={() => pressScene()}
        className={className}
      >
        <SceneIcon size={16} className={icon} />
        <span className={label}>Picture</span>
      </Button>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Where a message's pictures go.

const NO_ITEMS: readonly SceneItem[] = [];

interface ScenePlaces {
  /** In the picture column's frame: the finished pictures, and a newer try still without one. */
  column: { arts: readonly SceneItem[]; trying: SceneItem | undefined } | null;
  /** After the turn, in the order they were asked for. */
  below: readonly SceneItem[];
}

/**
 * Where a message's pictures go, `shown` being the alternate it shows (null
 * for a line of the owner's). A picture shows with its own alternate alone;
 * one still on its way keeps its row and Stop whichever is shown. A developed
 * photo always follows the turn. The column takes a reply's other pictures
 * when it has a frame for them: the portrait's, a finished picture's own, or
 * one reserved while the first is painted. A try that brought nothing, with no
 * frame to say so in, says it after the turn, so no empty frame is ever left.
 */
export function placeScenes(
  items: readonly SceneItem[],
  { shown, column, portrait }: { shown: string | null; column: boolean; portrait: boolean },
): ScenePlaces {
  const visible = items.filter(
    (item) => item.replyId === null || item.replyId === shown || onItsWay(item.run),
  );
  const own = column
    ? visible.filter(
        (item) =>
          item.replyId !== null && item.replyId === shown && item.request.photo === undefined,
      )
    : NO_ITEMS;
  const newest = own.at(-1);
  if (newest === undefined) return { column: null, below: visible };
  const arts = own.filter((item) => item.png !== undefined);
  const trying = newest.png === undefined ? newest : undefined;
  if (!portrait && arts.length === 0 && !onItsWay(newest.run)) {
    return { column: null, below: visible };
  }
  return { column: { arts, trying }, below: visible.filter((item) => !own.includes(item)) };
}

/** `placeScenes` for the message `anchorId` as the chat stands. */
function placesOf(
  state: ChatState,
  anchorId: string | undefined,
  { column, portrait }: { column: boolean; portrait: boolean },
): ScenePlaces {
  if (anchorId === undefined || state.scenes.length === 0) return { column: null, below: NO_ITEMS };
  const message = state.messages.find((other) => other.id === anchorId);
  return placeScenes(
    state.scenes.filter((item) => item.anchorId === anchorId),
    { shown: message?.role === "assistant" ? shownReply(message).id : null, column, portrait },
  );
}

const NO_IDS: readonly string[] = [];
const idsOf = (items: readonly SceneItem[] | undefined) =>
  items === undefined || items.length === 0 ? NO_IDS : items.map((item) => item.id);

/** What a reply's picture column holds; null while it has no picture, finished or tried. */
export interface SceneColumn {
  arts: readonly string[];
  trying: string | null;
}

/** The pictures in the column of the reply `anchorId`, whose frame may hold the `portrait`. */
export function useSceneColumn(
  anchorId: string | undefined,
  portrait: boolean,
): SceneColumn | null {
  const column = useFormFactor() === "desktop";
  const arts = useChat(
    useShallow((state) => idsOf(placesOf(state, anchorId, { column, portrait }).column?.arts)),
  );
  const trying = useChat(
    (state) => placesOf(state, anchorId, { column, portrait }).column?.trying?.id ?? null,
  );
  return arts.length === 0 && trying === null ? null : { arts, trying };
}

/** Of the pictures after a turn, those a Continue of it sets aside until it ends. */
const aside = (below: readonly SceneItem[]) => below.filter((item) => !onItsWay(item.run));

/** Whether pictures after the newest turn step aside while it is continued, so they come back under it. */
export const stepsAside = (state: ChatState, place: { column: boolean; portrait: boolean }) =>
  aside(placesOf(state, state.messages.at(-1)?.id, place).below).length > 0;

/**
 * The pictures that follow the message `anchorId` in the thread, in the order
 * they were asked for. While its reply is continued they step aside, so the
 * words being written end the story; Thread keeps the reader's place as they
 * come back.
 */
export function SceneItems({
  anchorId,
  enter,
  portrait,
}: {
  anchorId: string;
  enter: boolean;
  /** Whether this turn's column shows the character's portrait. */
  portrait: boolean;
}) {
  const column = useFormFactor() === "desktop";
  const ids = useChat(
    useShallow((state) => {
      const { below } = placesOf(state, anchorId, { column, portrait });
      const continued =
        state.generationMode === "continue" && state.messages.at(-1)?.id === anchorId;
      const gone = continued ? aside(below) : NO_ITEMS;
      return idsOf(below.filter((item) => !gone.includes(item)));
    }),
  );
  return ids.map((id) => <SceneBelow key={id} id={id} enter={enter} />);
}

// ---------------------------------------------------------------------------
// One picture.

/** An item in the story, decoded while its place is near the view. */
function useSceneItem(id: string, place: RefObject<HTMLElement | null>) {
  useRevealOnce(id, place);
  return useScene(id, useNearView(place));
}

/** An item with what drawing and steering it take; null once it is gone. */
export function useScene(id: string, near: boolean): SceneProps | null {
  const item = useChat((state) => state.scenes.find((scene) => scene.id === id));
  const character = useChatCharacter();
  const decoded = useSceneBitmap(item?.png, near);
  if (item === undefined) return null;
  const { getState } = chatStore;
  return {
    id,
    run: item.run,
    caption: captionOf(item, character?.name),
    decoded,
    onStop: () => getState().stopScene(),
    onRetry: () => getState().retryScene(id),
    onHide: () => getState().hideScene(id),
  };
}

export interface SceneProps {
  id: string;
  run: SceneRun;
  caption: string;
  decoded: SceneBitmap;
  onStop: () => void;
  onRetry: () => void;
  onHide: () => void;
}

const isShown = ({ run, decoded }: Pick<SceneProps, "run" | "decoded">) =>
  run.status === "complete" && decoded.status !== "failed";

/** The finished picture in its place, which opens the chat's album at it; it develops once. */
export function Picture({ scene, className }: { scene: SceneProps; className?: string }) {
  const { caption: label, decoded } = scene;
  const own = decoded.status === "ready" && (
    <ArtCanvas bitmap={decoded.bitmap} label={label} className="absolute inset-0" />
  );
  const album = usePictureSteps(scene.id, own);
  if (decoded.status !== "ready") return null;
  return (
    <PortraitViewer
      label={label}
      closeLabel="Close the picture"
      {...album}
      className={cn("absolute inset-0 w-full overflow-hidden", className)}
    >
      <ArtCanvas
        bitmap={decoded.bitmap}
        label={label}
        className={decoded.fresh ? "develop-in" : QUICK_FADE}
      />
    </PortraitViewer>
  );
}

/** The steps measured along a place's foot. */
function StepLine({ run }: { run: SceneRun }) {
  const line = run.status === "running" ? artProgress(run, "picture")?.line : undefined;
  if (typeof line !== "number") return null;
  return (
    <span
      aria-hidden="true"
      className="absolute inset-x-0 bottom-0 h-px origin-left bg-dusk transition-[scale] duration-(--duration-panel-in) ease-spring motion-reduce:transition-none"
      style={{ scale: `${Math.min(1, Math.max(0, line))} 1` }}
    />
  );
}

/**
 * What a picture still without its art says: its stage with the step count,
 * or why there is none, and its controls. The stage and a failure are said
 * politely from a live region in place before the words arrive; the step
 * count is there to read, never announced.
 */
export function SceneStatus({ scene, className }: { scene: SceneProps; className?: string }) {
  const { id, run, decoded, onStop, onRetry, onHide } = scene;
  const progress = artProgress(run, "picture");
  const retry = useRef<HTMLButtonElement>(null);
  // Stop leaves with focus: it moves to Paint it again, which takes its place, here or below. The
  // browser would centre a button on the edge of view, which the story reads as scrolling away.
  useLayoutEffect(() => {
    if (stoppedHere !== id || run.status === "running" || run.status === "waiting") return;
    stoppedHere = null;
    retry.current?.focus({ preventScroll: true });
  }, [id, run.status]);

  let line: ReactNode = null;
  let live = "";
  let controls: "stop" | "retry" | "hide" = "hide";
  if (run.status === "running") {
    live = progress?.label ?? "";
    line = (
      <span className="grid gap-0.5">
        <span id={stageId(id)} aria-hidden="true" className="text-ink">
          <span key={live} className="change-arrive">
            {live}
          </span>
        </span>
        {/* Eases in with each stage; a count or a place in line then changes in place. */}
        {progress?.detail !== undefined && (
          <span key={live} className="text-reed tabular-nums change-arrive">
            {progress.detail}
          </span>
        )}
      </span>
    );
    controls = "stop";
  } else if (run.status === "waiting") {
    live = "Waiting for sign-in";
    line = (
      <span id={stageId(id)} aria-hidden="true" className="text-ink">
        {live}
      </span>
    );
    controls = "stop";
  } else if (run.status === "skipped") {
    live = `ComfyUI is not ready. ${skipped(run)}`;
    line = (
      <span aria-hidden="true" className="grid gap-0.5">
        <span className="text-ink">ComfyUI is not ready</span>
        <span className="text-pretty text-reed">{skipped(run)}</span>
      </span>
    );
    controls = "retry";
  } else if (run.status === "stopped") {
    line = <span className="text-reed">Stopped</span>;
    controls = "retry";
  } else if (run.status === "failed") {
    live = `The picture failed. ${failure(run)}`;
    line = (
      <span aria-hidden="true" className="text-pretty text-ink">
        The picture <span className="text-ember">failed</span>. {failure(run)}
      </span>
    );
    controls = "retry";
  } else if (decoded.status === "failed") {
    live = "The picture could not be shown";
    line = (
      <span aria-hidden="true" className="text-ink">
        {live}
      </span>
    );
  }
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-4 text-note", className)}>
      <p className="min-w-0 py-1">
        {/* In place before its words arrive, so the first stage is said. */}
        <span role="status" className="sr-only">
          {live}
        </span>
        {line}
      </p>
      <div className="-mx-2 flex shrink-0 flex-wrap items-center">
        {controls === "stop" && (
          <Button
            variant="quiet"
            aria-label="Stop the picture"
            className={CONTROL}
            onClick={(event) => stopHere(id, event.currentTarget, onStop)}
          >
            <StopIcon size={16} />
            Stop
          </Button>
        )}
        {controls === "retry" && (
          <Button ref={retry} variant="quiet" className={CONTROL} onClick={onRetry}>
            Paint it again
          </Button>
        )}
        {controls !== "stop" && (
          <Button
            variant="quiet"
            aria-label="Hide this picture"
            className={CONTROL}
            onClick={onHide}
          >
            Hide
          </Button>
        )}
      </div>
    </div>
  );
}

const busyWith = (run: SceneRun) => run.status === "running";

/**
 * A picture over the column's frame, whatever the frame holds: the art fills
 * it, and a try still without one speaks from a small plate at its foot.
 */
export function SceneInFrame({
  scene,
  placeRef,
}: {
  scene: SceneProps;
  placeRef?: RefObject<HTMLDivElement | null>;
}) {
  const shown = isShown(scene);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls; this holds a picture.
    <div
      ref={placeRef}
      data-scene=""
      data-status={scene.run.status}
      role="group"
      aria-label="Picture"
      tabIndex={-1}
      className={cn("absolute inset-0 rounded-lg", !shown && "pointer-events-none")}
    >
      {shown ? (
        <Picture scene={scene} />
      ) : (
        <SceneStatus
          scene={scene}
          className="pointer-events-auto absolute inset-x-2 bottom-2 max-h-[calc(100%-1rem)] overflow-y-auto rounded-md bg-canvas px-2.5 py-1.5 shadow-leaf"
        />
      )}
      <StepLine run={scene.run} />
      <LamplightRim busy={busyWith(scene.run)} settled={scene.run.status === "complete"} />
    </div>
  );
}

/**
 * The column's pictures over whatever its frame holds: one finished picture
 * at a time, the newest first, the others a step away, and over them the try
 * still without one.
 */
export function SceneFrame({ scenes: { arts, trying } }: { scenes: SceneColumn }) {
  const newest = arts.at(-1);
  // A step back holds until another picture lands, which then shows.
  const [picked, setPicked] = useState<{ id: string; newest: string | undefined } | null>(null);
  const shown =
    picked !== null && picked.newest === newest && arts.includes(picked.id) ? picked.id : newest;
  const at = shown === undefined ? -1 : arts.indexOf(shown);
  const step = (by: number) => {
    const id = arts[at + by];
    if (id !== undefined) setPicked({ id, newest });
  };
  return (
    <>
      {shown !== undefined && <SceneInColumn key={shown} id={shown} />}
      {trying !== null && <SceneInColumn key={trying} id={trying} />}
      {arts.length > 1 && (
        <fieldset className="absolute top-2 right-2 flex items-center rounded-full bg-canvas shadow-leaf">
          <legend className="sr-only">Pictures of this reply</legend>
          <Button
            size="icon"
            aria-label="Previous picture"
            disabled={at === 0}
            focusableWhenDisabled
            onClick={() => step(-1)}
            className={STEP}
          >
            <PreviousIcon size={16} />
          </Button>
          <span className="text-meta text-reed tabular-nums">
            <span aria-hidden="true">
              {at + 1} / {arts.length}
            </span>
            <span className="sr-only">
              Picture {at + 1} of {arts.length}
            </span>
          </span>
          <Button
            size="icon"
            aria-label="Next picture"
            disabled={at === arts.length - 1}
            focusableWhenDisabled
            onClick={() => step(1)}
            className={STEP}
          >
            <NextIcon size={16} />
          </Button>
        </fieldset>
      )}
    </>
  );
}

/** One of the column's pictures, by its id. */
function SceneInColumn({ id }: { id: string }) {
  const place = useRef<HTMLDivElement>(null);
  const scene = useSceneItem(id, place);
  return scene === null ? null : <SceneInFrame scene={scene} placeRef={place} />;
}

function SceneBelow({ id, enter }: { id: string; enter: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  const scene = useSceneItem(id, place);
  return scene === null ? null : <SceneView {...scene} enter={enter} placeRef={place} />;
}

/** As wide as the page allows while the whole picture and its caption fit the visible story. */
const PLATE = "w-[min(100%,32rem,calc(var(--picture-tallest)*2/3))]";

/**
 * A picture after its turn: one row while it is painted or when it brought
 * nothing, then the plate with its caption. The row takes the story's room
 * for a line, never for a picture that is not there yet.
 */
export function SceneView({
  enter = true,
  placeRef,
  ...scene
}: SceneProps & {
  enter?: boolean;
  placeRef?: RefObject<HTMLDivElement | null>;
}) {
  const shown = isShown(scene);
  return (
    <li
      data-scene=""
      data-status={scene.run.status}
      className={cn("grid justify-items-start gap-2.5", enter && "surface-in")}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls; this holds a picture. */}
      <div
        ref={placeRef}
        role="group"
        aria-label="Picture"
        tabIndex={-1}
        className={cn(
          "relative isolate rounded-lg",
          shown ? cn(PLATE, "aspect-[2/3] bg-surface") : "w-full max-w-lg bg-surface",
        )}
      >
        {shown ? (
          <Picture scene={scene} className="rounded-lg" />
        ) : (
          <SceneStatus scene={scene} className="px-3.5 py-1.5" />
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] border border-control-edge/35"
        />
        <StepLine run={scene.run} />
        <LamplightRim busy={busyWith(scene.run)} settled={scene.run.status === "complete"} />
      </div>
      {shown && (
        <p
          aria-hidden={scene.decoded.status === "ready" ? true : undefined}
          className="text-meta text-reed"
        >
          {scene.caption}
        </p>
      )}
    </li>
  );
}

/** Whether the plate is within one viewport of the story's view, measured by its scroller. */
function useNearView(ref: RefObject<HTMLElement | null>): boolean {
  const { scrollRef } = useStickToBottomContext();
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry !== undefined) setNear(entry.isIntersecting);
      },
      { root: scrollRef.current, rootMargin: "100% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, scrollRef]);
  return near;
}

/**
 * The place a press opened comes into view once, its stage and Stop
 * included, unless it is already in full view; progress never scrolls. A
 * picture that ends the story is followed as it lands: the press asked for it.
 */
function useRevealOnce(id: string, ref: RefObject<HTMLElement | null>) {
  const { scrollRef, scrollToBottom } = useStickToBottomContext();
  useEffect(() => {
    if (revealing?.id !== id) return;
    const { focus } = revealing;
    revealing = null;
    // The whole item after a turn; in the column, the frame alone, not the reply it stands beside.
    const element = ref.current?.closest("li[data-scene]") ?? ref.current;
    const scroller = scrollRef.current;
    if (focus) ref.current?.focus({ preventScroll: true });
    if (element == null || scroller === null) return;
    if (element.matches("li[data-scene]:last-child")) {
      void scrollToBottom(scrollBehavior());
      return;
    }
    const rect = element.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (rect.top >= view.top && rect.bottom <= view.bottom) return;
    element.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  }, [id, ref, scrollRef, scrollToBottom]);
}
