import { CREATOR_ART, CREATOR_LIMITS, imagePromptModelOf } from "@ephemera/core";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { GLIDE } from "@/app/glide.ts";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { startViewTransitionSafe } from "@/app/view-transition.ts";
import { RegenerateIcon, StopIcon } from "@/components/icons";
import { ModelSelect } from "@/components/model-select";
import { ReasoningSelect, useEffortChoice } from "@/components/reasoning-select";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, SUMMARY_LINE } from "@/components/ui/disclosure";
import { cn } from "@/lib/cn";
import { isComposing } from "@/lib/keys.ts";
import { charLimit } from "@/lib/text";
import { useModelOptions } from "../api.ts";
import { LEAF_EDGE, PORTRAIT_TRANSITION } from "../portraits/Portrait.tsx";
import { PortraitViewer } from "../portraits/PortraitViewer.tsx";
import { REASONING_LABELS } from "../presets/labels.ts";
import { useSetting } from "../settings/settings.ts";
import { COMPACT_LABEL, REQUEST_FIELD } from "../sheet/fields.ts";
import { ArtCanvas } from "./ArtCanvas.tsx";
import { ART_TRANSITION, type DecodedBatch } from "./art.ts";
import {
  shownBefore,
  useArtBatch,
  useArtFrame,
  useArtSession,
  useArtSessionHost,
} from "./art-session.tsx";
import { type ArtRun, arrivedOf, artInFlight } from "./art-slice.ts";
import { CardFrame, FRAME_GLIDE, NameLeaf } from "./CardLayout.tsx";
import { CompositionChoice } from "./CompositionChoice.tsx";
import { stepOption } from "./choice.ts";
import { LookChoice } from "./LookChoice.tsx";
import { WorkflowName } from "./OptionsSummary.tsx";
import { artFailureReason, artProgress, artSkippedReason } from "./progress.ts";
import { WorkflowSelect } from "./WorkflowSelect.tsx";

/*
 * The art of one session, in regions its host lays out (art-session.tsx):
 * the chosen portrait in the 2:3 frame, the four as a selectable group whose
 * places are held while they arrive, the owner's direction for the next batch
 * with New art, its choices, and the run's status. `ArtStack` is
 * the showcase's layout of them; without art, a compact typographic
 * presence. The reveal is the one orchestrated moment: the frame develops
 * from the glow (styles.css `develop-in`), the room leans toward the chosen
 * portrait's hue from 120 ms, and the alternates fade in together from
 * 300 ms (`alternates-in`), a later one as it arrives. A batch revealed before arrives with a quick
 * fade instead. Focus never moves when the art arrives.
 */

/** Alternative text from the card; a portrait keeps its number while the others arrive. */
const portraitLabel = (name: string, index: number) =>
  `Portrait of ${name}, option ${index + 1} of ${CREATOR_ART.count}`;

/** The technical reason behind "Portraits unavailable", on request. */
function artReason(art: ArtRun | null, unreadable: boolean): string {
  if (unreadable) return "The images arrived but could not be read.";
  if (art?.status === "failed") return artFailureReason(art.code, "portraits");
  if (art?.status === "skipped") return artSkippedReason(art.reason, "portraits");
  return "";
}

/** A batch shown before arrives at once, with a quick fade. */
const QUICK_FADE = "fade-quick";

/** The places of the four, whichever hold a portrait. */
const PLACES = Array.from({ length: CREATOR_ART.count }, (_, index) => index);

/**
 * The four as one group: arrow keys move the choice, and the choice morphs
 * into the frame. A portrait still on its way holds its place with a quiet
 * empty leaf, so none moves as another arrives; one that never came leaves
 * its place blank. The group stays the same element across batches.
 */
