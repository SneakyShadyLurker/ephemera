import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { LampFlameIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, Unfold } from "@/components/ui/disclosure";
import { RadioSegment, RadioSegments } from "@/components/ui/radio-group";
import { rowLayout } from "@/components/ui/row-layout";
import { cn } from "@/lib/cn";
import { COLUMN } from "../../creator/Choose.tsx";
import { PortraitLeaf } from "../../portraits/Portrait.tsx";
import { ContextWindowNotice } from "../../settings/window-link.tsx";
import { CardReview } from "./CardReview.tsx";
import { rowStatus, runSummary } from "./copy.ts";
import { collectionStore, useCollection } from "./session.ts";
import {
  type CollectionCard,
  cardFailure,
  filterCounts,
  type ReviewFilter,
  remaining,
  shownCards,
} from "./store.ts";

const FILTERS: { value: ReviewFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "changed", label: "Changed" },
  { value: "unchanged", label: "Unchanged" },
  { value: "failed", label: "Failed" },
];

/**
 * The run in the column: the request as sent, the run's summary with
 * "Rework remaining", the filter and the rows. Rows keep their order and
 * place as results arrive; an open row's review unfolds below it.
 */
export function RunView() {
  return (
    <div className={cn(COLUMN, "grid gap-5 pt-6 pb-10 tablet:pt-10")}>
      <RequestText />
      <Summary />
      <WindowNotice />
      <Filter />
      <Rows />
    </div>
  );
}

/** The request as read-only text, three lines at most until the owner asks for the rest. */
function RequestText() {
  const request = useCollection((state) => state.request);
  const [whole, setWhole] = useState(false);
  const [long, setLong] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  const id = useId();

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new request is measured again.
  useLayoutEffect(() => {
    const node = text.current;
    if (node === null) return;
    const measure = () => {
      // Measured clamped: whether the request runs past its three lines at this width.
      if (!node.hasAttribute("data-whole")) setLong(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [request]);

  if (request === "") return null;
  return (
    <section aria-label="Your request" className="grid justify-items-start gap-1">
      <p
        ref={text}
        id={id}
        data-whole={whole ? "" : undefined}
        className={cn(
          "whitespace-pre-wrap wrap-break-word font-story text-ink text-story leading-7",
          !whole && "line-clamp-3",
        )}
      >
        {request}
      </p>
      {(long || whole) && (
        <Button
          size="text"
          className="-ml-2"
          aria-expanded={whole}
          aria-controls={id}
          onClick={() => setWhole(!whole)}
        >
          {whole ? "Show less" : "Show the whole request"}
        </Button>
      )}
    </section>
  );
}

/** "Stopped. 30 characters were not read." beside Rework remaining. */
function Summary() {
  const summary = useCollection(runSummary);
  const left = useCollection((state) => remaining(state).length);
  const retryAt = useCollection((state) => state.pause?.retryAt ?? 0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!retryAt) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const current = Date.now();
      setNow(current);
      if (current < retryAt) timer = setTimeout(check, retryAt - current);
    };
    check();
    return () => clearTimeout(timer);
  }, [retryAt]);
  const waiting = now < retryAt;
  if (summary === null) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="min-w-0 text-pretty text-reed text-ui">
        {summary}
        {waiting && ` Try again after ${new Date(retryAt).toLocaleTimeString()}.`}
      </p>
      {left > 0 && (
        <Button
          variant="outline"
          className="max-tablet:h-11"
          disabled={waiting}
          onClick={() => collectionStore.getState().reworkRemaining()}
        >
          Rework remaining {left}
        </Button>
      )}
    </div>
  );
}

/** A model without a context window refuses every card: the way to its window field, as every such refusal gives. */
function WindowNotice() {
  const unknown = useCollection((state) =>
    state.cards.some((card) => cardFailure(card) === "context_window_unknown"),
  );
  // The model the run was sent with, which a later model choice does not re-resolve.
  const model = useCollection((state) => state.sentModel);
  if (!unknown || model === null) return null;
  return (
    <p className="text-pretty wrap-anywhere text-ember text-note">
      <ContextWindowNotice model={model} />
    </p>
  );
}

function Filter() {
  const filter = useCollection((state) => state.filter);
  const counts = useCollection(useShallow(filterCounts));
  return (
    <RadioSegments<ReviewFilter>
      aria-label="Show"
      value={filter}
      onValueChange={(value) => collectionStore.getState().setFilter(value)}
      className="w-full grid-cols-2 tablet:w-fit tablet:grid-cols-4"
    >
      {FILTERS.map(({ value, label }) => (
        <RadioSegment
          key={value}
          value={value}
          className="tablet:px-4"
          // The checked segment fires no change: choosing it again still counts as choosing.
          onClick={() => collectionStore.getState().setFilter(value)}
        >
          <span>
            {label} <span className="tabular-nums">{counts[value]}</span>
          </span>
        </RadioSegment>
      ))}
    </RadioSegments>
  );
}

function Rows() {
  const cards = useCollection(useShallow(shownCards));
  const open = useCollection((state) => state.open);
  if (cards.length === 0) {
    return <p className="border-rush border-t py-5 text-reed text-ui">No character here.</p>;
  }
  return (
    <ul aria-label="Characters" className="grid border-rush border-t">
      {cards.map((card) => (
        <Row key={card.id} card={card} open={open.includes(card.id)} />
      ))}
    </ul>
  );
}

/** Whether a row has a review to open: placed or unplaced changes, or a summary. */
const hasReview = (card: CollectionCard): boolean =>
  card.store !== null &&
  card.run !== null &&
  (card.run.placed > 0 || card.run.unplaced > 0 || card.run.summary);

function Row({ card, open }: { card: CollectionCard; open: boolean }) {
  const panel = useId();
  const status = rowStatus(card);
  const disclosure = hasReview(card);
  const content = (
    <>
      <PortraitLeaf id={card.id} name={card.name} version={card.portrait} className="w-8" />
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 max-tablet:flex-col max-tablet:items-start">
        <span className="flex min-w-0 grow flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 wrap-break-word font-medium text-ink text-ui">{card.name}</span>
          {card.caption !== "" && <span className="text-meta text-reed">{card.caption}</span>}
        </span>
        <span
          className={cn(
            "flex items-center gap-1.5 text-note tabular-nums",
            status.failure ? "text-ember" : "text-reed",
          )}
        >
          {status.reading && <LampFlameIcon size={14} className="shrink-0" />}
          {status.text}
        </span>
      </span>
      {disclosure ? <DisclosureChevron className="text-reed" /> : <span aria-hidden="true" />}
    </>
  );
  const grid = "w-full grid-cols-[2rem_minmax(0,1fr)_1rem]";
  return (
    <li className="border-rush border-b">
      {disclosure ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => collectionStore.getState().setOpen(card.id, !open)}
          className={cn(rowLayout("collection"), grid)}
        >
          {content}
        </button>
      ) : (
        <div className={cn(rowLayout("collection", false), grid)}>{content}</div>
      )}
      {disclosure && (
        <Unfold show={open} id={panel}>
          <CardReview card={card} />
        </Unfold>
      )}
    </li>
  );
}
