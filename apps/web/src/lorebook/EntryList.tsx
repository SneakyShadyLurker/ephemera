import {
  entryActivation,
  entryTitle,
  LOREBOOK_RULES,
  type Lorebook,
  type LorebookEntry,
} from "@ephemera/core";
import { Link } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  memo,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { EmptyState } from "@/app/EmptyState.tsx";
import { NextIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { NumberField } from "@/components/ui/number-field";
import { ROW_CONTENT, rowLayout } from "@/components/ui/row-layout";
import { SearchField } from "@/components/ui/search-field";
import { SWITCH_ROOT_SM, SWITCH_THUMB_SM, SwitchField } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { countOf, formatCount } from "@/lib/text";
import { HELP } from "../sheet/fields.ts";
import {
  bookSettings,
  cachedEntrySettings,
  entriesToFix,
  entryBadKeys,
  findEntries,
  type ListGroup,
  listOrder,
  type ShownGroup,
} from "./book.ts";
import { entryCues, percent, poolsText, SHARED_BUDGET } from "./copy.ts";
import { ActivationMark } from "./marks.tsx";

/** Keywords a row shows before "and N more"; the line truncates anyway. */
const ROW_KEYS = 6;

/**
 * What stands between the entries placed before and after the definition:
 * the character whose card holds the book, or, for a library book read with
 * whichever characters it is linked to, the definition itself.
 */
export type ListBand = { kind: "character"; id: string; name: string } | { kind: "definition" };

interface ListProps {
  band: ListBand;
  book: Lorebook;
  /** React keys of the entries, parallel to them. */
  keys: string[];
  open: number | null;
  onOpen: (index: number) => void;
  onBook: (change: Partial<Lorebook>) => void;
  onToggleEnabled: (index: number) => void;
  /** Find text and scroll position, kept while an entry is open on narrow screens. */
  find: { query: string; toFix: boolean };
  onFind: (find: { query: string; toFix: boolean }) => void;
  /** A row to focus: the next one after a removal, or the one an entry was opened from. */
  focusRequest: { index: number } | null;
}

/** The list's inline padding, shared with the lorebook header's frames. */
export const LIST_INSET = { start: "pl-5 tablet:pl-6", end: "pr-5 tablet:pr-6" } as const;
export const LIST_X = cn(LIST_INSET.start, LIST_INSET.end);

/** The id around the book's Chaining switch, which an entry's "Open book settings" focuses. */
const CHAINING_ID = "book-chaining";

/** Focuses the book's Chaining switch, scrolled into view, its Book settings opened first. */
export function focusChaining() {
  const control = document.querySelector<HTMLElement>(`#${CHAINING_ID} [role="switch"]`);
  const settings = control?.closest("details");
  if (!control) return;
  if (settings && !settings.open) settings.open = true;
  // An opening disclosure renders its contents only as its unfold starts: focus waits for them.
  let frames = 0;
  const focus = () => {
    if (!control.checkVisibility() && frames++ < 30) {
      requestAnimationFrame(focus);
      return;
    }
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "nearest" });
  };
  focus();
}

/**
 * The book's reading rules: scan depth and budget, blank meaning the
 * defaults, and Chaining. Closed under "Book settings" with its answer
 * beside it, so the entries lead the pane.
 */
