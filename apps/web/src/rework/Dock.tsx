import { fieldLabel, type ReworkCard, type Unplaced } from "@ephemera/core";
import { AnimatePresence, useIsPresent } from "motion/react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { MotionScope } from "@/app/motion.tsx";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { NextIcon, PreviousIcon, StopIcon, UndoIcon } from "@/components/icons";
import { useModelChoice } from "@/components/model-select";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, SUMMARY_LINE } from "@/components/ui/disclosure";
import { cn } from "@/lib/cn";
import type { SaveStatus } from "../sheet/autosave.ts";
import { useFirstChangeScroll } from "./arrival.ts";
import { isRefusal } from "./Composer.tsx";
import { DockFrame, ICON_TARGET, TARGET } from "./DockFrame.tsx";
import { changes, lineOf } from "./line.ts";
import { reviewOrder } from "./order.ts";
import { reworkStore, useRework } from "./session.ts";
import {
  type Applied,
  acceptedChanges,
  leftByUndo,
  type ReviewChange,
  type ReworkView,
  reworkView,
} from "./store.ts";

/*
 * The rework's dock: one bar pinned under the sheet's scroller, its content
 * in a 40rem column. It carries the run (Stop), the review (Previous, Next,
 * Discard, Apply), its endings (stopped, failed, nothing to change) and the
 * applied state with Undo until Done. It rises on the spring when a run
 * starts and leaves on Done. One status node announces each transition;
 * failures go through an alert node instead.
 */

/** What a change that could not be placed says about why. */
const UNPLACED: Record<Unplaced, string> = {
  no_such_field: "The card has no such field.",
  missing: "The passage it names is not in the field.",
  ambiguous: "The passage it names occurs more than once.",
  overlap: "It overlaps an earlier change.",
  empty: "It would empty a field that must keep its text.",
  too_long: "The field would pass its length limit.",
};

