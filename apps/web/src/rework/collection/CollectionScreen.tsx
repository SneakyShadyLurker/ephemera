import { useQuery } from "@tanstack/react-query";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef } from "react";
import { ListLoadFailed } from "@/app/Browse.tsx";
import { EmptyState } from "@/app/EmptyState.tsx";
import { SCROLL_GUTTERS, ScreenHeader } from "@/app/Screen.tsx";
import { AlertDialog, AlertDialogClose, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { charactersQuery } from "../../characters/queries.ts";
import { COLUMN } from "../../creator/Choose.tsx";
import { identity } from "../../signin/identity.ts";
import { CollectionComposer } from "./CollectionComposer.tsx";
import { CollectionDock } from "./CollectionDock.tsx";
import { type LeaveBlock, leavesOnItsOwn } from "./leave.ts";
import { RunView } from "./RunView.tsx";
import { collectionStore, useCollection } from "./session.ts";
import { type CollectionState, emptyResult } from "./store.ts";

// Before the screen's navigation: the persistence audit reads a typed state parameter after it as router state.
const writing = (state: CollectionState) => state.phase === "saving";
/** A run that works, waits for sign-in or holds changes under review: leaving drops it. */
const unsettled = (state: CollectionState) =>
  state.phase === "running" || (state.phase === "review" && emptyResult(state) === null);

const guarded = () => {
  const state = collectionStore.getState();
  return writing(state) || unsettled(state);
};

/**
 * AI Rework for the whole collection: the composer, then the run's list
 * under its dock. Leaving the screen drops the run (D6): a run that works,
 * waits for sign-in or is under review asks first, and a write pass holds
 * the way out until it ends. Unmounting clears the store, as the sheet
 * clears its rework.
 */
export function CollectionScreen() {
  const characters = useQuery(charactersQuery);
  const phase = useCollection((state) => state.phase);
  const navigate = useNavigate();
  const scroller = useRef<HTMLDivElement>(null);
  // Done leaves without asking: nothing is left to lose once the owner chose it.
  const finishing = useRef(false);

  useEffect(() => () => collectionStore.getState().clear(), []);

  const done = () => {
    finishing.current = true;
    void navigate({ to: "/characters" }).then(() =>
      // The gallery's AI Rework action, where this screen began.
      document.querySelector<HTMLElement>("[data-rework-entry]")?.focus(),
    );
  };

  const list = characters.data;
  return (
    <main className="relative flex min-w-0 flex-1 flex-col [timeline-scope:--thread]">
      <ScreenHeader
        back={{ to: "/characters", label: "Characters" }}
        storyTitle={false}
        title="AI Rework"
        gutters={SCROLL_GUTTERS}
        frame={COLUMN}
      />
      <div
        ref={scroller}
        data-skip-target=""
        tabIndex={-1}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto outline-none [scroll-timeline:--thread]",
          SCROLL_GUTTERS,
        )}
      >
        {phase !== "composing" ? (
          <RunView />
        ) : characters.isError ? (
          <ListLoadFailed what="Characters" onRetry={() => void characters.refetch()} />
        ) : list === undefined ? null : list.length === 0 ? (
          <div className={COLUMN}>
            <EmptyState
              title="Nothing to rework yet"
              skipTarget
              actions={
                <Link to="/characters" className={buttonVariants({ variant: "outline" })}>
                  Back to Characters
                </Link>
              }
            >
              AI Rework changes the characters in your collection. Create or import one first.
            </EmptyState>
          </div>
        ) : (
          <CollectionComposer list={list} scroller={scroller} />
        )}
      </div>
      <CollectionDock onDone={done} />
      <LeaveGuard finishing={finishing} />
    </main>
  );
}

/**
 * Leaving with a run or a review asks first, a reload too. While Apply or
 * Undo writes, leaving waits: the dialog says so, and once the pass ends the
 * owner goes on.
 */
function LeaveGuard({ finishing }: { finishing: RefObject<boolean> }) {
  const saving = useCollection(writing);
  const open = useCollection(unsettled);
  // What held the navigation, decided where it is held: a pass may end before the blocked render.
  const by = useRef<LeaveBlock | null>(null);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      if (current.pathname === next.pathname || finishing.current || !guarded()) return false;
      by.current = writing(collectionStore.getState()) ? "write" : "run";
      return true;
    },
    enableBeforeUnload: identity.guard(guarded),
    withResolver: true,
  });
  const blocked = blocker.status === "blocked";
  const proceed = blocker.proceed;
  // Only a navigation a write pass held goes on by itself.
  useEffect(() => {
    if (leavesOnItsOwn({ blocked, by: by.current, saving, open })) proceed?.();
  }, [blocked, saving, open, proceed]);
  return (
    <AlertDialog open={blocked} onOpenChange={(next) => !next && blocker.reset?.()}>
      <AlertDialogContent
        title={saving ? "Saving the changes…" : "Leave and drop this rework?"}
        description={
          saving
            ? "Your characters are being saved. You leave as soon as they are."
            : "The proposed changes are not saved anywhere, so they cannot be restored."
        }
      >
        <AlertDialogClose render={<Button variant="quiet" />} onClick={() => blocker.reset?.()}>
          Stay
        </AlertDialogClose>
        {!saving && (
          <AlertDialogClose
            render={<Button variant="dangerSolid" />}
            onClick={() => blocker.proceed?.()}
          >
            Leave
          </AlertDialogClose>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