const BookSettings = memo(function BookSettings({
  depth,
  effectiveDepth: shownDepth,
  budget,
  chaining,
  onBook,
}: {
  depth: number | null;
  effectiveDepth: number;
  budget: number | null;
  chaining: boolean;
  onBook: ListProps["onBook"];
}) {
  const answer = `Last ${countOf(shownDepth, "message")}, ${budget === null ? "default budget" : `${formatCount(budget)} tokens`}, chaining ${chaining ? "on" : "off"}`;
  return (
    <details className={cn(LIST_X, "disclosure pt-2")}>
      <summary className="flex min-h-12 w-fit max-w-full cursor-pointer list-none flex-wrap items-baseline gap-x-2 gap-y-0.5 text-ink text-ui [&::-webkit-details-marker]:hidden">
        <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap font-medium">
          Book settings
          <DisclosureChevron className="text-reed" />
        </span>
        <span className="min-w-0 text-pretty text-meta text-reed">{answer}</span>
      </summary>
      <section aria-label="How the book is read" className="grid gap-3 pt-1 pb-4">
        <div className="grid gap-3 tablet:grid-cols-2">
          <div className="grid min-w-0 gap-1.5">
            <span className="text-note text-reed">Scan depth, in messages</span>
            <NumberField
              label="Scan depth"
              value={depth}
              min={0}
              max={LOREBOOK_RULES.maxScanDepth}
              inputClassName="placeholder:text-reed"
              onValueChange={(value) =>
                onBook({ scanDepth: value === null ? undefined : Math.trunc(value) })
              }
            />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <span className="text-note text-reed">Token budget</span>
            <NumberField
              label="Token budget"
              value={budget}
              min={0}
              step={128}
              inputClassName="placeholder:text-reed"
              onValueChange={(value) =>
                onBook({
                  tokenBudget: value === null || value <= 0 ? undefined : Math.trunc(value),
                })
              }
            />
          </div>
        </div>
        <p className={HELP}>
          {shownDepth === 0
            ? "No message is read for keywords; only constant entries go in."
            : `Keywords are looked for in the last ${countOf(shownDepth, "message")}.`}{" "}
          {budget === null
            ? "Entries fill up to a quarter of the model's context window."
            : `Entries fill up to ${formatCount(budget)} tokens, never more than a quarter of the model's context window.`}{" "}
          {SHARED_BUDGET}{" "}
          {chaining
            ? "Entries' text is also read for keywords, so one entry can bring in another."
            : "Entries' text isn't read for keywords."}
          {depth === null && " Empty fields use the defaults."}
        </p>
        <div id={CHAINING_ID} className="border-rush border-t pt-3">
          <SwitchField
            label="Chaining"
            description="Entries can bring in other entries their text mentions"
            checked={chaining}
            onCheckedChange={(on) => onBook({ recursiveScanning: on })}
          />
        </div>
      </section>
    </details>
  );
});

/** Focuses an entry's row in the list, scrolled into view. */
function focusRow(list: HTMLElement | null, index: number | undefined) {
  if (index === undefined) return;
  const row = list?.querySelector<HTMLElement>(`[data-entry="${index}"] [data-row]`);
  row?.focus({ preventScroll: true });
  // Rows off screen are skipped by content-visibility; bring the focused one into view.
  row?.scrollIntoView({ block: "nearest" });
}

const GROUP_TEXT: Record<ListGroup, { label: string; meta?: string }> = {
  before: { label: "Before the character" },
  after: { label: "After the character" },
  examples: { label: "With the example dialogue" },
  authorsNote: { label: "With the Author's Note" },
  chat: {
    label: "In the chat",
    meta: "Entries in the chat sit among the messages, deepest first",
  },
  notSent: { label: "Not sent" },
};

/**
 * The entry list: settings, a sticky Find, then the entries in the order the
 * prompt speaks them, around the character's band and, below a chat history
 * band, those joined into the Author's Note or placed among the messages.
 */