function Alternates({
  places,
  held,
  batch,
  name,
  selected,
  locked,
  revealed,
  onChoose,
  className,
}: {
  places: DecodedBatch["places"];
  /** Portraits are on their way to the places without one. */
  held: boolean;
  batch: number;
  name: string;
  selected: number;
  locked: boolean;
  revealed: boolean;
  onChoose: (index: number, option: HTMLElement) => void;
  className?: string | undefined;
}) {
  const group = useRef<HTMLDivElement>(null);
  const ready = PLACES.filter((index) => places[index]?.status === "ready");
  // The choice's own decode can still be under way: the group's stop is then its first portrait.
  const stop = ready.includes(selected) ? selected : (ready[0] ?? 0);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = stepOption(event.key, ready.indexOf(stop), ready.length);
    const next = step === undefined ? undefined : ready[step];
    if (next === undefined || locked) return;
    event.preventDefault();
    const target = group.current?.querySelector<HTMLElement>(`[data-option="${next}"]`);
    if (!target) return;
    onChoose(next, target);
    target.focus();
  };
  return (
    <div
      ref={group}
      {...(ready.length > 0 && {
        role: "radiogroup",
        "aria-label": "Portraits",
        "aria-disabled": locked || undefined,
        onKeyDown,
      })}
      className={cn("grid w-full grid-cols-4 gap-2", className)}
    >
      {PLACES.map((index) => {
        const place = places[index] ?? null;
        const waiting = place === null ? held : place.status === "decoding";
        return (
          <div
            key={index}
            data-place={place?.status === "ready" ? undefined : waiting ? "held" : "blank"}
            className={cn(
              "relative aspect-[2/3] rounded-xs",
              // Kept under a portrait while it fades in.
              (waiting || place?.status === "ready") && "bg-surface",
              waiting && cn(LEAF_EDGE, QUICK_FADE),
            )}
          >
            {place?.status === "ready" && (
              // biome-ignore lint/a11y/useSemanticElements: the choice changes inside a view transition set up first, which a native radio's own checking would run ahead of.
              <button
                // A new batch's portrait arrives; it never swaps under the old one's button.
                key={batch}
                type="button"
                role="radio"
                data-option={index}
                aria-checked={index === selected}
                aria-label={portraitLabel(name, index)}
                tabIndex={index === stop ? 0 : -1}
                disabled={locked}
                onClick={(event) => onChoose(index, event.currentTarget)}
                className={cn(
                  "absolute inset-0 rounded-[inherit] disabled:cursor-default",
                  revealed ? QUICK_FADE : "alternates-in",
                )}
              >
                <span
                  className={cn(
                    "press relative block size-full overflow-hidden rounded-[inherit] hover:brightness-[1.04]",
                    LEAF_EDGE,
                    GLIDE,
                    index === selected && "shadow-[0_0_0_2px_var(--canvas),0_0_0_4px_var(--dusk)]",
                  )}
                >
                  <ArtCanvas bitmap={place.bitmap} />
                </span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * New art: another batch from ComfyUI, the current one and its choice kept
 * until its first portrait. Quiet under the showcase's direction; in the
 * studio's footer the primary until a batch is on show, then outlined.
 * `disabled`: the host withholds it beyond the session's own idle (no model,
 * say).
 */
export function NewArt({
  variant = "quiet",
  disabled = false,
  className,
  ref,
}: {
  variant?: "quiet" | "outline" | "primary";
  disabled?: boolean;
  className?: string | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}) {
  const requestArt = useArtSession((state) => state.requestArt);
  const { idle } = useArtBatch();
  return (
    <Button
      ref={ref}
      variant={variant}
      disabled={disabled || !idle}
      // Focus stays on it while the new batch develops.
      focusableWhenDisabled
      className={cn(
        variant === "quiet" && "h-8 w-fit shrink-0 px-2 text-note touch:h-11",
        className,
      )}
      onClick={requestArt}
    >
      <RegenerateIcon size={16} />
      New art
    </Button>
  );
}

/**
 * The direction's face: three lines at rest, room for a sentence or two,
 * about eight as it grows, then it scrolls. A long unbroken run wraps rather
 * than widening the column, which `field-sizing` would otherwise follow.
 */
const DIRECTION_FIELD =
  "min-h-[4.375rem] max-h-[10rem] min-w-0 rounded-md px-3 wrap-anywhere py-1.5 text-note leading-[1.125rem] touch:min-h-[5.875rem] touch:py-2.5 touch:text-lead touch:leading-6 disabled:opacity-60";

/**
 * The owner's direction for the next batch, a short steer the image prompt
 * follows before the card's notes and inside its fixed form, with the action
 * that paints it (`children`) under its end. A creation draft, held in the
 * session's memory and dropped with it. Enter paints with it when `paint` is
 * given (the action could be pressed); Shift+Enter breaks the line. What is
 * left shows near the limit. `labelled`: a visible "Direction" label, as a
 * row of the choices' label column (`CHOICE_ROW`), so it goes inside their
 * group.
 */
function ArtDirection({
  paint,
  disabled = false,
  labelled = false,
  className,
  children,
}: {
  paint: (() => void) | null;
  disabled?: boolean;
  labelled?: boolean;
  className?: string | undefined;
  children?: ReactNode;
}) {
  const portraits = useSetting((settings) => settings.comfyuiBaseUrl) !== "";
  const direction = useArtSession((state) => state.artDirection);
  const setArtDirection = useArtSession((state) => state.setArtDirection);
  const hintId = useId();
  const fieldId = useId();
  if (!portraits) return null;
  const left = CREATOR_LIMITS.artDirectionLength - direction.length;
  const near = left <= CREATOR_LIMITS.artDirectionLength / 5;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = isComposing(event);
    if (event.key !== "Enter" || event.shiftKey || composing) return;
    event.preventDefault();
    paint?.();
  };
  const field = (
    <>
      <textarea
        id={fieldId}
        data-lamp-field=""
        value={direction}
        onChange={(event) => setArtDirection(event.target.value)}
        onKeyDown={onKeyDown}
        rows={3}
        disabled={disabled}
        placeholder="Steer the next art"
        {...charLimit(CREATOR_LIMITS.artDirectionLength, direction)}
        autoComplete="off"
        translate="no"
        aria-label="Direction for the next art"
        aria-describedby={hintId}
        className={cn(REQUEST_FIELD, DIRECTION_FIELD)}
      />
      <p id={hintId} className="sr-only">
        A place, light, outfit, framing, style or mood, followed before the card and the art rules.
        Enter paints new art; Shift and Enter start a new line.
      </p>
      {(near || children) && (
        <div className="flex items-center justify-between gap-2">
          {near && (
            <p className="text-meta text-reed tabular-nums change-arrive">{left} characters left</p>
          )}
          {children && <div className="ml-auto">{children}</div>}
        </div>
      )}
    </>
  );
  if (!labelled) return <div className={cn("grid w-full gap-1", className)}>{field}</div>;
  return (
    <div className={cn(CHOICE_ROW, "@3xs:items-start", className)}>
      <label htmlFor={fieldId} className={cn(CHOICE_LABEL, "@3xs:pt-1.5 touch:@3xs:pt-3")}>
        Direction
      </label>
      <div className="grid min-w-0 gap-1">{field}</div>
    </div>
  );
}

/** The choices' rows: the labels beside their controls where the column has room for both. */
const CHOICE_GRID =
  "grid min-w-0 grid-cols-1 gap-y-2.5 @3xs:grid-cols-[5.25rem_minmax(0,1fr)] @3xs:gap-x-4 @3xs:gap-y-2";

/** A compact trigger in the art column, filling its cell. */
const CHOICE = "h-8 text-note tablet:w-full touch:h-11";

/**
 * One labelled row of the choices. Narrow columns (the tablet's) stack the
 * label over its control; wider ones set the labels beside them, the rows
 * sharing one label column. A host's own rows take the same.
 */
export const CHOICE_ROW =
  "grid grid-cols-1 gap-y-1 @3xs:col-span-2 @3xs:grid-cols-subgrid @3xs:items-center";
export const CHOICE_LABEL = COMPACT_LABEL;

/**
 * A choice folded into Options, read in the same columns as the pickers: its
 * value stands where its picker's text does, so opening puts the control
 * around it.
 */
function ChosenOption({ label, value }: { label: string; value: ReactNode }) {
  return (
    <span className={cn(CHOICE_ROW, "gap-y-0")}>
      <span className={CHOICE_LABEL}>{label} </span>
      <span className="min-w-0 truncate text-ink @3xs:pl-3.25">{value} </span>
    </span>
  );
}

/**
 * The model that writes the next image prompt and how hard it reasons:
 * Settings' image prompt model, else the host's (the card's, the saved
 * model), until another is chosen, which then stays for this session. The effort narrows to what the model offers, as
 * before a card.
 */
function usePromptChoice() {
  const { defaults } = useArtSessionHost();
  const artModel = useArtSession((state) => state.artModel);
  const artReasoning = useArtSession((state) => state.artReasoning);
  const setting = useSetting((settings) => settings.imagePromptModel);
  const model = imagePromptModelOf(artModel, setting, defaults.model);
  const options = useModelOptions(model);
  const { efforts, effort } = useEffortChoice(model, artReasoning ?? defaults.reasoning);
  return { model, options, efforts, effort };
}

/**
 * The next batch's choices, as one group: Composition and Look, then the
 * workflow it is painted with, the model that writes its image prompt and
 * that model's effort, folded into Options, whose summary names them, so the
 * art changes without writing the card again. A batch already painting keeps
 * what it started with; one waiting for sign-in takes the choices shown when
 * it resumes. `before`: the host's own rows, first in the group; `narrow`:
 * capped to the showcase's column; `disabled`: the host holds the pickers
 * (the studio while a run paints); `className`: how the group arrives.
 * Without any model to choose, it says so under Options, open or folded.
 */
function ArtChoices({
  before,
  narrow,
  disabled = false,
  className,
}: {
  before?: ReactNode;
  narrow: boolean;
  disabled?: boolean;
  className?: string | undefined;
}) {
  const portraits = useSetting((settings) => settings.comfyuiBaseUrl) !== "";
  const setArtModel = useArtSession((state) => state.setArtModel);
  const setArtReasoning = useArtSession((state) => state.setArtReasoning);
  const composition = useArtSession((state) => state.artComposition);
  const setComposition = useArtSession((state) => state.setArtComposition);
  const look = useArtSession((state) => state.artLook);
  const setLook = useArtSession((state) => state.setArtLook);
  const { kind, locked } = useArtSessionHost();
  const { model, options, efforts, effort } = usePromptChoice();
  const workflowLabel = useId();
  const modelLabel = useId();
  const reasoningLabel = useId();
  if (!portraits) return null;
  const row = CHOICE_ROW;
  const label = CHOICE_LABEL;
  // The studio's column is wider than the showcase's: its pickers fill it.
  const choice = cn(CHOICE, !narrow && "max-w-none");
  return (
    <div className={cn("@container w-full", narrow && "max-w-72", className)}>
      <fieldset aria-label="Next art" className={CHOICE_GRID}>
        {before}
        {kind === "subject" && (
          <div className={row}>
            <CompositionChoice
              value={composition}
              onChange={setComposition}
              disabled={disabled || locked}
              labelClassName={label}
            />
          </div>
        )}
        {kind !== "scenario" && (
          <div className={row}>
            <LookChoice
              value={look}
              onChange={setLook}
              disabled={disabled || locked}
              labelClassName={label}
              className={choice}
            />
          </div>
        )}
        <details className="disclosure min-w-0 border-rush border-t pt-1.5 @3xs:col-span-2 @3xs:mt-1">
          <summary className={cn(SUMMARY_LINE, "block w-full")}>
            <span className="flex min-h-8 items-center justify-between touch:min-h-11">
              <span className="font-medium text-ink">Options</span>{" "}
              {/* Under the pickers' own chevrons. */}
              <DisclosureChevron className="mr-2.25" />
            </span>
            <span className="disclosure-gist">
              <span className={cn(CHOICE_GRID, "gap-y-1.5 pb-1 @3xs:gap-y-1")}>
                <ChosenOption label="Workflow" value={<WorkflowName />} />
                <ChosenOption label="Prompt model" value={model ?? "None chosen"} />
                <ChosenOption label="Reasoning" value={REASONING_LABELS[effort]} />
              </span>
            </span>
          </summary>
          <div className={cn(CHOICE_GRID, "pt-1 pb-1")}>
            <div className={row}>
              <span id={workflowLabel} className={label}>
                Workflow
              </span>
              <WorkflowSelect labelId={workflowLabel} disabled={disabled} className={choice} />
            </div>
            <div className={row}>
              <span id={modelLabel} className={label}>
                Prompt model
              </span>
              <ModelSelect
                labelId={modelLabel}
                options={options}
                value={model}
                onChange={setArtModel}
                disabled={disabled}
                className={choice}
              />
            </div>
            <div className={row}>
              <span id={reasoningLabel} className={label}>
                Reasoning
              </span>
              <ReasoningSelect
                labelId={reasoningLabel}
                efforts={efforts}
                effort={effort}
                onChange={setArtReasoning}
                disabled={disabled}
                className={choice}
              />
            </div>
          </div>
        </details>
        {model === null && (
          <p className="text-pretty text-note text-reed @3xs:col-span-2">
            Choose a model to write the image prompt.
          </p>
        )}
      </fieldset>
    </div>
  );
}

/** Whether `after` ms passed since the run was last `heard` from; false again with each new word. */
function useQuiet(heard: number | undefined, after: number | undefined): boolean {
  const [quiet, setQuiet] = useState<number>();
  useEffect(() => {
    if (heard === undefined || after === undefined) return;
    const timer = setTimeout(() => setQuiet(heard), heard + after - performance.now());
    return () => clearTimeout(timer);
  }, [heard, after]);
  return heard !== undefined && quiet === heard;
}

/**
 * Stop, shown while the run is in flight. When it leaves holding focus,
 * pressed or because the run ended, focus moves to the host's `focusAfter`
 * rather than to the page. Its layout cleanup runs before the button leaves
 * the document, and the focus moves once the new state is in place.
 */
function StopArt() {
  const stopArt = useArtSession((state) => state.stopArt);
  const { focusAfter, locked } = useArtSessionHost();
  const button = useRef<HTMLButtonElement>(null);
  const handOff = useEffectEvent(() => focusAfter()?.focus());
  // On unmount only: a re-render while the run goes on leaves focus on Stop.
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node !== null && document.activeElement === node) queueMicrotask(handOff);
    };
  }, []);
  return (
    <Button
      ref={button}
      variant="outline"
      // A save ends the run itself.
      disabled={locked}
      focusableWhenDisabled
      className="w-full"
      onClick={stopArt}
    >
      <StopIcon size={16} />
      Stop
    </Button>
  );
}

/**
 * While portraits are on their way: the stage, its count, a word after a
 * silence, and Stop. The stage and the word are each said politely once,
 * from live regions in place before their words arrive; the count is there
 * to read, never announced. `captioned`: the frame's caption shows the
 * stage, so here it is only said; its room stays, so Stop does not move when
 * the first portrait takes the caption's place.
 */
function ArtProgressNote({ art, captioned }: { art: ArtRun | null; captioned: boolean }) {
  const progress = artProgress(art);
  const quiet = useQuiet(art?.status === "running" ? art.heard : undefined, progress?.quiet?.after);
  return (
    <>
      {/* In place while nothing is on its way too, so the first stage is said. */}
      <p role="status" className="sr-only">
        {progress?.label}
      </p>
      {progress !== null && (
        <div className="grid w-full justify-items-start gap-3 text-note">
          <div className="grid min-h-[2lh] content-start gap-0.5">
            {!captioned && (
              <p aria-hidden="true" className="text-pretty text-ink">
                <span key={progress.label} className="change-arrive">
                  {progress.label}
                </span>
              </p>
            )}
            {/* Eases in with each stage; a count or a place in line then changes in place. */}
            {progress.detail !== undefined && (
              <p key={progress.label} className="text-reed tabular-nums change-arrive">
                {progress.detail}
              </p>
            )}
            <InlineStatus as="p" role="status">
              {quiet && progress.quiet && (
                <span className="block pt-1 change-arrive">
                  {progress.quiet.text} You can keep waiting or stop.
                </span>
              )}
            </InlineStatus>
          </div>
          <StopArt />
        </div>
      )}
    </>
  );
}

/**
 * How a run ended that did not finish, beside the batch on show: how many
 * of the four arrived, or that the portraits before it are kept, and why it
 * failed. `retry`: "Try again" here, where no other New art waits.
 */
function ArtEnding({ art, retry }: { art: ArtRun | null; retry: boolean }) {
  const requestArt = useArtSession((state) => state.requestArt);
  const arrived = arrivedOf(art);
  const count = `${arrived} of ${CREATOR_ART.count} portraits arrived`;
  if (art?.status === "stopped" && arrived > 0) {
    return (
      <InlineStatus as="p" role="status">
        Art stopped. {count}.
      </InlineStatus>
    );
  }
  if (art?.status !== "failed" && art?.status !== "skipped") return null;
  return (
    <InlineStatus as="div" role="status" className="grid justify-items-start gap-1">
      <p className="text-ember">
        {arrived > 0
          ? `${count} before the art failed.`
          : "New art failed. The current portraits are kept."}
      </p>
      <Reason text={artReason(art, false)} />
      {retry && (
        <Button size="text" className="-ml-2" onClick={requestArt}>
          Try again
        </Button>
      )}
    </InlineStatus>
  );
}

/** Why the art failed, in a sentence of its own. */
function Reason({ text }: { text: string }) {
  if (text === "") return null;
  return <p className="text-pretty text-reed">{text}</p>;
}

/** The art's 2:3 frame: about 38dvh tall on phones, the column's width elsewhere. */
const FRAME = { phone: "h-[min(38dvh,17rem)] aspect-[2/3]", column: "w-full" } as const;

/**
 * What the session shows: a batch, or without one a run developing (or not
 * yet asked for), portraits off, a stopped run, or an unavailable one.
 */
type ArtShowing = "batch" | "developing" | "off" | "stopped" | "unavailable";

export function useArtShowing(): ArtShowing {
  const art = useArtSession((state) => state.art);
  const shown = useArtSession((state) => state.images.length > 0);
  const batch = useArtBatch();
  const unreadable = batch.status === "failed";
  if (shown && !unreadable) return "batch";
  if (art?.status === "skipped" && art.reason === "off") return "off";
  if (art?.status === "stopped") return "stopped";
  // A new run after an unreadable batch develops like any other.
  const unavailable =
    !artInFlight(art) && (unreadable || art?.status === "failed" || art?.status === "skipped");
  return unavailable ? "unavailable" : "developing";
}

/**
 * The 2:3 frame for the art named `name`: the chosen portrait, opening
 * larger on a click or tap; without a batch, the name on its leaf with the
 * stage while portraits are on their way, `caption` otherwise, or in its
 * place `resting`, the art the character has now. `phone`: about 38dvh tall;
 * elsewhere the column's width.
 */
export function ArtFrame({
  name,
  phone,
  caption,
  resting,
  className,
}: {
  name: string;
  phone: boolean;
  caption?: string | undefined;
  resting?: ReactNode;
  className?: string | undefined;
}) {
  const art = useArtSession((state) => state.art);
  const number = useArtSession((state) => state.batch);
  const selected = useArtSession((state) => state.selected);
  const { leaving } = useArtSessionHost();
  const batch = useArtBatch();
  const frameRef = useArtFrame();
  const showing = useArtShowing();
  const progress = artProgress(art);
  // A first batch can complete while the card's light is still closing, before this frame
  // mounts: the frame then starts busy and settles at once, so its light still closes on it.
  const [owed, setOwed] = useState(
    () => art?.status === "complete" && showing === "batch" && !shownBefore(number),
  );
  useEffect(() => {
    if (owed) setOwed(false);
  }, [owed]);
  const busy = art?.status === "running" || owed;
  const settled = art?.status === "complete";

  if (showing !== "batch") {
    return (
      <div className={cn("@container", phone ? FRAME.phone : FRAME.column, className)}>
        <CardFrame progress={progress?.line} busy={busy} settled={settled}>
          {resting ?? <NameLeaf name={name} caption={progress?.label ?? caption} />}
        </CardFrame>
      </div>
    );
  }

  const place = batch.places[selected];
  const bitmap = place?.status === "ready" ? place.bitmap : undefined;
  const label = portraitLabel(name, selected);
  return (
    <div className={cn(phone ? FRAME.phone : FRAME.column, className)}>
      <CardFrame progress={progress?.line} busy={busy} settled={settled}>
        {/* Mounted through a new batch's decoding, so an open viewer takes the new art. */}
        <PortraitViewer
          label={label}
          art={bitmap !== undefined && <ArtCanvas bitmap={bitmap} label={label} />}
          disabled={bitmap === undefined}
          // Focus drawn inside: the frame clips everything outside it.
          className="absolute inset-0 rounded-[inherit] focus-ring-inset"
        >
          <div
            ref={frameRef}
            style={leaving ? { viewTransitionName: PORTRAIT_TRANSITION } : undefined}
            className={cn("absolute inset-0 rounded-[inherit]", LEAF_EDGE, GLIDE)}
          >
            {bitmap !== undefined && (
              <ArtCanvas
                key={number}
                bitmap={bitmap}
                label={label}
                className={batch.revealed ? QUICK_FADE : "develop-in"}
              />
            )}
          </div>
        </PortraitViewer>
      </CardFrame>
    </div>
  );
}

/**
 * The four of the batch on show for the art named `name`, as one Portraits
 * radiogroup, with places held for those on their way, from a first run's start.
 */
export function ArtAlternates({
  name,
  className,
}: {
  name: string;
  className?: string | undefined;
}) {
  const art = useArtSession((state) => state.art);
  const number = useArtSession((state) => state.batch);
  const selected = useArtSession((state) => state.selected);
  const select = useArtSession((state) => state.select);
  const { locked } = useArtSessionHost();
  const batch = useArtBatch();
  const frameRef = useArtFrame();
  const held = batch.arriving || (batch.status === "none" && artInFlight(art));
  if (!held && (batch.status === "none" || batch.status === "failed")) return null;

  // The chosen alternate morphs into the frame: it carries the name into the
  // transition, the frame takes it in the new state. A new choice skips a
  // running morph to its end and starts from there. Not React's
  // <ViewTransition share>: both images stay mounted, and the choice lives
  // in the art session's external store, whose updates are never a
  // transition React animates.
  const choose = (index: number, option: HTMLElement) => {
    const main = frameRef.current;
    if (index === selected) return;
    if (main === null) {
      select(index);
      return;
    }
    main.style.viewTransitionName = "";
    option.style.viewTransitionName = ART_TRANSITION;
    const transition = startViewTransitionSafe(() => {
      option.style.viewTransitionName = "";
      main.style.viewTransitionName = ART_TRANSITION;
      flushSync(() => select(index));
    });
    if (transition === null) {
      main.style.viewTransitionName = "";
    } else {
      void transition.finished.finally(() => {
        main.style.viewTransitionName = "";
      });
    }
  };

  return (
    <Alternates
      places={batch.places}
      held={held}
      batch={number}
      name={name}
      selected={selected}
      locked={locked}
      revealed={batch.revealed}
      onChoose={choose}
      className={className}
    />
  );
}

/**
 * The owner's choices for the next batch, where New art waits elsewhere: the
 * direction first, then the `Next art` group with the host's rows (`before`)
 * leading it. `width`: "narrow" caps both to the showcase's column.
 * `directionLabel` "visible" (the studio) labels the direction and sets it
 * as the group's first row. `disabled`: the pickers held by the host.
 */
export function ArtControls({
  before,
  directionLabel,
  width,
  disabled = false,
}: {
  before?: ReactNode;
  directionLabel: "visible" | "hidden";
  width: "narrow" | "full";
  disabled?: boolean;
}) {
  const requestArt = useArtSession((state) => state.requestArt);
  const { locked } = useArtSessionHost();
  const { idle } = useArtBatch();
  const narrow = width === "narrow";
  const labelled = directionLabel === "visible";
  const direction = (
    <ArtDirection
      paint={idle ? requestArt : null}
      disabled={locked}
      labelled={labelled}
      className={narrow ? "max-w-72" : undefined}
    />
  );
  return (
    <>
      {!labelled && direction}
      <ArtChoices
        before={
          <>
            {labelled && direction}
            {before}
          </>
        }
        narrow={narrow}
        disabled={disabled}
      />
    </>
  );
}

/**
 * The run's status: while portraits are on their way, the stage and Stop;
 * beside a batch, how a run that did not finish ended; without one, portraits off, the
 * stopped and the unavailable lines with "Try the art again" (`again`).
 * `retry: false` leaves out "Try the art again" and "Try again" where the
 * host's own New art is the one retry (the studio's footer).
 * `captioned`: the frame says the stage while no portrait is on show.
 * `children`: the host's own notice at its end (the studio's sign-in).
 */
export function ArtStatus({
  again,
  retry = true,
  captioned = true,
  children,
}: {
  again?: Ref<HTMLButtonElement> | undefined;
  retry?: boolean;
  captioned?: boolean;
  children?: ReactNode;
}) {
  const art = useArtSession((state) => state.art);
  const requestArt = useArtSession((state) => state.requestArt);
  const { copy } = useArtSessionHost();
  const batch = useArtBatch();
  const showing = useArtShowing();

  if (showing === "batch" || showing === "developing") {
    return (
      <>
        <ArtProgressNote art={art} captioned={captioned && showing === "developing"} />
        <ArtEnding art={art} retry={retry} />
        {children}
      </>
    );
  }
  if (showing === "off") {
    return (
      <>
        <div className="grid gap-1 text-note">
          <p className="font-medium text-ink">Portraits off</p>
          <p className="text-pretty text-reed">{copy.off}</p>
        </div>
        {children}
      </>
    );
  }
  return (
    <>
      <InlineStatus as="div" role="status" className="grid justify-items-start gap-2">
        {showing === "stopped" ? (
          <p className="text-pretty text-ink">{copy.stopped}</p>
        ) : (
          <>
            <p className="text-pretty text-ember">{copy.unavailable}</p>
            <Reason text={artReason(art, batch.status === "failed")} />
          </>
        )}
        {retry && (
          <Button ref={again} variant="outline" onClick={requestArt}>
            <RegenerateIcon size={16} />
            Try the art again
          </Button>
        )}
      </InlineStatus>
      {children}
    </>
  );
}

/**
 * The showcase's art for the card named `name`, from the session its
 * `ArtSessionProvider` holds. `phone`: the art at about 38dvh beside the
 * alternates; elsewhere the stack in the art column, sized so all of it fits
 * between the header and the action bar. `newArt` and `again`: the buttons
 * Stop hands focus to, for the host's `focusAfter`.
 */
export function ArtStack({
  name,
  phone,
  newArt,
  again,
  compactEmpty = false,
}: {
  name: string;
  phone: boolean;
  newArt: RefObject<HTMLButtonElement | null>;
  again: RefObject<HTMLButtonElement | null>;
  compactEmpty?: boolean;
}) {
  const showing = useArtShowing();
  const requestArt = useArtSession((state) => state.requestArt);
  const opening = useArtSession(
    (state) => state.art?.status === "running" && state.art.first === true,
  );
  const portraits = useSetting((settings) => settings.comfyuiBaseUrl) !== "";
  const { locked } = useArtSessionHost();
  const { idle } = useArtBatch();

  // No batch on show: portraits off, stopped, or unavailable with "Try the art again".
  if (showing !== "batch" && showing !== "developing") {
    return (
      <div
        className={cn(
          "grid content-start justify-items-start gap-3",
          phone && !compactEmpty && "grid-cols-[6rem_minmax(0,1fr)] items-end gap-4",
        )}
      >
        {!compactEmpty && (
          <div
            className={cn(
              "@container relative grid aspect-[2/3] w-24 overflow-hidden rounded-lg bg-surface",
              !phone && "@card:w-40",
              FRAME_GLIDE,
            )}
          >
            <NameLeaf name={name} />
          </div>
        )}
        {showing === "off" ? (
          <ArtStatus />
        ) : (
          <div className="grid justify-items-start gap-3">
            <ArtStatus again={again} />
            {/* Outside the status region, so a choice does not say the failure again. */}
            <ArtControls directionLabel="hidden" width="narrow" />
          </div>
        )}
      </div>
    );
  }

  // One layout from a first run's start to its whole batch, so nothing moves and Stop keeps its
  // focus as portraits arrive. The next batch's choices follow once the first run is over.
  const choosing = showing === "batch" && !opening;
  const main = <ArtFrame name={name} phone={phone} caption="Developing the art" />;
  const group = <ArtAlternates name={name} className={phone ? "grid-cols-2" : undefined} />;
  const under = (
    <div className="grid w-full justify-items-start gap-2">
      {/* Under the four, New art at the direction's end; the choices arrive with them. */}
      {choosing && (
        <ArtDirection paint={idle ? requestArt : null} disabled={locked} className="alternates-in">
          <NewArt ref={newArt} />
        </ArtDirection>
      )}
      {choosing && !portraits && <NewArt ref={newArt} />}
      <ArtStatus />
      {choosing && <ArtChoices narrow className="alternates-in" />}
    </div>
  );

  // Phones: the alternates beside the art, the rest across the width under
  // both, where the narrow column would crowd it.
  if (phone) {
    return (
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-4">
        {main}
        {group}
        <div className="col-span-full">{under}</div>
      </div>
    );
  }
  return (
    <div className="grid w-full content-start gap-3 @card:max-w-[max(12rem,calc((100dvh-15rem-env(safe-area-inset-top))/1.875))]">
      {main}
      {group}
      {under}
    </div>
  );
}
