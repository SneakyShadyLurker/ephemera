import {
  CAST_ANCHOR_FIELDS,
  CAST_BODY_FIELDS,
  type CastAnchor,
  type CastEntry,
  type CastState,
  type CastStateField,
  castFieldLimit,
  castModelOf,
  effectiveCastAnchor,
  sameDetail,
} from "@ephemera/core";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useCoarsePointer, useFormFactor } from "@/app/form-factor.ts";
import { fade, MotionScope } from "@/app/motion.tsx";
import { staggerStep } from "@/app/motion-tokens.ts";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { scrollBehavior, useReducedMotion } from "@/app/reduced-motion.ts";
import { BackIcon, CloseIcon, EditIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, SUMMARY_LINE, Unfold } from "@/components/ui/disclosure";
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { EditorBody, EditorFooter, EditorHeader } from "@/components/ui/editor-shell";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { isComposing } from "@/lib/keys.ts";
import { charLimit, formatCount, modelBusyText, modelSignedOutText } from "@/lib/text";
import { useContextWindow } from "../api.ts";
import { ageOf } from "../cast/age.ts";
import { CAST_FIELD_LABELS } from "../cast/labels.ts";
import { useSettings } from "../settings/settings.ts";
import { COMPACT_LABEL, GROUP_HEADING, PROSE_FACE, PROSE_FIELD } from "../sheet/fields.ts";
import { InlineSave } from "../sheet/InlineSave.tsx";
import {
  baseBefore,
  currentRegister,
  keeperTargetUncovered,
  recordedHidden,
  stale,
} from "./cast-slice.ts";
import {
  busyOf,
  type CastChange,
  type CastRemoval,
  type CastTextField,
  castFieldText,
  castPlaced,
  closeCast,
  discoveredRegister,
  isAnchorField,
  latestChange,
  listedEntries,
  openCast,
  removeFromCast,
  setCastFold,
  sheetUnread,
  sheetWaiting,
  showCastEntry,
  toggleCast,
  undoCastRemoval,
  useCastFold,
  useCastRemoval,
  useCastSurface,
  useCastVisible,
} from "./cast-ui.ts";
import { PersonFace, PersonPicture } from "./PersonPicture.tsx";
import { chatStore, useChat } from "./session.ts";
import { type ChatState, shownReply } from "./store.ts";

/*
 * The cast panel: a compact roster under
 * the portrait, or across the phone's band, and each entry's record on a
 * surface of its own (a popover from tablet up, a drawer on phones), read
 * in labelled sections and corrected in an edit mode. Introduced women only, as
 * the owner chose, with discovered fields rather than hidden canon; the register
 * keeps everyone and their complete profiles for the narrator. What the story
 * keeps from the player waits in a folded section of its own, to read and to
 * end, never to edit. Everything shown is chat
 * content read from the store; nothing here keeps a copy past its surface.
 */

type TextField = CastTextField;

/**
 * Fields written as keywords, each word set in the field's tone as the
 * story's highlights are. Whatever is written as prose stays plain: a tone
 * over whole lines is a block to get past, not a mark to find.
 */
const TONES: Partial<Record<TextField, "rose" | "sage" | "iris">> = {
  fetishes: "rose",
  taboos: "iris",
  personality: "sage",
};
/** The most words a keyword of a field has: a trait is a word or two, a fetish often a short phrase. */
const KEYWORD_WORDS: Partial<Record<TextField, number>> = {
  personality: 3,
  fetishes: 5,
  taboos: 5,
};

/** The state's fields as the record reads them: what she is doing first. */
const NOW: readonly CastStateField[] = [
  "activity",
  "mood",
  "outfit",
  "disarray",
  "position",
  "arousal",
  "injuries",
  "intoxication",
];

/**
 * The record's sections, in reading and edit mode alike: the state first, as
 * it changes with each reply (its activity the lead), then the body, dressed
 * and undressed, then who she is.
 */
const SECTIONS: readonly (readonly [string, readonly TextField[]])[] = [
  ["Now", NOW],
  ["Looks", ["age", "ethnicity", "height", "weight", "build", "face", "skin", "hair", "eyes"]],
  ["Intimate", [...CAST_BODY_FIELDS, "experience", "fetishes", "taboos"]],
  ["Character", ["personality", "relationship"]],
];

/** A section's quiet label: a heading in reading mode, a legend in edit mode. */
const SECTION_LABEL = cn(COMPACT_LABEL, "font-sans");

/**
 * The roster's state line: how she feels, then what she is doing, so a line
 * cut short keeps the mood; where she was, once away.
 */
const stateLine = ({ state }: CastEntry): string => {
  if (!state.present) {
    const where = state.position || state.activity;
    return where === "" ? "" : `last seen: ${where}`;
  }
  return [state.mood, state.activity].filter((part) => part !== "").join(", ");
};

/** How she seems, or else what she is doing: what fits beside her name. */
const cueOf = ({ state }: CastEntry): string => (state.present ? state.mood || state.activity : "");

/** Present and away, in the register's order; everyone together until the keeper has placed them. */
function split(entries: CastEntry[], placed: boolean) {
  if (!placed) return { present: entries, away: [] };
  return {
    present: entries.filter((entry) => entry.state.present),
    away: entries.filter((entry) => !entry.state.present),
  };
}

/**
 * "and Ana Pires away" or "and 3 away" after the people present; with nobody
 * before it, "Ana Pires away". In a narrow column, "1 away".
 */
const awayText = (away: CastEntry[], follows: boolean, narrow = false): string => {
  const who = !narrow && away.length === 1 ? away[0]?.anchor.name : formatCount(away.length);
  return `${follows && !narrow ? "and " : ""}${who} away`;
};

/** At most this many present entries before "and 3 more". */
const ROSTER = 5;

/** What the float's roster takes in rem, gaps included: its heading and status line, and an entry with its two state lines. */
const ROSTER_FRAME = 4.875;
const FULL_ENTRY = 4.25;
/** An entry as one line of name and age, and a disclosure's line; taller under a finger. */
const NAME_ENTRY = { fine: 1.75, coarse: 3 };
const DISCLOSURE = { fine: 1.875, coarse: 3.25 };

/**
 * What the float lists of the `present` in the `room` under its picture: every
 * state line when all of them fit, else a line each with the mood beside the
 * name, and of those as many as fit, the rest one press away. `away` says
 * whether the away have a line of their own. `folded`: not even one line fits
 * beside the ones that would lead to the others, so the names run on, as the
 * phone's band sets them, or under a finger, where two lines of names are as
 * tall as three, a single control opens the whole roster.
 */
export function rosterFit(
  room: number,
  present: number,
  { away = false, coarse = false }: { away?: boolean; coarse?: boolean } = {},
): { lines: boolean; shown: number; folded: boolean } {
  const pointer = coarse ? "coarse" : "fine";
  const fits = (shown: number, entry: number) =>
    room >=
    ROSTER_FRAME +
      shown * entry +
      ((shown < present ? 1 : 0) + (away ? 1 : 0)) * DISCLOSURE[pointer];
  const most = Math.min(present, ROSTER);
  if (fits(most, FULL_ENTRY)) return { lines: true, shown: most, folded: false };
  let shown = most;
  while (shown > 1 && !fits(shown, NAME_ENTRY[pointer])) shown--;
  // Someone alone is as short as the control would be.
  const alone = present <= 1 && !(present === 1 && away);
  return { lines: false, shown, folded: !alone && !fits(shown, NAME_ENTRY[pointer]) };
}

/** What the story's edges and the gaps round the stuck nameplate take of its height, in rem. */
const STORY_EDGES = 4.25;

/**
 * The room under the picture in the float's column while the whole of it is in
 * view, in rem; all of it until it is measured. Read from the story's height
 * and the frame's, never from the roster's own, so showing or leaving out the
 * lines cannot change the answer.
 */
function useRosterRoom(roster: HTMLElement | null): number {
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    // The column holds the frame and the roster.
    const element = roster?.parentElement;
    const story = element?.closest<HTMLElement>('[role="log"]');
    if (!element || !story) return;
    const plateOver = element.closest("[data-message]")?.querySelector("[data-speaker]");
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const frame = element.querySelector(".portrait-frame")?.getBoundingClientRect().height ?? 0;
      // One line or two.
      const plate = plateOver?.getBoundingClientRect().height ?? 0;
      // To the quarter: a pixel's difference between two reads is no news.
      setRoom(Math.floor(((story.clientHeight - frame - plate) / rem - STORY_EDGES) * 4) / 4);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(story);
    observer.observe(element);
    if (plateOver) observer.observe(plateOver);
    return () => observer.disconnect();
  }, [roster]);
  return room;
}

// ---------------------------------------------------------------------------
// The changed signal.

/**
 * The wash on a changed field, timed from when its snapshot landed, not from
 * when this element mounted: a field remounted (Presence moving to the next
 * reply, a record opened later) joins the fade where it is, so one remounted
 * after the wash has run (styles.css `--duration-wash`) shows none.
 * Undefined for no wash.
 */
function washOf(
  change: CastChange | null,
  entryId: string,
  fields: readonly TextField[],
  mountedAt: number,
): { key: string; style: CSSProperties } | undefined {
  if (change === null) return undefined;
  const changed = change.fields.get(entryId);
  if (changed === undefined || !fields.some((field) => changed.has(field))) return undefined;
  const elapsed = Math.max(0, mountedAt - change.at);
  return { key: change.key, style: { animationDelay: `-${elapsed}ms` } };
}