export function EntryList(props: ListProps) {
  const { book, keys, open, find, onFind, focusRequest } = props;
  const _findId = useId();
  const query = useDeferredValue(find.query);
  // Typing in an entry changes the book with every key; the list follows a moment later,
  // so the editor never waits for thousands of rows to be sorted and checked. Only while
  // the entries stay where they are: after an add, a removal or an undo (each gives the
  // entries new keys) the rows' indexes, which their actions use, must be the book's own.
  const deferredBook = useDeferredValue(book);
  const deferredKeys = useDeferredValue(keys);
  const listed = deferredKeys === keys ? deferredBook : book;
  const shown = useMemo(
    () => findEntries(listed.entries, query, find.toFix),
    [listed.entries, query, find.toFix],
  );
  const toFix = useMemo(() => entriesToFix(listed.entries), [listed.entries]);
  const order = useMemo(() => listOrder(shown), [shown]);
  // Rows that arrive after the list first shows (a placement change, a new entry) fade in;
  // nothing animates on load.
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  const [focus, setFocus] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  // One tab stop: the row last focused, else the open one, else the first.
  const stop = [focus, open].find((index) => index !== null && order.includes(index)) ?? order[0];
  const filtering = query.trim() !== "" || find.toFix;
  const { depth, effectiveDepth, budget, chaining } = bookSettings(book);

  useEffect(() => {
    if (focusRequest === null) return;
    setFocus(focusRequest.index);
    focusRow(list.current, focusRequest.index);
  }, [focusRequest]);

  const onKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    // Only keys on a row move or switch; a row's own switch keeps its keys.
    if (!(event.target instanceof Element) || event.target.closest("[data-row]") === null) return;
    const current = order.indexOf(focus ?? stop ?? -1);
    const move = (to: number) => {
      event.preventDefault();
      focusRow(list.current, order[Math.max(0, Math.min(order.length - 1, to))]);
    };
    switch (event.key) {
      case "ArrowDown":
        return move(current + 1);
      case "ArrowUp":
        return move(current - 1);
      case "Home":
        return move(0);
      case "End":
        return move(order.length - 1);
      case "ArrowRight":
        if (focus !== null) {
          event.preventDefault();
          props.onOpen(focus);
        }
        return;
      case " ": {
        if (focus === null || book.entries[focus] === undefined) return;
        event.preventDefault();
        props.onToggleEnabled(focus);
        return;
      }
    }
  };

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] pb-10">
      <BookSettings
        depth={depth}
        effectiveDepth={effectiveDepth}
        budget={budget}
        chaining={chaining}
        onBook={props.onBook}
      />
      <div
        className={cn(
          LIST_X,
          "sticky top-0 z-(--z-raised) flex items-center gap-2 bg-canvas pt-2 pb-3",
        )}
      >
        <SearchField
          label="Find entries"
          value={find.query}
          placeholder="Find by title, keyword or text"
          onChange={(event) => onFind({ ...find, query: event.target.value })}
          className="flex-1"
        />
        {toFix > 0 && (
          <Button
            variant="outline"
            aria-pressed={find.toFix}
            onClick={() => onFind({ ...find, toFix: !find.toFix })}
            className="text-ember aria-pressed:bg-error-surface"
          >
            {formatCount(toFix)} to fix
          </Button>
        )}
      </div>
      {order.length === 0 && filtering ? (
        <EmptyState
          compact
          title="No entries match."
          className={cn(LIST_X, "border-rush border-t")}
          actions={
            <Button variant="outline" onClick={() => onFind({ query: "", toFix: false })}>
              Clear find
            </Button>
          }
        />
      ) : (
        <ol
          ref={list}
          aria-label="Entries in prompt order"
          onKeyDown={onKeyDown}
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] border-rush border-t"
        >
          <EntryGroups
            entries={listed.entries}
            shown={shown}
            keys={keys}
            open={open}
            stop={stop}
            settled={settled}
            filtering={filtering}
            bandKind={props.band.kind}
            bandId={props.band.kind === "character" ? props.band.id : undefined}
            bandName={props.band.kind === "character" ? props.band.name : undefined}
            onFocus={setFocus}
            onOpen={props.onOpen}
            onToggleEnabled={props.onToggleEnabled}
          />
        </ol>
      )}
    </div>
  );
}

/**
 * The rendered entry groups and bands. Memoized on the deferred `entries` so
 * urgent keystrokes in the entry editor skip traversing thousands of rows,
 * while per-row `memo` updates only the single changed entry on the deferred pass.
 */
const EntryGroups = memo(function EntryGroups({
  entries,
  shown,
  keys,
  open,
  stop,
  settled,
  filtering,
  bandKind,
  bandId,
  bandName,
  onFocus,
  onOpen,
  onToggleEnabled,
}: {
  entries: readonly LorebookEntry[];
  shown: readonly ShownGroup[];
  keys: readonly string[];
  open: number | null;
  stop: number | undefined;
  settled: boolean;
  filtering: boolean;
  bandKind: ListBand["kind"];
  bandId: string | undefined;
  bandName: string | undefined;
  onFocus: (index: number) => void;
  onOpen: (index: number) => void;
  onToggleEnabled: (index: number) => void;
}) {
  const rows = (group: ShownGroup) =>
    group.indexes.map((index) => {
      const entry = entries[index];
      const key = keys[index] ?? String(index);
      if (entry === undefined) return null;
      return (
        <Row
          // A row that changes group is a new row there: it fades in rather than glides.
          key={`${group.group}:${key}`}
          index={index}
          entry={entry}
          open={open === index}
          tabStop={stop === index}
          arrives={settled}
          onFocus={onFocus}
          onOpen={onOpen}
          onToggleEnabled={onToggleEnabled}
        />
      );
    });
  const group = (id: ListGroup) => {
    const found = shown.find((item) => item.group === id);
    if (found === undefined) return null;
    return (
      <>
        <GroupHead
          label={GROUP_TEXT[id].label}
          meta={GROUP_TEXT[id].meta}
          count={found.indexes.length}
          total={found.total}
          filtering={filtering}
        />
        {rows(found)}
      </>
    );
  };
  const chatRegion = shown.some((item) => item.group === "authorsNote" || item.group === "chat");

  return (
    <>
      {group("before")}
      {bandKind === "character" && bandId !== undefined && bandName !== undefined ? (
        <CharacterBand id={bandId} name={bandName} />
      ) : (
        <DefinitionBand />
      )}
      {group("after")}
      {group("examples")}
      {chatRegion && <ChatBand />}
      {group("authorsNote")}
      {group("chat")}
      {group("notSent")}
    </>
  );
});