/** The changes that could not be placed, as a disclosure: field, reason and the proposed text. */
export function Unplaceable({
  changes: all,
  base,
  allUnplaced,
}: {
  changes: ReviewChange[];
  base: ReworkCard | null;
  allUnplaced: boolean;
}) {
  const unplaced = all.flatMap((change) => (change.ok ? [] : [change]));
  if (unplaced.length === 0) return null;
  return (
    <details className="disclosure" open={allUnplaced || undefined}>
      <summary className={cn(SUMMARY_LINE, "touch:-my-1")}>
        {changes(unplaced.length)} won't apply
        <DisclosureChevron />
      </summary>
      <ul className="mt-2 grid max-h-[30dvh] gap-3 overflow-y-auto border-rush border-l pl-3">
        {unplaced.map((change) => (
          <li key={change.at} className="grid gap-0.5 text-note">
            <span className="font-medium text-ink">
              {change.field === null || base === null
                ? "Unknown field"
                : fieldLabel(change.field, base)}
            </span>
            <span className="text-reed">{UNPLACED[change.reason]}</span>
            {change.replace !== "" && (
              <span className="line-clamp-3 whitespace-pre-wrap wrap-break-word text-ink">
                {change.replace}
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

type DockProps = {
  /** The sheet's fields as they stand: whether Undo leaves fields typed in since Apply. */
  card: ReworkCard;
  /** The sheet's save status, as its header shows it: what the line says after Apply or Undo. */
  save: SaveStatus;
  /** Writes the store's `apply()` result through the sheet's `edit()`. */
  onApply: () => void;
  /** Writes the store's `undo(current)` result through the sheet's `edit()`. */
  onUndo: () => void;
  /** Opens the composer with the request (Try again, Edit request). */
  onCompose: () => void;
  /** The AI Rework button: where Undo and Done leave focus. */
  returnFocus: RefObject<HTMLButtonElement | null>;
};

export function Dock(props: DockProps) {
  // Without the answer's raw text: a delta that only grows it leaves the dock alone.
  const live = useRework(useShallow(reworkView));
  useFirstChangeScroll();
  const hidden = live.phase === "idle" || (live.phase === "review" && isRefusal(live.failure));
  const { model } = useModelChoice(live.model);
  return (
    // A clear replaces the whole boundary, immediately dropping every retained draft.
    <MotionScope key={live.characterId ?? "unbound"}>
      <AnimatePresence>
        {!hidden && <DockPresenter key="dock" {...props} live={live} model={model} />}
      </AnimatePresence>
    </MotionScope>
  );
}

/** All outgoing text and field comparisons belong to the last complete visible snapshot. */
function DockPresenter({
  card,
  save,
  onApply,
  onUndo,
  onCompose,
  returnFocus,
  live,
  model,
}: DockProps & { live: ReworkView; model: ReturnType<typeof useModelChoice>["model"] }) {
  const present = useIsPresent();
  const view = live;

  // Previous and Next: an index into the review order, reset for every run.
  const [nav, setNav] = useState<{ epoch: number; index: number | null }>({
    epoch: live.epoch,
    index: null,
  });
  if (nav.epoch !== live.epoch) setNav({ epoch: live.epoch, index: null });

  // Once the sheet saved what Apply or Undo wrote, the line says so until the next one,
  // whatever later edits do. Read at render, so no status the sheet passes through is missed.
  const [savedFor, setSavedFor] = useState<Applied | null>(null);
  if (live.applied !== null && save.kind === "saved" && savedFor !== live.applied) {
    setSavedFor(live.applied);
  }
  const saved = live.applied !== null && savedFor === live.applied;

  const status = useRef<HTMLParagraphElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const applying = useRef(false);
  const focusedEpoch = useRef(-1);
  const lineId = useId();

  // Submitting focuses the dock's line once; completion never moves focus.
  useEffect(() => {
    if (!present || live.phase !== "working" || focusedEpoch.current === live.epoch) return;
    focusedEpoch.current = live.epoch;
    status.current?.focus({ preventScroll: true });
  }, [live.phase, live.epoch, present]);

  // Apply leaves focus on Undo.
  useEffect(() => {
    if (!present || live.phase !== "applied" || !applying.current) return;
    applying.current = false;
    undo.current?.focus();
  }, [live.phase, present]);

  // After Undo has saved, its result stays a moment, then the bar leaves.
  const undoneSaved = live.applied?.undone != null && (saved || save.kind === "saved");
  useEffect(() => {
    if (!present || !undoneSaved) return;
    const timer = setTimeout(() => reworkStore.getState().finish(), 4000);
    return () => clearTimeout(timer);
  }, [undoneSaved, present]);

  const order = reviewOrder(view.changes);
  const index = nav.index !== null && nav.index < order.length ? nav.index : null;
  const currentChange = index === null ? undefined : order[index];
  const current =
    currentChange === undefined || view.base === null
      ? null
      : `Change ${(index ?? 0) + 1} of ${order.length}, ${fieldLabel(currentChange.field, view.base)}`;
  const line = lineOf(view, model, current, saved ? null : save);
  const accepted = acceptedChanges(view).length;
  const rejected = view.changes.filter(
    (change) => change.ok && change.decision === "rejected",
  ).length;
  const applyLine = `${accepted === 0 ? "Nothing to apply" : `${changes(accepted)} to apply`}${rejected > 0 ? `, ${rejected} rejected` : ""}`;
  const edited = view.phase === "applied" ? leftByUndo(view, card) : [];
  const writtenFields = Object.keys(view.applied?.written ?? {}).length;

  const goTo = (next: number) => {
    const change = order[next];
    if (change === undefined) return;
    setNav({ epoch: live.epoch, index: next });
    // A change in running text has its reason row apart, at its sentence's end: it is current too.
    for (const marked of document.querySelectorAll(
      "[data-change-at][data-current], [data-reason-for][data-current]",
    )) {
      marked.removeAttribute("data-current");
    }
    document.querySelector(`[data-reason-for="${change.at}"]`)?.setAttribute("data-current", "");
    const target = document.querySelector<HTMLElement>(`[data-change-at="${change.at}"]`);
    if (target === null) return;
    target.setAttribute("data-current", "");
    target.scrollIntoView({ block: "center", behavior: scrollBehavior() });
    target.focus({ preventScroll: true });
  };
  const back = () => returnFocus.current?.focus();
  const compose = () => {
    reworkStore.getState().discard();
    onCompose();
  };

  const navigation = order.length > 0 && view.phase === "review" && (
    <div className="flex shrink-0 items-center">
      <Button
        size="icon"
        aria-label="Previous change"
        className={ICON_TARGET}
        disabled={index === 0}
        onClick={() => goTo(index === null ? order.length - 1 : index - 1)}
      >
        <PreviousIcon />
      </Button>
      <span aria-hidden="true" className="min-w-9 text-center text-meta text-reed tabular-nums">
        {index !== null && `${index + 1} / ${order.length}`}
      </span>
      <Button
        size="icon"
        aria-label="Next change"
        className={ICON_TARGET}
        disabled={index === order.length - 1}
        onClick={() => goTo(index === null ? 0 : index + 1)}
      >
        <NextIcon />
      </Button>
    </div>
  );

  let actions: ReactNode = null;
  let meta: ReactNode = null;
  let below: ReactNode = null;
  switch (view.phase) {
    case "working":
      meta = view.changes.length > 0 && `${changes(view.changes.length)} so far`;
      actions = (
        <Button variant="outline" className={TARGET} onClick={() => reworkStore.getState().stop()}>
          <StopIcon size={16} />
          Stop
        </Button>
      );
      break;
    case "waiting":
      actions = (
        <Button className={TARGET} onClick={() => reworkStore.getState().discard()}>
          Discard
        </Button>
      );
      break;
    case "applied":
      actions = (
        <>
          {view.applied?.undone === null && edited.length < writtenFields && (
            <Button
              ref={undo}
              variant="outline"
              className={TARGET}
              onClick={() => {
                onUndo();
                back();
              }}
            >
              <UndoIcon size={16} />
              {edited.length > 0 ? "Undo untouched fields" : "Undo"}
            </Button>
          )}
          <Button
            variant="outline"
            className={TARGET}
            onClick={() => {
              reworkStore.getState().finish();
              back();
            }}
          >
            Done
          </Button>
        </>
      );
      break;
    case "review": {
      const nothing = view.ended === "complete" && view.changes.length === 0;
      below = (
        <>
          {nothing && view.summary !== null && (
            <p className="text-pretty wrap-anywhere text-note text-reed">{view.summary}</p>
          )}
          <Unplaceable
            key={view.epoch}
            changes={view.changes}
            base={view.base}
            allUnplaced={order.length === 0}
          />
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            {nothing ? (
              <>
                <Button className={cn("-ml-3", TARGET)} onClick={compose}>
                  Edit request
                </Button>
                <Button
                  variant="outline"
                  className={TARGET}
                  onClick={() => {
                    reworkStore.getState().finish();
                    back();
                  }}
                >
                  Done
                </Button>
              </>
            ) : (
              <>
                <div className="-ml-3 flex items-center gap-1">
                  <Button className={TARGET} onClick={() => reworkStore.getState().discard()}>
                    Discard
                  </Button>
                  {view.ended !== "complete" && view.failure !== "invalid_request" && (
                    <Button className={TARGET} onClick={compose}>
                      Try again
                    </Button>
                  )}
                </div>
                {order.length > 0 && (
                  <Button
                    variant="primary"
                    className={TARGET}
                    disabled={accepted === 0}
                    onClick={() => {
                      applying.current = true;
                      onApply();
                    }}
                  >
                    {accepted === 0 ? "Apply" : `Apply ${changes(accepted)}`}
                  </Button>
                )}
              </>
            )}
          </div>
        </>
      );
      break;
    }
    default:
      break;
  }

  return (
    <DockFrame
      lineRef={status}
      lineId={lineId}
      failure={line.failure}
      working={view.phase === "working"}
      stacked={view.phase === "applied"}
      line={
        <>
          {view.phase === "review" &&
          view.ended === "complete" &&
          !line.failure &&
          view.changes.length > 0
            ? applyLine
            : line.text}
          {view.phase === "review" &&
            (view.ended !== "complete" || line.failure) &&
            view.changes.length > 0 && (
              <span className="mt-0.5 block font-normal text-meta text-reed">{applyLine}</span>
            )}
        </>
      }
      meta={meta}
      controls={
        <>
          {navigation}
          {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
        </>
      }
      below={below}
      announce={
        line.failure
          ? ""
          : view.phase === "review" && order.length > 0
            ? current === null
              ? applyLine
              : `${applyLine}. ${current}`
            : line.announce
      }
      alert={line.failure ? line.announce : ""}
    />
  );
}