/** When this element mounted: what a wash is timed against. */
const useMountedAt = (): number => useState(() => Date.now())[0];

// ---------------------------------------------------------------------------
// Status.

interface CastStatusCopy {
  readonly full: string;
  readonly compact: string;
}

const CAST_STATUS_COPY = {
  none: { full: "", compact: "" },
  busy: {
    full: `Cast couldn't update: ${modelBusyText("the cast model")}.`,
    compact: "Cast model busy.",
  },
  refused: { full: "The cast model declined this update.", compact: "Cast update declined." },
  quota: { full: "The cast model's provider is out of quota.", compact: "Cast quota exhausted." },
  signedOut: {
    full: `Cast couldn't update: ${modelSignedOutText("the cast model")}.`,
    compact: "Cast model signed out.",
  },
  lastKnown: { full: "Showing the last known cast.", compact: "Last known cast." },
  failed: { full: "Cast couldn't update.", compact: "Couldn't update." },
  reading: { full: "Reading the card", compact: "Reading the card" },
  unread: {
    full: "Couldn't read the cast from the card.",
    compact: "Couldn't read the cast from the card.",
  },
  stale: { full: "As of the previous reply", compact: "As of the previous reply" },
} as const satisfies Record<string, CastStatusCopy>;

/** The status line's full and compact words (referentially stable for Zustand selectors). */
function castStatus(state: ChatState): CastStatusCopy {
  const { cast } = state;
  if (cast.status === "failed" && keeperTargetUncovered(state)) {
    if (cast.failure === "upstream_refused") return CAST_STATUS_COPY.refused;
    if (cast.failure === "upstream_quota") return CAST_STATUS_COPY.quota;
    if (cast.failure === "upstream_busy") return CAST_STATUS_COPY.busy;
    if (cast.failure === "upstream_signed_out") return CAST_STATUS_COPY.signedOut;
    return cast.failures >= 3 ? CAST_STATUS_COPY.lastKnown : CAST_STATUS_COPY.failed;
  }
  if (cast.sheetStatus === "loading" && currentRegister(state).entries.length === 0) {
    return CAST_STATUS_COPY.reading;
  }
  if (sheetUnread(state)) return CAST_STATUS_COPY.unread;
  if (busyOf(state)) return CAST_STATUS_COPY.none;
  return !state.generating && stale(state) ? CAST_STATUS_COPY.stale : CAST_STATUS_COPY.none;
}

const castStatusText = (state: ChatState): string => castStatus(state).full;

/**
 * A writing caption is justified only by the newest snapshot on the shown
 * branch, which baseBefore/registerAt use. Card/notebook seeds and hidden
 * alternates cannot establish scene freshness. Be conservative when the
 * displayed roster also contains entries not retained from that snapshot.
 */
function writingFromPreviousReply(state: ChatState): boolean {
  if (!state.generating || busyOf(state)) return false;
  const newest = state.messages.findLastIndex((message) => message.role === "assistant");
  for (let at = state.messages.length - 1; at >= 0; at--) {
    const message = state.messages[at];
    if (message?.role !== "assistant") continue;
    const snapshot = state.cast.snapshots[shownReply(message).id];
    if (snapshot === undefined) continue;
    if (at >= newest || snapshot.register !== baseBefore(state, state.messages.length))
      return false;
    const retained = new Set(
      snapshot.register.entries
        .filter((entry) => entry.introduced === true && !snapshot.seedOnly?.includes(entry.id))
        .map((entry) => entry.id),
    );
    const visible = listedEntries(discoveredRegister(state));
    return visible.length > 0 && visible.every((entry) => retained.has(entry.id));
  }
  return false;
}

/**
 * Fades in and out on `--duration-arrive`; reduced motion keeps the fade.
 * Each user brings its own MotionScope: the band, the float before the first
 * reply and the record surface sit outside the thread's.
 */
const fading = () => ({
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: fade(),
});

/**
 * "Updating…" while the keeper works, polite to assistive technology where
 * `live`; said only, not shown, unless `shown`. Nothing without either.
 */
function Updating({
  shown,
  live,
  className,
}: {
  shown: boolean;
  live: boolean;
  className?: string;
}) {
  const busy = useChat(busyOf);
  if (!shown && !live) return null;
  const content = (
    <MotionScope>
      <AnimatePresence initial={false}>
        {busy && (
          <m.span key="updating" data-cast-updating="" {...fading()}>
            Updating…
          </m.span>
        )}
      </AnimatePresence>
    </MotionScope>
  );
  return shown ? (
    <InlineStatus
      as="span"
      role="presentation"
      aria-live={live ? "polite" : undefined}
      className={className}
    >
      {content}
    </InlineStatus>
  ) : (
    <span aria-live={live ? "polite" : undefined} className="sr-only">
      {content}
    </span>
  );
}

/**
 * The light that passes along the edge of what holds it while the keeper
 * works (styles.css `lamplight-edge`). Under reduced motion it is not drawn;
 * "Updating…" says it.
 */
function Pass({ on }: { on: boolean }) {
  return (
    <MotionScope>
      <AnimatePresence initial={false}>
        {on && (
          <m.span
            key="drift"
            aria-hidden="true"
            data-cast-drift=""
            {...fading()}
            className="pointer-events-none absolute inset-0"
          >
            <span className="lamplight-edge" />
          </m.span>
        )}
      </AnimatePresence>
    </MotionScope>
  );
}

const retry = () => chatStore.getState().retryCast();

function TryAgain({ failed, className }: { failed: boolean; className?: string }) {
  return (
    <Button
      variant="link"
      size="inline"
      aria-label={
        failed ? "Try again to update the cast" : "Try again to read the cast from the card"
      }
      onClick={retry}
      className={cn("text-meta", className)}
    >
      Try again
    </Button>
  );
}

function UndoRemoval({ removal, className }: { removal: CastRemoval; className?: string }) {
  return (
    <Button
      variant="link"
      size="inline"
      data-cast-undo=""
      aria-label={`Undo removing ${removal.name}`}
      onClick={undoCastRemoval}
      className={cn("text-meta", className)}
    >
      Undo
    </Button>
  );
}

/** The status line, polite to assistive technology, and Try again after a failure. */
/**
 * Why the card is not read yet, while the sheet waits (session.ts
 * `usableCastModel`): no cast model, its model list still coming, or a model
 * without a known context window.
 */
function useWaitingText(): string {
  const settings = useSettings();
  const model = castModelOf(settings);
  const window = useContextWindow(model, settings);
  if (model === null) return "Choose a model to load the cast.";
  if (window === "loading") return "Reading the card";
  return "Set a context window to load the cast.";
}

function Status({ className, live = true }: { className?: string; live?: boolean }) {
  const waiting = useChat(sheetWaiting);
  const waitingText = useWaitingText();
  const statusText = useChat(castStatusText);
  // Nothing has been asked while it waits, so no other line can be newer.
  const text = waiting ? waitingText : statusText;
  const failed = useChat((state) => state.cast.status === "failed" && keeperTargetUncovered(state));
  const unread = useChat(sheetUnread);
  return (
    <InlineStatus
      role="presentation"
      className={cn("flex flex-wrap items-baseline gap-x-3 gap-y-1 font-sans text-meta", className)}
    >
      <p data-cast-status="" aria-live={live ? "polite" : undefined} className="text-reed">
        {text}
      </p>
      {(failed || unread) && <TryAgain failed={failed} />}
    </InlineStatus>
  );
}

/** What Remove from cast leaves where the entry was: her name, removed, and Undo. */
function RemovalLine({ removal }: { removal: CastRemoval }) {
  return (
    <InlineStatus
      as="span"
      role="presentation"
      data-cast-removed=""
      className="flex flex-wrap items-baseline gap-x-2 py-0.5 font-sans text-meta touch:min-h-11 touch:items-center"
    >
      <span aria-live="polite" className="text-reed">
        {removal.name} removed.
      </span>
      <UndoRemoval removal={removal} />
    </InlineStatus>
  );
}

/**
 * "Cast", "Updating…" beside it while the cast updates, and under it a faint
 * hairline a light passes along while no record is open. The
 * band's measured row says Updating without showing it, unless reduced
 * motion leaves the words alone to show it.
 */
