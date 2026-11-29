import { AnimatePresence, useIsPresent } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { MotionScope } from "@/app/motion.tsx";
import { StopIcon, UndoIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DockFrame, TARGET } from "../DockFrame.tsx";
import { dockLine } from "./copy.ts";
import { collectionStore, useCollection } from "./session.ts";
import {
  appliedTotals,
  type CollectionState,
  canApply,
  emptyResult,
  heldCount,
  inFlight,
} from "./store.ts";

/*
 * The collection rework's dock, under the screen's scroller: one phase at a
 * time. The run (progress, Stop), the review (totals, Discard, Apply), a
 * write pass (progress), its result (totals, Try again, Undo, Done), and the
 * empty result (Edit request, Done). It rises once when a run starts and
 * leaves when the run is dropped.
 */

/** The screen's column (`COLUMN`), so the bar's line starts where the list does. */
const COLUMN_WIDTH =
  "max-w-column tablet:pr-[max(1.5rem,env(safe-area-inset-right))] tablet:pl-[max(1.5rem,env(safe-area-inset-left))]";

export function CollectionDock({ onDone }: { onDone: () => void }) {
  const shown = useCollection((state) => state.phase !== "composing");
  return (
    <MotionScope>
      <AnimatePresence>{shown && <Bar key="dock" onDone={onDone} />}</AnimatePresence>
    </MotionScope>
  );
}

function Bar({ onDone }: { onDone: () => void }) {
  const present = useIsPresent();
  const live = useCollection((state) => state);
  // Leaving, the bar keeps its last words while it fades.
  const [kept, setKept] = useState(live);
  if (live.phase !== "composing" && live !== kept) setKept(live);
  const state: CollectionState = live.phase === "composing" ? kept : live;

  const line = useRef<HTMLParagraphElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const focused = useRef(-1);
  const after = useRef<"apply" | "undo" | null>(null);

  // A run starting (submit, Rework remaining) puts focus on the line once; results never move it.
  useEffect(() => {
    if (!present || state.phase !== "running" || focused.current === state.epoch) return;
    focused.current = state.epoch;
    line.current?.focus({ preventScroll: true });
  }, [state.phase, state.epoch, present]);

  // Apply leaves focus on Undo when it is offered; Undo leaves it on Done.
  useEffect(() => {
    if (!present || state.phase !== "applied" || after.current === null) return;
    const target =
      after.current === "apply" && undoButton.current !== null
        ? undoButton.current
        : doneButton.current;
    after.current = null;
    target?.focus();
  }, [state.phase, present]);

  const words = dockLine(state);
  const store = collectionStore.getState;

  let actions: ReactNode = null;
  switch (state.phase) {
    case "running":
      actions =
        inFlight(state) === 0 && heldCount(state) > 0 ? (
          <Button className={TARGET} onClick={() => store().discard()}>
            Discard
          </Button>
        ) : (
          <Button variant="outline" className={TARGET} onClick={() => store().stop()}>
            <StopIcon size={16} />
            Stop
          </Button>
        );
      break;
    case "review":
      actions =
        emptyResult(state) !== null ? (
          <>
            <Button className={TARGET} onClick={() => store().discard()}>
              Edit request
            </Button>
            <Button ref={doneButton} variant="outline" className={TARGET} onClick={onDone}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button className={TARGET} onClick={() => store().discard()}>
              Discard
            </Button>
            <Button
              variant="primary"
              className={TARGET}
              disabled={!canApply(state)}
              onClick={() => {
                after.current = "apply";
                store().apply();
              }}
            >
              Apply
            </Button>
          </>
        );
      break;
    case "applied": {
      const result = appliedTotals(state);
      actions = (
        <>
          {result.retryable > 0 && (
            <Button
              className={TARGET}
              onClick={() => {
                after.current = "apply";
                store().retry();
              }}
            >
              Try again
            </Button>
          )}
          {result.undoable > 0 && (
            <Button
              ref={undoButton}
              variant="outline"
              className={TARGET}
              onClick={() => {
                after.current = "undo";
                store().undo();
              }}
            >
              <UndoIcon size={16} />
              Undo
            </Button>
          )}
          <Button ref={doneButton} variant="outline" className={TARGET} onClick={onDone}>
            Done
          </Button>
        </>
      );
      break;
    }
    default:
      break;
  }

  return (
    <DockFrame
      stacked
      column={COLUMN_WIDTH}
      lineRef={line}
      failure={words.failure}
      working={state.phase === "running" && inFlight(state) > 0}
      line={words.line}
      meta={words.meta}
      controls={
        actions && (
          <div className="flex shrink-0 items-center gap-1 max-tablet:ml-auto">{actions}</div>
        )
      }
      announce={words.failure ? "" : words.announce}
      alert={words.failure ? words.announce : ""}
    />
  );
}