function GroupHead({
  label,
  meta,
  count,
  total,
  filtering,
}: {
  label: string;
  meta: string | undefined;
  count: number;
  total: number;
  filtering: boolean;
}) {
  return (
    <li className={cn(LIST_X, "grid gap-0.5 pt-4 pb-1.5")}>
      <span className="flex items-baseline gap-2">
        <span className="font-medium text-ink text-note">{label}</span>
        <span className="text-meta text-reed tabular-nums">
          {filtering ? `${formatCount(count)} of ${formatCount(total)}` : formatCount(total)}
        </span>
      </span>
      {meta !== undefined && <span className="text-pretty text-meta text-reed">{meta}</span>}
    </li>
  );
}

/** Where the chat history begins: entries below it are sent with or among the messages. */
function ChatBand() {
  return (
    <li className="relative mx-5 mt-4 mb-2 border-control-edge border-y py-2.5 pl-4 before:absolute before:top-2.5 before:bottom-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-control-edge tablet:mx-6 dark:bg-surface">
      <span className="block font-medium text-ink text-ui">Chat history</span>
      <span className="block text-meta text-reed">Your messages and the replies</span>
    </li>
  );
}

/** Where the character's own definition sits: the entries fall on either side of it. */
function CharacterBand({ id, name }: { id: string; name: string }) {
  return (
    <li className="relative mx-5 my-2 min-w-0 border-control-edge border-y tablet:mx-6 dark:bg-surface">
      <Link
        to="/characters/$id"
        params={{ id }}
        tabIndex={-1}
        className="block min-w-0 py-2.5 pr-3 pl-4 before:absolute before:top-2.5 before:bottom-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-control-edge row"
      >
        <span className="block truncate font-medium text-ink text-ui italic">{name}</span>
        <span className="block text-meta text-reed">Description</span>
      </Link>
    </li>
  );
}

/** A library book's band: the definition of whichever character it is read with. */
function DefinitionBand() {
  return (
    <li className="relative mx-5 my-2 border-control-edge border-y py-2.5 pl-4 before:absolute before:top-2.5 before:bottom-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-control-edge tablet:mx-6 dark:bg-surface">
      <span className="block font-medium text-ink text-ui">Character definition</span>
      <span className="block text-meta text-reed">The linked character's description</span>
    </li>
  );
}

const ROW_LI_BASE =
  "relative grid grid-cols-[minmax(0,1fr)_auto] items-center pr-3 [contain-intrinsic-size:auto_3.5rem] [content-visibility:auto] tablet:pr-4";
const ROW_LI_OPEN = `${ROW_LI_BASE} bg-surface-selected`;
const ROW_LI_ARRIVES = `${ROW_LI_BASE} change-arrive`;
const ROW_LI_OPEN_ARRIVES = `${ROW_LI_BASE} bg-surface-selected change-arrive`;
const ROW_BUTTON_CLASS = cn(rowLayout("entry"), "grid-cols-[2.25rem_minmax(0,1fr)_auto]");
const ROW_CONTENT_CLASS = cn(ROW_CONTENT, "col-start-2 row-start-1");
const ROW_TITLE_ON =
  "truncate text-ui transition-colors duration-(--duration-tint-quick) ease-fade text-ink";
const ROW_TITLE_OFF =
  "truncate text-ui transition-colors duration-(--duration-tint-quick) ease-fade text-reed";
const ROW_KEY_GOOD = "underline decoration-dotted underline-offset-3 decoration-control-edge";
const ROW_KEY_BAD = "underline decoration-dotted underline-offset-3 text-ember decoration-ember";