function Heading({
  passing,
  band,
  statusSlot = false,
}: {
  passing: boolean;
  band: boolean;
  statusSlot?: boolean;
}) {
  const reduced = useReducedMotion();
  const surfaceOpen = useCastSurface((state) => state.open);
  const phone = useFormFactor() === "phone";
  const live = !(phone && surfaceOpen);
  return (
    <div className={cn("grid gap-1", band && reduced && !statusSlot && "touch:min-h-11")}>
      <p className="flex flex-wrap items-baseline gap-x-2 font-sans text-meta text-reed">
        Cast
        {!statusSlot && !(band && reduced) && <Updating shown={!band} live={live} />}
      </p>
      {band && reduced && !statusSlot && (
        <span className="grid">
          <span inert aria-hidden="true" className="invisible text-note [grid-area:1/1]">
            Updating…
          </span>
          <Updating shown live={live} className="[grid-area:1/1]" />
        </span>
      )}
      <span aria-hidden="true" className="relative h-px">
        <span
          className={cn(
            "absolute inset-0 bg-dusk/30 transition-opacity duration-(--duration-quick) ease-fade",
            !passing && "opacity-0",
          )}
        />
        <Pass on={passing} />
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The roster on the page.

/**
 * A roster entry: the name with the age aside and, in a roomy float, the
 * state line, or with `cue` how she seems beside the name, as far as the line
 * goes. In the band it sits in a row, its open hairline under the name.
 */
function Entry({
  entry,
  line,
  cue = false,
  row,
  open,
  wash,
  stack = false,
  oneLine = false,
}: {
  entry: CastEntry;
  line: boolean;
  cue?: boolean;
  row: boolean;
  open: boolean;
  wash: { key: string; style: CSSProperties } | undefined;
  stack?: boolean;
  /** The name kept to one line, where the roster counts on its height. */
  oneLine?: boolean;
}) {
  const age = ageOf(entry);
  const text = line ? stateLine(entry) : "";
  const beside = cue && !line ? cueOf(entry) : "";
  return (
    <button
      type="button"
      data-cast-entry=""
      data-present={entry.state.present ? "true" : "false"}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(event) => toggleCast(entry.id, event.currentTarget)}
      className={cn(
        "group press relative grid rounded-sm py-0.5 text-left touch:min-h-11",
        // Room around the glyphs, so the focus ring never touches them; the names stay put.
        stack
          ? "-mx-1.5 w-[calc(100%+0.75rem)] min-w-0 content-center px-1.5 touch:h-11"
          : row
            ? "-mx-1 px-1 whitespace-nowrap"
            : "-mx-1.5 w-[calc(100%+0.75rem)] px-1.5",
        beside !== "" && "grid-cols-[fit-content(70%)_minmax(0,1fr)] items-baseline gap-x-2",
      )}
    >
      {/* The open entry's hairline: in the float's margin, under the name in the band's row. */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute rounded-full bg-dusk transition-opacity duration-(--duration-quick) ease-fade",
          row
            ? "inset-x-1 bottom-0 h-0.5 touch:bottom-1.5"
            : stack
              ? "inset-y-1 left-0 w-0.5"
              : "inset-y-1 -left-1.5 w-0.5",
          open ? "opacity-100" : "opacity-0",
        )}
      />
      <span
        className={cn(
          GROUP_HEADING,
          "wrap-break-word",
          stack && "line-clamp-2",
          oneLine && "line-clamp-1",
        )}
      >
        {!stack && !row && <PersonFace entryId={entry.id} className="mr-1.5 size-5" />}
        <span
          className={cn(
            "underline underline-offset-4",
            open
              ? "decoration-transparent"
              : "decoration-control-edge group-hover:decoration-current group-focus-visible:decoration-current",
          )}
        >
          {entry.anchor.name}
        </span>
        {age !== "" && <span className="font-normal text-reed"> ({age})</span>}
      </span>
      {beside !== "" && (
        <span
          key={wash?.key ?? "still"}
          data-cast-cue=""
          data-cast-changed={wash === undefined ? undefined : ""}
          style={wash?.style}
          className="max-w-full justify-self-start truncate rounded-sm text-narration text-note transition-colors duration-(--duration-tint-quick) ease-fade group-hover:text-ink"
        >
          {beside}
        </span>
      )}
      {text !== "" && (
        <span
          key={wash?.key ?? "still"}
          data-cast-changed={wash === undefined ? undefined : ""}
          style={wash?.style}
          className="line-clamp-2 justify-self-start rounded-sm text-narration text-note transition-colors duration-(--duration-tint-quick) ease-fade group-hover:text-ink"
        >
          {text}
        </span>
      )}
    </button>
  );
}

/** A wrapped summary keeps its chevron level with the first line. */
const SUMMARY = cn(
  SUMMARY_LINE,
  "max-w-full cursor-default items-start py-0.5 touch:py-[0.8125rem]",
);

/** A native disclosure under the roster: the rest of the present, or the away. */
function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="disclosure">
      <summary className={SUMMARY}>
        {/* One line, as the roster's room counts it; the open list has the whole name. */}
        <span className="desktop:truncate">{summary}</span>
        <DisclosureChevron className="mt-px" />
      </summary>
      {/* The fold clips what it holds: room for the focus ring of the entries at its ends. */}
      <div className="py-1">{children}</div>
    </details>
  );
}

/** Items with the removal line set where the removed entry was. */
function withRemoval<T>(
  items: T[],
  removal: CastRemoval | null,
  present: boolean,
): (T | CastRemoval)[] {
  if (removal === null || removal.present !== present) return items;
  const at = Math.min(removal.index, items.length);
  return [...items.slice(0, at), removal, ...items.slice(at)];
}

const isRemoval = (item: CastEntry | CastRemoval): item is CastRemoval => "name" in item;

/**
 * The roster on the page. In the float: "Cast", at most five present
 * entries (with their state lines where the column and the page have room), the rest and
 * the away in disclosures, and the status line. On the phone's band: the
 * names wrapped over at most two lines, then "and 2 more" or "and 3 away".
 */
export function CastPanel({
  placement,
  portraitColumn,
}: {
  placement: "float" | "band";
  portraitColumn?: RefObject<HTMLDivElement | null>;
}) {
  const visible = useCastVisible();
  const register = useChat(discoveredRegister);
  const busy = useChat(busyOf);
  const openId = useCastSurface((state) => (state.open ? state.entryId : null));
  const surfaceOpen = useCastSurface((state) => state.open);
  const change = useChat(latestChange);
  const removal = useCastRemoval();
  const narrow = useFormFactor() === "tablet";
  const coarse = useCoarsePointer();
  const [roster, setRoster] = useState<HTMLElement | null>(null);
  const room = useRosterRoom(roster);
  const mountedAt = useMountedAt();
  const placed = useChat(castPlaced);
  if (!visible) return null;
  const listed = listedEntries(register);
  const { present, away } = split(listed, placed);
  // On tablets the roster runs beside wrapped text: names alone, as many as ever.
  const fit = narrow
    ? { lines: false, shown: Math.min(present.length, ROSTER), folded: false }
    : rosterFit(room, present.length, { away: away.length > 0, coarse });
  const line = fit.lines;
  const first = present.slice(0, fit.shown);
  const more = present.slice(fit.shown);
  // The open surface carries this operation's one light, including at the full roster.
  const passing = busy && !surfaceOpen;
  const entry = (item: CastEntry, line: boolean, row = false, stack = false) => (
    <Entry
      entry={item}
      line={line}
      cue={placement === "float" && !narrow && !row}
      row={row}
      stack={stack}
      oneLine={placement === "float" && !narrow}
      open={item.id === openId}
      wash={washOf(change, item.id, ["activity", "mood"], mountedAt)}
    />
  );

  if (placement === "band") {
    if (portraitColumn !== undefined) {
      return (
        <StackRoster
          present={present}
          away={away}
          removal={removal}
          passing={passing}
          portraitColumn={portraitColumn}
          entry={(item) => entry(item, false, false, true)}
        />
      );
    }
    return (
      <BandRoster
        present={present}
        away={away}
        removal={removal}
        passing={passing}
        entry={(item) => entry(item, false, true)}
      />
    );
  }

  const list = (items: (CastEntry | CastRemoval)[], label: string, enter: boolean) => (
    <ul aria-label={label} className="grid gap-1">
      {items.map((item, index) =>
        isRemoval(item) ? (
          <li key="removed">
            <RemovalLine removal={item} />
          </li>
        ) : (
          <li
            key={item.id}
            className={cn(enter && "arrive stagger")}
            style={enter ? staggerStep(index) : undefined}
          >
            {entry(item, line)}
          </li>
        ),
      )}
    </ul>
  );
  if (fit.folded && coarse) {
    return (
      <div ref={setRoster} data-cast="" className="mt-4 grid gap-1.5 font-story">
        <Heading passing={passing} band={false} />
        <Button
          variant="link"
          size="inline"
          data-cast-tail=""
          aria-haspopup="dialog"
          aria-expanded={surfaceOpen && openId === null}
          onClick={(event) => openCast(null, event.currentTarget)}
          className="min-h-11 justify-self-start font-story text-note"
        >
          {`Show all ${formatCount(present.length + away.length)}`}
        </Button>
        <Status />
      </div>
    );
  }
  if (fit.folded) {
    return (
      <div ref={setRoster} data-cast="" className="mt-4 grid gap-1.5 font-story">
        <BandRoster
          present={present}
          away={away}
          removal={removal}
          passing={passing}
          entry={(item) => entry(item, false, true)}
          float
        />
      </div>
    );
  }
  const shownFirst = withRemoval(first, removal, true);
  return (
    <div ref={setRoster} data-cast="" className="mt-4 grid gap-1.5 font-story">
      <Heading passing={passing} band={false} />
      {shownFirst.length > 0 && list(shownFirst, "Cast", true)}
      {more.length > 0 && (
        <Disclosure summary={`and ${formatCount(more.length)} more`}>
          {list(more, "More of the cast", false)}
        </Disclosure>
      )}
      {away.length > 0 && (
        <Disclosure summary={awayText(away, present.length > 0, narrow)}>
          {list(away, "Away", false)}
        </Disclosure>
      )}
      {removal !== null && !removal.present && <RemovalLine removal={removal} />}
      <Status />
    </div>
  );
}

