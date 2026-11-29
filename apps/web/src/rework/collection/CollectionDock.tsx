import { AnimatePresence, useIsPresent } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { MotionScope } from "@/app/motion.tsx";
import { StopIcon, UndoIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DockFrame, TARGET } from "../DockFrame.tsx";
import { type DockView, dockView } from "./copy.ts";
import { collectionStore, useCollection } from "./session.ts";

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
  const clears = useCollection((state) => state.clears);
  return (
    // A clear replaces the whole boundary, immediately dropping what the exiting bar kept.
    <MotionScope key={clears}>
      <AnimatePresence>{shown && <Bar key="dock" onDone={onDone} />}</AnimatePresence>
    </MotionScope>
  );
}

function Bar({ onDone }: { onDone: () => void }) {
  const present = useIsPresent();
  // Content-free: the bar never holds the request, a card's text or an Undo snapshot.
  const live = useCollection(useShallow(dockView));
  // Leaving, the bar keeps its last words while it fades.
  const [kept, setKept] = useState(live);
  if (live.phase !== "composing" && live !== kept) setKept(live);
  const state: DockView = live.phase === "composing" ? kept : live;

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

  const store = collectionStore.getState;

  let actions: ReactNode = null;
  switch (state.phase) {
    case "running":
      actions = state.held ? (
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
      actions = state.empty ? (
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
            disabled={!state.canApply}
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
      actions = (
        <>
          {state.retryable && (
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
          {state.undoable && (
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
      failure={state.failure}
      working={state.working}
      line={state.line}
      meta={state.meta}
      controls={
        actions && (
          <div className="flex shrink-0 items-center gap-1 max-tablet:ml-auto">{actions}</div>
        )
      }
      announce={state.failure ? "" : state.announce}
      alert={state.failure ? state.announce : ""}
    />
  );
}