const Row = memo(function Row({
  index,
  entry,
  open,
  tabStop,
  arrives,
  onFocus,
  onOpen,
  onToggleEnabled,
}: {
  index: number;
  entry: LorebookEntry;
  open: boolean;
  tabStop: boolean;
  /** Fades in when it mounts: after the list first showed. */
  arrives: boolean;
  onFocus: (index: number) => void;
  onOpen: (index: number) => void;
  onToggleEnabled: (index: number) => void;
}) {
  const title = entryTitle(entry, index);
  const bad = entryBadKeys(entry);
  const settings = cachedEntrySettings(entry);
  const cues = entryCues(entry, settings);
  const pools = settings.poolNames;
  const rowClass = open
    ? arrives
      ? ROW_LI_OPEN_ARRIVES
      : ROW_LI_OPEN
    : arrives
      ? ROW_LI_ARRIVES
      : ROW_LI_BASE;
  return (
    <li data-entry={index} className={rowClass}>
      {open && (
        <span aria-hidden="true" className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-ink" />
      )}
      {/*
       * Named by its words, in reading order: "Edit" and the title lead, its
       * cues follow, its order number last, read after the cues although it
       * stands first. Speech input matches the name against the visible words.
       */}
      <button
        type="button"
        data-row=""
        tabIndex={tabStop ? 0 : -1}
        aria-current={open ? "true" : undefined}
        onFocus={() => onFocus(index)}
        onClick={() => onOpen(index)}
        className={ROW_BUTTON_CLASS}
      >
        <span className={ROW_CONTENT_CLASS}>
          <span className={entry.enabled ? ROW_TITLE_ON : ROW_TITLE_OFF}>
            <span className="name-only">Edit </span>
            {title}
            {pools.length > 0 && (
              // Its event pools, quiet beside the title; the line truncates them first.
              <span className="text-meta text-reed">
                <span className="name-only">,</span> <span aria-hidden="true">·</span>{" "}
                {poolsText(pools)}
              </span>
            )}
            <span className="name-only">,</span>
          </span>{" "}
          <span className="truncate text-meta text-reed">
            {cues.map((cue) => (
              <span key={cue.text} className={cue.ink ? "text-ink" : undefined}>
                {cue.text},{" "}
              </span>
            ))}
            <ActivationMark
              activation={entryActivation(entry, settings)}
              off={!entry.enabled}
              className="mr-1 inline-block align-[-0.1875rem]"
            />
            {entry.constant === true ? (
              settings.chance === null ? (
                <span className="text-ink">Always on</span>
              ) : (
                <>
                  <span className="text-ink">By chance</span>,{" "}
                  <span className="tabular-nums">{percent(settings.chance)}</span>
                </>
              )
            ) : entry.keys.length === 0 ? (
              "No keywords"
            ) : (
              <>
                {entry.keys.slice(0, ROW_KEYS).map((key, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: an imported book may repeat a key
                  <span key={`${at}-${key}`}>
                    {at > 0 && ", "}
                    <span className={bad.has(key) ? ROW_KEY_BAD : ROW_KEY_GOOD}>{key}</span>
                  </span>
                ))}
                {entry.keys.length > ROW_KEYS &&
                  `, and ${formatCount(entry.keys.length - ROW_KEYS)} more`}
              </>
            )}
            <span className="name-only">,</span>
          </span>
        </span>{" "}
        <span className="col-start-1 row-start-1 self-baseline pt-px text-right text-meta text-reed tabular-nums">
          {entry.insertionOrder}
          <span className="name-only"> in order</span>
        </span>
        <NextIcon size={16} className="col-start-3 row-start-1 text-reed" />
      </button>
      <span className="grid size-9 place-items-center touch:size-11">
        <button
          type="button"
          role="switch"
          aria-label={`${title} enabled`}
          aria-checked={entry.enabled}
          data-slot="switch"
          data-size="sm"
          data-checked={entry.enabled ? "" : undefined}
          data-unchecked={entry.enabled ? undefined : ""}
          tabIndex={-1}
          onClick={() => onToggleEnabled(index)}
          className={SWITCH_ROOT_SM}
        >
          <span
            data-slot="switch-thumb"
            data-checked={entry.enabled ? "" : undefined}
            data-unchecked={entry.enabled ? undefined : ""}
            className={SWITCH_THUMB_SM}
          />
        </button>
      </span>
    </li>
  );
});