/** Names beside the reply portrait, fitted before paint to its measured column. */
function StackRoster({
  present,
  away,
  removal,
  passing,
  portraitColumn,
  entry,
}: {
  present: CastEntry[];
  away: CastEntry[];
  removal: CastRemoval | null;
  passing: boolean;
  portraitColumn: RefObject<HTMLDivElement | null>;
  entry: (item: CastEntry) => ReactNode;
}) {
  const rosterOpen = useCastSurface((state) => state.open && state.entryId === null);
  const failed = useChat((state) => state.cast.status === "failed" && keeperTargetUncovered(state));
  const unread = useChat(sheetUnread);
  const busy = useChat(busyOf);
  const waiting = useChat(sheetWaiting);
  const waitingText = useWaitingText();
  const statusCopy = useChat(castStatus);
  const previousWhileWriting = useChat(writingFromPreviousReply);
  const reduced = useReducedMotion();
  const explanation = failed || unread ? statusCopy.full : waiting ? waitingText : statusCopy.full;
  const compact =
    failed || unread ? statusCopy.compact : waiting ? waitingText : statusCopy.compact;
  const text =
    removal !== null
      ? `${removal.name} removed.`
      : failed || unread || waiting || statusCopy === CAST_STATUS_COPY.reading
        ? compact
        : busy
          ? "Updating…"
          : previousWhileWriting
            ? "As of the previous reply"
            : compact;
  const announcement =
    removal === null
      ? failed || unread
        ? explanation
        : previousWhileWriting && !waiting && !busy && removal === null
          ? ""
          : text
      : `${text}${failed || unread ? ` ${explanation}` : ""}`;
  const row = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const awayProbe = useRef<HTMLSpanElement>(null);
  const [dimensions, setDimensions] = useState("");
  useLayoutEffect(() => {
    const column = portraitColumn.current;
    const element = row.current;
    if (column === null || element === null) return;
    let fonts = 0;
    const measure = () => {
      setDimensions(
        `${column.getBoundingClientRect().height}|${element.getBoundingClientRect().width}|${fonts}`,
      );
    };
    const fontLoaded = () => {
      fonts = fonts + 1;
      measure();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    observer.observe(element);
    document.fonts.addEventListener("loadingdone", fontLoaded);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fontLoaded);
    };
  }, [portraitColumn]);
  const tailOf = (count: number) =>
    present.length > count
      ? count === 0
        ? `Show all ${formatCount(present.length + away.length)}`
        : `and ${formatCount(present.length - count + away.length)} more`
      : away.length > 0
        ? awayText(away, count > 0, true)
        : "";
  // Include every input to the fixed rows, as well as the clamped name rows.
  const probe = `${dimensions}|clamp:2|${present.map((item) => `${item.id}:${item.anchor.name}:${ageOf(item)}`).join()}|${away.map((item) => `${item.id}:${item.anchor.name}`).join()}|${tailOf(0)}|${tailOf(present.length)}|retry:${failed}:${unread}|undo:${removal?.entryId ?? ""}:${removal?.name ?? ""}|${text}`;
  const [fit, setFit] = useState({ probe: "", count: present.length, namedAway: false });
  const measuring = fit.probe !== probe;
  const count = measuring ? present.length : fit.count;
  // During the pre-paint measurement, also lay out the possible tail action.
  const tail =
    (!measuring && fit.namedAway ? awayText(away, count > 0) : tailOf(count)) ||
    (measuring ? tailOf(0) : "");
  useLayoutEffect(() => {
    if (!measuring) return;
    const element = row.current;
    const column = portraitColumn.current;
    if (element === null || column === null) return;
    const names = [...element.querySelectorAll<HTMLElement>("[data-cast-name]")];
    const budget = column.getBoundingClientRect().height;
    const gap = Number.parseFloat(getComputedStyle(element).rowGap) || 0;
    const heading = element.firstElementChild?.getBoundingClientRect().height ?? 0;
    const statusHeight = status.current?.getBoundingClientRect().height ?? 0;
    const actionHeight = actions.current?.getBoundingClientRect().height ?? 0;
    // Fixed parts first. Check each candidate with its own tail requirement,
    // including the all-names candidate that can dispense with the action row.
    let fitted = 0;
    let namesHeight = 0;
    for (let candidate = 1; candidate <= names.length; candidate++) {
      namesHeight += (names[candidate - 1]?.getBoundingClientRect().height ?? 0) + gap;
      const hasActions =
        candidate < present.length || away.length > 0 || failed || unread || removal !== null;
      if (
        heading + gap + statusHeight + namesHeight + (hasActions ? actionHeight + gap : 0) <=
        budget
      ) {
        fitted = candidate;
      }
    }
    // Fit names first. The away identity only uses the fixed action row's
    // remaining width, never a name slot or an additional line of height.
    let namedAway = false;
    const measureAway = awayProbe.current;
    const actionRow = actions.current;
    if (fitted === present.length && away.length === 1 && measureAway && actionRow) {
      const siblings = [...actionRow.children].filter(
        (child) => child instanceof HTMLElement && !child.hasAttribute("data-cast-tail"),
      );
      const spacing = Number.parseFloat(getComputedStyle(actionRow).columnGap) || 0;
      const available =
        actionRow.getBoundingClientRect().width -
        siblings.reduce((width, child) => width + child.getBoundingClientRect().width, 0) -
        spacing * siblings.length;
      measureAway.style.width = `${Math.max(0, available)}px`;
      const line = Number.parseFloat(getComputedStyle(measureAway).lineHeight);
      namedAway =
        available > 0 &&
        measureAway.scrollWidth <= available + 0.5 &&
        measureAway.getBoundingClientRect().height <= Math.min(2 * line, actionHeight) + 0.5;
    }
    setFit({ probe, count: fitted, namedAway });
  }, [measuring, probe, present.length, away.length, failed, unread, removal, portraitColumn]);
  const action =
    "self-stretch justify-start border-0 touch:min-w-8.5 after:inset-y-0 touch:after:inset-y-0 first:after:left-0 touch:first:after:left-0 scale-100! active:opacity-70 transition-opacity duration-(--duration-quick) ease-fade";
  return (
    <div
      ref={row}
      data-cast=""
      data-cast-stack=""
      className="relative grid content-start gap-1 font-story"
    >
      <Heading passing={passing} band statusSlot />
      <span
        ref={awayProbe}
        aria-hidden="true"
        className="pointer-events-none invisible absolute top-0 left-0 overflow-hidden whitespace-normal text-note"
      >
        {awayText(away, present.length > 0)}
      </span>
      {count > 0 && (
        <ul aria-label="Cast" className="grid gap-1">
          {present.slice(0, count).map((item, index) => (
            <li
              key={item.id}
              data-cast-name=""
              className="arrive stagger min-w-0"
              style={staggerStep(Math.min(index, ROSTER - 1))}
            >
              {entry(item)}
            </li>
          ))}
        </ul>
      )}
      {(tail !== "" || failed || unread || removal !== null) && (
        <div ref={actions} className="flex min-h-6 items-stretch gap-x-6 touch:h-11">
          {tail !== "" && (
            <Button
              variant="link"
              size="inline"
              data-cast-tail=""
              aria-haspopup="dialog"
              aria-expanded={rosterOpen}
              onClick={(event) => openCast(null, event.currentTarget)}
              className={cn(
                action,
                "min-w-0 shrink whitespace-normal text-left font-story text-note",
              )}
            >
              <span className="line-clamp-2">{tail}</span>
            </Button>
          )}
          {(failed || unread) && (
            <TryAgain
              failed={failed}
              className={cn(action, "shrink-0 whitespace-nowrap font-sans")}
            />
          )}
          {removal !== null && (
            <UndoRemoval
              removal={removal}
              className={cn(action, "shrink-0 whitespace-nowrap font-sans")}
            />
          )}
        </div>
      )}
      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </span>
      <div
        ref={status}
        aria-hidden="true"
        className={cn("min-w-0 font-sans text-meta text-reed", count > 0 ? "h-5" : "min-h-5")}
      >
        <MotionScope>
          <AnimatePresence initial={false} mode="wait">
            <m.p
              key={text}
              data-cast-status=""
              data-cast-updating={text === "Updating…" ? "" : undefined}
              data-cast-removed={removal !== null ? "" : undefined}
              {...fading()}
              transition={fade(reduced ? "--duration-quick" : "--duration-arrive")}
              className={cn(count > 0 ? "truncate" : "line-clamp-2", removal !== null && "flex")}
            >
              {removal !== null ? (
                <>
                  <span className="min-w-0 truncate">{removal.name}</span>
                  <span className="shrink-0 whitespace-pre"> removed.</span>
                </>
              ) : (
                text
              )}
            </m.p>
          </AnimatePresence>
        </MotionScope>
      </div>
    </div>
  );
}

/**
 * The band's roster: "Cast", then the names with their ages wrapped over at
 * most two lines, then "and 2 more" (those that would need a third, and the
 * away) or "and 3 away", which open the roster. Laid out in full, measured,
 * then cut; again whenever the names or the band's width change.
 */
function BandRoster({
  present,
  away,
  removal,
  passing,
  entry,
  float = false,
}: {
  present: CastEntry[];
  away: CastEntry[];
  removal: CastRemoval | null;
  passing: boolean;
  entry: (item: CastEntry) => ReactNode;
  /** Under the float's picture, which spaces it, where a pointer is at hand. */
  float?: boolean;
}) {
  const rosterOpen = useCastSurface((state) => state.open && state.entryId === null);
  const surfaceOpen = useCastSurface((state) => state.open);
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // The heading's width too: reduced motion reserves the room for "Updating…".
  const [headingWidth, setHeadingWidth] = useState(0);
  useEffect(() => {
    const element = row.current;
    const heading = element?.firstElementChild;
    if (element == null || heading == null) return;
    const observer = new ResizeObserver((found) => {
      for (const { target, contentRect } of found) {
        (target === element ? setWidth : setHeadingWidth)(Math.round(contentRect.width));
      }
    });
    observer.observe(element);
    observer.observe(heading);
    return () => observer.disconnect();
  }, []);
  const probe = `${present.map((item) => `${item.id}:${item.anchor.name}:${ageOf(item)}`).join()}|${away.map((item) => item.anchor.name).join()}|${removal?.entryId ?? ""}:${removal?.name ?? ""}|${width}|${headingWidth}`;
  const [fit, setFit] = useState({ probe: "", count: present.length });
  const measuring = fit.probe !== probe;
  const count = measuring ? present.length : fit.count;
  useLayoutEffect(() => {
    if (!measuring) return;
    const element = row.current;
    if (element === null) return;
    const names = [...element.querySelectorAll<HTMLElement>("[data-cast-name]")];
    const tops = [...new Set(names.map((name) => name.offsetTop))].sort((a, b) => a - b);
    const second = tops[1] ?? tops[0] ?? 0;
    const tail = element.querySelector<HTMLElement>("[data-cast-tail]");
    const fits = tops.length <= 2 && (tail === null || tail.offsetTop <= second);
    if (fits) return setFit({ probe, count: present.length });
    // The most names that leave room for "and 2 more" on the second line.
    const room = Math.max(tail?.offsetWidth ?? 0, 80) + 16;
    const right = element.getBoundingClientRect().right;
    let count = names.filter((name) => name.offsetTop <= second).length;
    while (count > 1) {
      const last = names[count - 1];
      if (last === undefined || last.offsetTop < second) break;
      if (right - last.getBoundingClientRect().right >= room) break;
      count--;
    }
    setFit({ probe, count: Math.max(1, count) });
  }, [measuring, probe, present.length]);

  const hidden = present.length - count;
  const tail =
    hidden > 0
      ? `and ${formatCount(hidden + away.length)} more`
      : away.length > 0
        ? // The float's column is a phone's width at most: a count leaves room for a name.
          awayText(away, present.length > 0, float)
        : "";
  const items = withRemoval(present.slice(0, count), removal, true);
  return (
    <div data-cast={float ? undefined : ""} className={cn("grid", !float && "mt-3")}>
      <div
        ref={row}
        className="flex flex-wrap items-baseline gap-x-4 gap-y-1 font-story touch:gap-y-3"
      >
        <Heading passing={passing} band={!float} />
        {items.length > 0 && (
          <ul aria-label="Cast" className="contents">
            {items.map((item, index) =>
              isRemoval(item) ? (
                <li key="removed">
                  <RemovalLine removal={item} />
                </li>
              ) : (
                <li
                  key={item.id}
                  data-cast-name=""
                  className="arrive stagger max-w-full"
                  style={staggerStep(Math.min(index, ROSTER - 1))}
                >
                  {entry(item)}
                </li>
              ),
            )}
          </ul>
        )}
        {tail !== "" && (
          <Button
            variant="link"
            size="inline"
            data-cast-tail=""
            aria-haspopup="dialog"
            aria-expanded={rosterOpen}
            onClick={(event) => openCast(null, event.currentTarget)}
          >
            {tail}
          </Button>
        )}
        {removal !== null && !removal.present && <RemovalLine removal={removal} />}
      </div>
      <Status live={!surfaceOpen} />
    </div>
  );
}

/**
 * The phone header's quiet control: the record surface at the roster. It
 * holds still while the cast updates: the hairline under the roster's
 * heading carries that.
 */
export function CastHeaderControl() {
  const visible = useCastVisible();
  const open = useCastSurface((state) => state.open && state.entryId === null);
  if (!visible) return null;
  return (
    <Button
      aria-label="Show the cast"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(event) => openCast(null, event.currentTarget)}
      className="gap-1 px-2 touch:px-2"
    >
      Cast
    </Button>
  );
}

// ---------------------------------------------------------------------------
// The record surface.

/** Focus after the surface closes: Undo on a removal's line, else what opened it. */
function focusAfterClose(anchor: HTMLElement | null): HTMLElement | false {
  const undo = [...document.querySelectorAll<HTMLElement>("[data-cast] [data-cast-undo]")].find(
    (control) => control.checkVisibility(),
  );
  if (undo !== undefined) return undo;
  return anchor?.isConnected === true ? anchor : false;
}

/**
 * The one record surface of the chat: on tablet and desktop a non-modal
 * popover beside the roster entry that opened it (never over the portrait),
 * or above the control that opened it; the keyboard-aware drawer on phones.
 * Opening focuses its heading, never a field; closing returns focus to what
 * opened it. A Clear closes it.
 */
export function CastSurface() {
  const phone = useFormFactor() === "phone";
  const open = useCastSurface((state) => state.open);
  const anchor = useCastSurface((state) => state.anchor);
  const side = useCastSurface((state) => state.side);
  const heading = useRef<HTMLHeadingElement>(null);
  const finalFocus = () => focusAfterClose(anchor);

  if (phone) {
    return (
      <Drawer
        open={open}
        onOpenChange={(next) => {
          if (!next) closeCast();
        }}
        keyboardAware
        showSwipeHandle
      >
        <DrawerContent initialFocus={heading} finalFocus={finalFocus}>
          <SurfaceBody heading={heading} drawer />
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        // A press on the control that opened it toggles it there instead.
        const target = details.event.target;
        if (
          details.reason === "outside-press" &&
          target instanceof Node &&
          anchor?.contains(target)
        ) {
          return;
        }
        closeCast();
      }}
    >
      <PopoverContent
        anchor={anchor}
        // Beside a roster entry, from its top; beside a menu's control, rising from its foot, so
        // neither covers the portrait or the roster above it. Else below, else above.
        side="inline-end"
        align={side === "inline-end" ? "start" : "end"}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "end" }}
        // Its values are controls now, laid over the composer's: a layer of its own.
        positionMethod="fixed"
        initialFocus={heading}
        finalFocus={finalFocus}
        className="max-h-[min(40rem,80dvh,var(--available-height))] w-[26rem] max-w-[calc(100vw-2rem)] p-0"
      >
        <SurfaceBody heading={heading} drawer={false} />
      </PopoverContent>
    </Popover>
  );
}

/** The surface's title, as its primitive names it: the popover's or the drawer's. */
function Title({
  drawer,
  heading,
  quiet = false,
  children,
}: {
  drawer: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  /** The roster's "Cast", in the float label's quiet voice; a record's title is the name. */
  quiet?: boolean;
  children: ReactNode;
}) {
  const className = cn(
    "min-w-0 flex-1 wrap-break-word outline-none",
    quiet
      ? "font-semibold font-sans text-ink text-lead"
      : "font-semibold font-story text-ink text-lead",
  );
  return drawer ? (
    <DrawerTitle ref={heading} tabIndex={-1} className={className}>
      {children}
    </DrawerTitle>
  ) : (
    <PopoverTitle ref={heading} tabIndex={-1} className={className}>
      {children}
    </PopoverTitle>
  );
}

function CloseControl() {
  return (
    <DrawerClose render={<Button size="icon" aria-label="Close the cast" />}>
      <CloseIcon />
    </DrawerClose>
  );
}

/**
 * The surface header's part while the cast updates: "Updating…" after the
 * title, and the light passing along the header's lower edge. The drawer, modal,
 * says it; beside the popover the panel already does.
 */
function SurfaceUpdating({ drawer }: { drawer: boolean }) {
  const busy = useChat(busyOf);
  return (
    <>
      <Updating
        shown
        live={drawer}
        className="self-center whitespace-nowrap px-1 font-sans text-meta text-reed"
      />
      <Pass on={busy} />
    </>
  );
}

function SurfaceBody({
  heading,
  drawer,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  drawer: boolean;
}) {
  const entryId = useCastSurface((state) => state.entryId);
  return (
    <>
      {entryId === null ? (
        <RosterView heading={heading} drawer={drawer} />
      ) : (
        <RecordView key={entryId} entryId={entryId} heading={heading} drawer={drawer} />
      )}
    </>
  );
}

/** The surface at the roster: everyone listed, present then away, each opening her record. */
function RosterView({
  heading,
  drawer,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  drawer: boolean;
}) {
  const register = useChat(discoveredRegister);
  const placed = useChat(castPlaced);
  const { present, away } = split(listedEntries(register), placed);
  const list = useRef<HTMLDivElement>(null);
  /** To someone's record in the drawer's long page, an away one unfolded, with the focus on its name. */
  const jump = (entryId: string) => {
    const item = list.current?.querySelector<HTMLElement>(`[data-cast-record="${entryId}"]`);
    const folded = item?.querySelector<HTMLDetailsElement>(":scope > details");
    if (folded) folded.open = true;
    item?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    item
      ?.querySelector<HTMLElement>(":scope > h3, :scope > details > summary")
      ?.focus({ preventScroll: true });
  };
  const people = [...present, ...away];
  const row = (entry: CastEntry) => {
    const age = ageOf(entry);
    const line = stateLine(entry);
    return (
      <li key={entry.id}>
        <button
          type="button"
          onClick={() => showCastEntry(entry.id)}
          className="group press -mx-1.5 grid w-[calc(100%+0.75rem)] rounded-sm px-1.5 py-1 text-left touch:min-h-11"
        >
          <span className={GROUP_HEADING}>
            <PersonFace entryId={entry.id} className="mr-1.5 size-6" />
            {entry.anchor.name}
            {age !== "" && <span className="font-normal text-reed"> ({age})</span>}
          </span>
          {line !== "" && (
            <span className="text-narration text-note transition-colors duration-(--duration-tint-quick) ease-fade group-hover:text-ink">
              {line}
            </span>
          )}
        </button>
      </li>
    );
  };
  return (
    <>
      <EditorHeader
        title={
          <Title drawer={drawer} heading={heading} quiet>
            Cast
          </Title>
        }
        actions={<SurfaceUpdating drawer={drawer} />}
        close={
          drawer ? (
            <CloseControl />
          ) : (
            <Button size="icon" aria-label="Close the cast" onClick={closeCast}>
              <CloseIcon />
            </Button>
          )
        }
      />
      {drawer && people.length > 1 && (
        <nav
          aria-label="Go to someone"
          data-cast-jump=""
          className="flex shrink-0 gap-x-1 overflow-x-auto overscroll-contain border-rush border-b px-3"
        >
          {people.map((entry) => (
            <Button
              key={entry.id}
              onClick={() => jump(entry.id)}
              className={cn(
                "px-2 font-story touch:px-2",
                (entry.state.present || !placed) && "text-ink",
              )}
            >
              <span className="max-w-48 truncate">{entry.anchor.name}</span>
            </Button>
          ))}
        </nav>
      )}
      <EditorBody className="grid content-start gap-3 font-story pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div ref={list} className="contents">
          {present.length > 0 && (
            <ul aria-label="Present" className="grid gap-1">
              {present.map((entry) =>
                drawer ? (
                  <li
                    key={entry.id}
                    data-cast-record={entry.id}
                    className="grid scroll-mt-4 gap-3 border-rush border-b pb-4"
                  >
                    <h3 tabIndex={-1} className={cn(GROUP_HEADING, "outline-none")}>
                      {entry.anchor.name}
                      {ageOf(entry) !== "" && (
                        <span className="font-normal text-reed"> ({ageOf(entry)})</span>
                      )}
                    </h3>
                    <PersonPicture entry={entry} />
                    <RecordText entry={entry} />
                    <Button
                      variant="remove"
                      className="-ml-2 justify-self-start px-2 touch:px-2"
                      onClick={() => removeFromCast(entry)}
                    >
                      Remove from cast
                    </Button>
                  </li>
                ) : (
                  row(entry)
                ),
              )}
            </ul>
          )}
          {away.length > 0 && (
            <section aria-label="Away" className="grid gap-1">
              <p className="font-sans text-meta text-reed">Away</p>
              <ul className="grid gap-1">
                {away.map((entry) =>
                  drawer ? (
                    <li key={entry.id} data-cast-record={entry.id} className="scroll-mt-4">
                      <details className="disclosure">
                        <summary className={SUMMARY_LINE}>
                          {entry.anchor.name}
                          <DisclosureChevron />
                        </summary>
                        <div className="grid gap-3 pt-3">
                          <PersonPicture entry={entry} />
                          <RecordText entry={entry} />
                          <Button
                            variant="remove"
                            className="-ml-2 justify-self-start px-2 touch:px-2"
                            onClick={() => removeFromCast(entry)}
                          >
                            Remove from cast
                          </Button>
                        </div>
                      </details>
                    </li>
                  ) : (
                    row(entry)
                  ),
                )}
              </ul>
            </section>
          )}
        </div>
        <Status />
      </EditorBody>
    </>
  );
}

/**
 * One entry's record: its name and age as the title, the record itself,
 * each detail corrected where it stands, then Remove from cast, which
 * closes the surface and leaves Undo in the roster.
 */
function RecordView({
  entryId,
  heading,
  drawer,
}: {
  entryId: string;
  heading: RefObject<HTMLHeadingElement | null>;
  drawer: boolean;
}) {
  const live = useChat((state) => discoveredRegister(state).entries.find((e) => e.id === entryId));
  const open = useCastSurface((state) => state.open);
  // The primitive retains this component during its exit. Keep the last record
  // for that exit too; the live roster and Undo still update immediately.
  const [last, setLast] = useState(live);
  if (live !== undefined && live !== last) setLast(live);
  const entry = live ?? (open ? undefined : last);
  const fromRoster = useCastSurface((state) => state.fromRoster);
  // Gone (a Clear, a deletion's undo): back to the roster.
  if (entry === undefined) return <RosterView heading={heading} drawer={drawer} />;
  const age = ageOf(entry);

  return (
    <>
      <EditorHeader
        back={
          fromRoster && (
            <Button
              size="icon"
              aria-label="Back to the cast"
              onClick={() => showCastEntry(null)}
              className="-ml-2"
            >
              <BackIcon />
            </Button>
          )
        }
        title={
          <Title drawer={drawer} heading={heading}>
            {entry.anchor.name}
            {age !== "" && <span className="font-normal text-reed"> ({age})</span>}
          </Title>
        }
        actions={<SurfaceUpdating drawer={drawer} />}
        close={
          drawer ? (
            <CloseControl />
          ) : (
            <Button size="icon" aria-label="Close the cast" onClick={closeCast}>
              <CloseIcon />
            </Button>
          )
        }
      />
      <EditorBody>
        <PersonPicture entry={entry} />
        <RecordText key={entry.id} entry={entry} />
      </EditorBody>
      <EditorFooter>
        <Button
          variant="remove"
          onClick={() => removeFromCast(entry)}
          className="-ml-2 justify-self-start px-2 touch:px-2"
        >
          Remove from cast
        </Button>
      </EditorFooter>
    </>
  );
}

/**
 * A field's keywords, each its own highlight, when it reads as a short list
 * (at most eight pieces of at most `words` words, none led by a conjunction:
 * "shy, but warms up" or "loyal, if guarded" is a phrase); else null, and it
 * reads as written.
 */
function keywordsOf(text: string, words: number): string[] | null {
  const parts = text
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const listed = parts.every(
    (part) =>
      part.split(/\s+/).length <= words &&
      !/^(and|or|but|yet|so|if|when|unless|though|although|except)\b/i.test(part),
  );
  return parts.length >= 1 && parts.length <= 8 && listed ? parts : null;
}

/** One field in reading mode: its tone, its correction's hairline, its wash. */
function Field({
  entry,
  field,
  corrected,
  wash,
}: {
  entry: CastEntry;
  field: TextField;
  corrected: boolean;
  wash: { key: string; style: CSSProperties } | undefined;
}) {
  const tone = TONES[field];
  const text = castFieldText(entry, field);
  const words = KEYWORD_WORDS[field];
  const keywords = words === undefined ? null : keywordsOf(text, words);
  const marks = {
    "data-cast-field": field,
    "data-cast-corrected": corrected ? "" : undefined,
    "data-cast-changed": wash === undefined ? undefined : "",
  };
  return keywords === null ? (
    <span key={wash?.key ?? "still"} {...marks} style={wash?.style}>
      {text}
    </span>
  ) : (
    <span
      key={wash?.key ?? "still"}
      {...marks}
      style={wash?.style}
      className="flex flex-wrap gap-x-2 gap-y-1"
    >
      {keywords.map((word, at) => {
        // Keyed by the word and its occurrence (a list may repeat one), as sheet/TokenField.tsx
        // does; the hidden comma keeps the words apart when read aloud or copied.
        const occurrence = keywords.slice(0, at).filter((other) => other === word).length;
        return (
          <span key={`${occurrence}:${word}`} data-tone={tone} className="tone-wash">
            {at > 0 && <span className="sr-only">, </span>}
            {word}
          </span>
        );
      })}
    </span>
  );
}

/** Revert, under the corrected field: a quiet line taking it back to the recorded value. */
function Revert({ entry, field }: { entry: CastEntry; field: TextField }) {
  return (
    <div className="mt-1 grid justify-items-start touch:mt-2.5">
      <Button
        variant="link"
        size="inline"
        onClick={() => chatStore.getState().revertCast(entry.id, field)}
        className="font-sans text-meta"
      >
        Revert {CAST_FIELD_LABELS[field].toLowerCase()}
      </Button>
    </div>
  );
}

/**
 * The record: its sections, each under one quiet heading and only when it
 * holds something, but for Intimate, which says when nothing is known yet.
 * Now (Last seen, once away) leads with the activity, set apart on a hairline
 * frame; every other field is a labelled row, and a phone too narrow for two
 * columns sets each label over its value. Every value is corrected where it
 * stands (EditableValue), on touch once "Correct details" says so, since a
 * tap there is how the record is scrolled and read; the details not recorded
 * wait under "More details", to be written there.
 */
export function RecordText({ entry }: { entry: CastEntry }) {
  const record = useRef<HTMLFieldSetElement>(null);
  const canonical = useChat((state) =>
    currentRegister(state).entries.find((item) => item.id === entry.id),
  );
  const truth = canonical && effectiveCastAnchor(canonical);
  type Place = "shown" | "hidden" | "missing";
  const [editing, setEditing] = useState<{ field: TextField; place: Place } | null>(null);
  const [saved, setSaved] = useState<TextField | null>(null);
  const refocus = useRef<TextField | null>(null);
  const coarse = useCoarsePointer();
  const [correcting, setCorrecting] = useState(false);
  const editable = !coarse || correcting;
  useLayoutEffect(() => {
    const field = refocus.current;
    if (field === null) return;
    refocus.current = null;
    const button = record.current?.querySelector<HTMLButtonElement>(`[data-cast-edit="${field}"]`);
    // A late sheet can move an empty field behind the spoiler warning.
    if (!button) {
      record.current
        ?.querySelector<HTMLElement>("[data-cast-hidden] > summary")
        ?.focus({ preventScroll: true });
      return;
    }
    // A correction may move into a folded section. Keep focus on the
    // summary until its contents are visible, unless the user moves on.
    const folded = button.closest<HTMLDetailsElement>("details:not([open])");
    if (folded) {
      const summary = folded.querySelector("summary");
      summary?.focus({ preventScroll: true });
      if (folded.hasAttribute("data-cast-hidden")) return;
      folded.open = true;
      // Include ::details-content, whose transition belongs to the subtree.
      const transitions = folded
        .getAnimations({ subtree: true })
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished);
      void Promise.allSettled(transitions).then(() => {
        if (folded.open && document.activeElement === summary) button.focus();
      });
    } else button.focus({ preventScroll: true });
  });
  const correction = useChat((state) => state.cast.corrections[entry.id]);
  const change = useChat(latestChange);
  const mountedAt = useMountedAt();
  const corrections = new Set<TextField>([
    ...(Object.keys(correction?.anchor ?? {}) as TextField[]),
    ...(Object.keys(correction?.state ?? {}) as TextField[]),
  ]);
  // Freeze the location of an open draft across keeper and sheet updates.
  // Never move a public editor into the spoiler disclosure while it has focus.
  const place = (field: TextField): Place => {
    if (editing?.field === field) return editing.place;
    const shown = isAnchorField(field) ? entry.anchor[field] : entry.state[field];
    if (corrections.has(field) || shown !== "") return "shown";
    return isAnchorField(field) && truth?.[field] ? "hidden" : "missing";
  };
  const editor = (field: TextField, children: ReactNode, source = entry) => (
    <EditableValue
      editable={editable}
      entry={source}
      concealedUpdate={editing?.place === "missing" && isAnchorField(field) && !!truth?.[field]}
      field={field}
      saved={saved === field}
      onStart={() => {
        setSaved(null);
        setEditing({ field, place: place(field) });
      }}
      onFinish={(changed, keepFocus) => {
        setSaved(changed ? field : null);
        refocus.current = keepFocus ? field : null;
        setEditing(null);
      }}
    >
      {children}
    </EditableValue>
  );
  const value = (field: TextField) => (
    <>
      {editor(
        field,
        <Field
          entry={entry}
          field={field}
          corrected={corrections.has(field)}
          wash={washOf(change, entry.id, [field], mountedAt)}
        />,
      )}
      {editable && corrections.has(field) && <Revert entry={entry} field={field} />}
    </>
  );
  // The scene is an intimate one, or has just shown something of her: what a reader opens her for.
  const bare =
    entry.state.present &&
    (entry.state.arousal !== "" ||
      CAST_BODY_FIELDS.some((field) => change?.fields.get(entry.id)?.has(field)));
  // Of someone nothing is known at all, one line says so for the whole record.
  const sectionsHold = SECTIONS.some(([, fields]) =>
    fields.some((field) => place(field) === "shown"),
  );
  const sections = SECTIONS.flatMap(([title, fields], index) => {
    const shown = fields.filter((field) => place(field) === "shown");
    if (shown.length === 0) {
      return title === "Intimate" && sectionsHold
        ? [
            <p key={title} data-cast-unknown="" className="font-sans text-note text-reed">
              Intimate: nothing known yet
            </p>,
          ]
        : [];
    }
    const now = index === 0;
    const lead = now && shown[0] === "activity";
    const rows = lead ? shown.slice(1) : shown;
    const folds = title === "Looks" || title === "Intimate";
    const content = (
      <section
        key={title}
        aria-label={folds ? title : undefined}
        className={cn(
          "grid gap-2",
          now && "-mx-[calc(--spacing(3)+1px)] rounded-md border border-rush p-3",
        )}
      >
        {/* A folded section's summary is its heading. */}
        {!folds && (
          <h3 className={SECTION_LABEL}>{now && !entry.state.present ? "Last seen" : title}</h3>
        )}
        {lead && <div className="text-ink text-lead">{value("activity")}</div>}
        {rows.length > 0 && (
          <dl className="grid grid-cols-1 gap-y-1 @[20rem]:grid-cols-[5.5rem_minmax(0,1fr)] @[20rem]:gap-x-2">
            {rows.map((field) => (
              <div
                key={field}
                className={cn(
                  "col-span-full grid grid-cols-subgrid items-baseline",
                  editing?.field === field && "@max-[28rem]:grid-cols-1",
                )}
              >
                <dt className="font-sans text-meta text-reed">{CAST_FIELD_LABELS[field]}</dt>
                <dd className="min-w-0 wrap-break-word text-narration text-ui">{value(field)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    );
    return title === "Looks" || title === "Intimate" ? (
      <SectionFold key={title} title={title} opens={title === "Intimate" && bare}>
        {content}
      </SectionFold>
    ) : (
      content
    );
  });
  const unrecorded = SECTIONS.flatMap(([, fields]) =>
    fields.filter((field) => place(field) === "missing"),
  );
  // A disguise or approximation can have both a public value and a different
  // underlying one. Keep its single correction control on the public row. One
  // that only words what she is known by differently keeps nothing from anyone.
  const concealed = CAST_ANCHOR_FIELDS.filter(
    (field) =>
      place(field) === "hidden" ||
      (place(field) === "shown" &&
        truth?.[field] &&
        !sameDetail(truth[field], entry.anchor[field])),
  );
  return (
    <fieldset
      ref={record}
      aria-label={`${entry.anchor.name} record`}
      className="@container grid min-w-0 gap-3 font-story"
    >
      {sections.length > 0 ? (
        sections
      ) : (
        <p className="font-sans text-note text-reed">No details known yet.</p>
      )}
      {editable && unrecorded.length > 0 && (
        <details className="disclosure font-sans">
          <summary className={SUMMARY_LINE}>
            More details
            <DisclosureChevron />
          </summary>
          <dl className="mt-2 grid grid-cols-1 gap-y-2 font-story @[20rem]:grid-cols-[6.5rem_minmax(0,1fr)] @[20rem]:gap-x-3">
            {unrecorded.map((field) => (
              <div
                key={field}
                className={cn(
                  "col-span-full grid grid-cols-subgrid items-baseline",
                  editing?.field === field && "@max-[28rem]:grid-cols-1",
                )}
              >
                <dt className="font-sans text-meta text-reed">{CAST_FIELD_LABELS[field]}</dt>
                <dd className="min-w-0 wrap-break-word text-narration text-ui">
                  {editor(field, <span className="font-sans text-note text-reed">Add</span>)}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <HiddenFromYou
        entry={entry}
        record={record}
        hiddenEditors={concealed.filter((field) => place(field) === "hidden")}
        fixed={
          concealed.length === 0
            ? null
            : () => (
                <>
                  <p className="text-note text-reed">
                    These details may differ from what you know. Correcting one makes your edit
                    visible in this chat.
                  </p>
                  <dl className="grid gap-y-2 px-2 font-story @[20rem]:grid-cols-[5.5rem_minmax(0,1fr)] @[20rem]:gap-x-2">
                    {concealed.map((field) => (
                      <div
                        key={field}
                        className="col-span-full grid grid-cols-subgrid items-baseline"
                      >
                        <dt className="font-sans text-meta text-reed">
                          {CAST_FIELD_LABELS[field]}
                        </dt>
                        <dd className="min-w-0 wrap-break-word text-narration text-ui">
                          {place(field) === "hidden"
                            ? editor(field, truth?.[field], canonical)
                            : truth?.[field]}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </>
              )
        }
      />
      {(editing !== null || corrections.size > 0 || (coarse && correcting)) && (
        <p className="font-sans text-note text-reed">
          Corrections to looks and character hold for this chat; the current state yields to the
          next update.
        </p>
      )}
      {coarse && (
        <Button
          aria-pressed={correcting}
          onClick={() => {
            setEditing(null);
            setSaved(null);
            setCorrecting(!correcting);
          }}
          className="-ml-2 justify-self-start px-2 font-sans touch:px-2"
        >
          {correcting ? "Done correcting" : "Correct details"}
        </Button>
      )}
    </fieldset>
  );
}

/**
 * A section folded to its heading. It opens as the owner last left that
 * section in this chat, in whoever's record; before they chose, as `opens`
 * says when the record opens, and then holds still while it is read.
 */
function SectionFold({
  title,
  opens,
  children,
}: {
  title: "Looks" | "Intimate";
  opens: boolean;
  children: ReactNode;
}) {
  const [first] = useState(opens);
  const open = useCastFold(title) ?? first;
  return (
    <details
      className="disclosure"
      open={open}
      onToggle={(event) => {
        const now = event.currentTarget.open;
        if (now !== open) setCastFold(title, now);
      }}
    >
      <summary className={cn(SUMMARY_LINE, "font-sans")}>
        <h3>{title}</h3>
        <DisclosureChevron />
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

/**
 * "Hidden from you": what the story keeps from the player about this entry,
 * for the owner to look at and to end. Reading it spoils the story, so it is
 * the record's last disclosure, closed whenever the record opens, and its
 * closed summary says what opening shows. Each scene value is read only, with End
 * under it: the owner's correction for this chat, which takes the field out
 * of what the narrator and the keeper read. An ended field says so where it
 * stood, with Undo, until the cast next updates. Nothing here is washed as
 * changed: a wash would draw the eye to it.
 *
 * Focus follows the action (End to its Undo, Undo back to its End). When an
 * update takes the line or the section that held the focus, it moves to the
 * section's next action, else its summary, else the surface's heading.
 */
function HiddenFromYou({
  hiddenEditors,
  fixed,
  entry,
  record,
}: {
  entry: CastEntry;
  hiddenEditors: readonly TextField[];
  fixed: (() => ReactNode) | null;
  record: RefObject<HTMLFieldSetElement | null>;
}) {
  const recorded = useChat((state) => recordedHidden(state, entry.id));
  const ended = useChat((state) => state.cast.corrections[entry.id]?.hidden);
  const section = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const next = useRef<{ field: CastStateField; to: "end" | "undo" } | null>(null);
  const held = useRef(false);
  const shown = useRef<readonly string[]>([]);
  const id = useId();
  const entryId = entry.id;
  useEffect(
    () =>
      // As the store changes and before the record renders it: whether the focus stands in what
      // may now leave. References alone are compared: a listener sees every state the store
      // passes through, where nothing derived may be read.
      chatStore.subscribe((state, before) => {
        if (
          state.cast.snapshots !== before.cast.snapshots ||
          state.cast.sheet !== before.cast.sheet ||
          state.cast.memory !== before.cast.memory ||
          state.cast.corrections[entryId] !== before.cast.corrections[entryId]
        )
          held.current = section.current?.contains(document.activeElement) === true;
      }),
    [entryId],
  );
  const fields = NOW.filter((field) => recorded?.[field] !== undefined);
  // What stands in the section now: each value, or the line that says it ended.
  const standing = fields.map(
    (field) => `${field}:${ended?.[field] === undefined ? "end" : "undo"}`,
  );
  if (fixed) standing.push("fixed", ...hiddenEditors.map((field) => `fixed:${field}`));
  useLayoutEffect(() => {
    const wanted = next.current;
    const left = held.current && shown.current.some((item) => !standing.includes(item));
    next.current = null;
    held.current = false;
    shown.current = standing;
    const within = section.current;
    if (wanted !== null) {
      within
        ?.querySelector<HTMLElement>(`[data-cast-hidden-${wanted.to}="${wanted.field}"]`)
        ?.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    // Only when something the focus could stand on left, and the focus did not survive it.
    if (!left || (within?.contains(active) === true && active?.closest("[inert]") === null)) return;
    const action = [
      ...(within?.querySelectorAll<HTMLElement>("[data-cast-hidden-action]") ?? []),
    ].find((item) => item.closest("[inert]") === null);
    const heading = record.current
      ?.closest('[role="dialog"]')
      ?.querySelector<HTMLElement>('h2[tabindex="-1"]');
    (action ?? within?.querySelector("summary") ?? heading)?.focus({ preventScroll: true });
  });
  if (fields.length === 0 && !fixed) {
    if (open) setOpen(false);
    return null;
  }
  return (
    <details
      ref={section}
      data-cast-hidden=""
      className="disclosure group font-sans"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-opens`}
        className={cn(SUMMARY_LINE, "flex-wrap gap-y-0")}
      >
        <span id={`${id}-title`}>Hidden from you</span>
        <DisclosureChevron />
        <span id={`${id}-opens`} className="basis-full text-meta group-open:hidden">
          Opening shows what the story keeps from you.
        </span>
      </summary>
      <div className="grid gap-2 pt-2">
        {open && fixed?.()}
        {fields.length > 0 && (
          <>
            <p className="text-note text-reed">
              End a hidden scene detail that no longer holds. Undo stays until the cast next
              updates.
            </p>
            <dl className="grid grid-cols-1 gap-y-2 font-story @[20rem]:grid-cols-[5.5rem_minmax(0,1fr)] @[20rem]:gap-x-2">
              {fields.map((field) => {
                const label = CAST_FIELD_LABELS[field];
                const lower = label.toLowerCase();
                const over = ended?.[field] !== undefined;
                return (
                  <div
                    key={field}
                    data-cast-hidden-field={field}
                    data-ended={over ? "" : undefined}
                    className="col-span-full grid grid-cols-subgrid items-baseline"
                  >
                    <dt className="font-sans text-meta text-reed">{label}</dt>
                    <dd className="min-w-0 wrap-break-word text-narration text-ui">
                      <Unfold show={!over}>
                        {recorded?.[field]}
                        <div className="mt-1 grid justify-items-start touch:min-h-11 touch:content-center">
                          <Button
                            variant="link"
                            size="inline"
                            data-cast-hidden-action=""
                            data-cast-hidden-end={field}
                            aria-label={`End hidden ${lower}`}
                            onClick={() => {
                              next.current = { field, to: "undo" };
                              chatStore.getState().endCastHidden(entry.id, field);
                            }}
                            // A word this short needs a wider plate to reach 44px on touch.
                            className="font-sans text-meta touch:after:-inset-x-3"
                          >
                            End
                          </Button>
                        </div>
                      </Unfold>
                      <Unfold show={over}>
                        <InlineStatus
                          as="span"
                          role="presentation"
                          className="flex flex-wrap items-baseline gap-x-2 py-0.5 font-sans text-meta touch:min-h-11 touch:items-center"
                        >
                          <span aria-live="polite" className="text-reed">
                            <span className="sr-only">Hidden {lower} ended.</span>
                            <span aria-hidden="true">Ended.</span>
                          </span>
                          <Button
                            variant="link"
                            size="inline"
                            data-cast-hidden-action=""
                            data-cast-hidden-undo={field}
                            aria-label={`Undo ending hidden ${lower}`}
                            onClick={() => {
                              next.current = { field, to: "end" };
                              chatStore.getState().restoreCastHidden(entry.id, field);
                            }}
                            className="text-meta"
                          >
                            Undo
                          </Button>
                        </InlineStatus>
                      </Unfold>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </>
        )}
      </div>
    </details>
  );
}

/**
 * A recorded value, corrected where it stands: at rest the value as the
 * record shows it, on the open prose face (a wash, an edge and a pencil under
 * a pointer or the keyboard's focus, a hairline and the pencil on touch);
 * pressed, the same words in a field. Not `editable`, it is the value alone. Enter or
 * leaving the field saves a change as the owner's correction (its Revert
 * takes it back); Escape keeps the record as it was, without closing the
 * surface. A snapshot landing meanwhile leaves the edit alone and says so.
 */
function EditableValue({
  editable,
  concealedUpdate,
  entry,
  field,
  saved,
  onStart,
  onFinish,
  children,
}: {
  editable: boolean;
  entry: CastEntry;
  field: TextField;
  saved: boolean;
  concealedUpdate: boolean;
  onStart: () => void;
  onFinish: (changed: boolean, keepFocus: boolean) => void;
  children: ReactNode;
}) {
  const label = CAST_FIELD_LABELS[field];
  const current = castFieldText(entry, field);
  const [draft, setDraft] = useState<{ initial: string; text: string } | null>(null);
  const settled = useRef(false);

  if (!editable) return children;
  if (draft === null) {
    return (
      <>
        <button
          type="button"
          data-cast-edit={field}
          onClick={() => {
            settled.current = false;
            onStart();
            setDraft({ initial: current, text: current });
          }}
          className={EDITABLE_AT_REST}
        >
          <EditIcon
            size={16}
            className="pointer-events-none absolute top-2 right-2 text-reed opacity-0 transition-opacity duration-(--duration-quick) ease-fade group-hover/value:opacity-100 group-focus-visible/value:opacity-100 touch:opacity-100"
          />
          <span className="sr-only">Correct {label.toLowerCase()}: </span>
          {children}
        </button>
        {saved && <InlineSave status={{ kind: "saved" }} noun="cast record" />}
      </>
    );
  }

  const finish = (save: boolean, keepFocus: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const value = draft.text.trim();
    const changed = save && value !== draft.initial;
    if (changed) {
      chatStore
        .getState()
        .correctCast(
          entry.id,
          isAnchorField(field)
            ? { anchor: { [field]: value } as Partial<CastAnchor> }
            : { state: { [field]: value } as Partial<CastState> },
        );
    }
    setDraft(null);
    onFinish(changed, keepFocus);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !isComposing(event)) {
      event.preventDefault();
      finish(true, true);
    } else if (event.key === "Escape") {
      // Cancels the correction before the surface would close.
      event.preventDefault();
      event.stopPropagation();
      finish(false, true);
    }
  };
  return (
    <span className="grid gap-1">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: the field opens because its value was pressed.
        autoFocus
        aria-label={label}
        data-cast-field={field}
        value={draft.text}
        {...charLimit(castFieldLimit(field), draft.text)}
        rows={1}
        autoComplete="off"
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        onBlur={() => finish(true, false)}
        onKeyDown={onKeyDown}
        className={cn(PROSE_FIELD, "-mx-2 w-[calc(100%+1rem)] text-ink touch:text-lead")}
      />
      <Button
        variant="outline"
        className="hidden justify-self-start font-sans touch:inline-flex"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => finish(true, true)}
      >
        Done
      </Button>
      {(concealedUpdate || current !== draft.initial) && (
        <InlineStatus as="span" role="status" className="font-sans text-meta">
          Updated behind this edit
        </InlineStatus>
      )}
    </span>
  );
}

/** A value at rest: the prose field's open face, so it reads as something to correct. */
const EDITABLE_AT_REST = cn(
  PROSE_FACE,
  "group/value relative -mx-2 block w-[calc(100%+1rem)] pr-8 text-left touch:min-h-11",
);
