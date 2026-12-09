import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { setInFlight } from "@/app/in-flight.ts";
import { SCROLL_GUTTERS, ScreenHeader } from "@/app/Screen.tsx";
import { DraftLeaveGuard } from "@/components/draft-leave-guard.tsx";
import { cn } from "@/lib/cn";
import { Brainstorm } from "./Brainstorm.tsx";
import { BrainstormBar } from "./BrainstormBar.tsx";
import { CREATOR_FRAME } from "./CardLayout.tsx";
import { Choose, COLUMN } from "./Choose.tsx";
import { Describe } from "./Describe.tsx";
import { KeepBar } from "./KeepBar.tsx";
import { keptStore } from "./kept.ts";
import { Showcase } from "./Showcase.tsx";
import { creatorStore, hasUnsavedCard, keeping, useCreator } from "./session.ts";
import { inTransition } from "./transition.ts";
import { Writing } from "./Writing.tsx";

/**
 * Create with AI: one screen that changes state (choose, brainstorm,
 * describe, the card being written, the showcase), joined by view
 * transitions. Leaving it drops the brainstorm, the card and its portraits
 * and keeps the description for a visit to Settings; an unkept card asks
 * first, and a card being kept holds the way out until its Keep settles.
 */
export function CreateScreen() {
  const stage = useCreator((state) => state.stage);
  const kind = useCreator((state) => state.kind);
  useLayoutEffect(() => {
    if (creatorStore.getState().kind === null && creatorStore.getState().stage === "choose") {
      creatorStore.getState().choose("subject");
    }
  }, []);
  const status = useCreator((state) => state.card?.status ?? null);
  // Only a finished card, which no longer changes as text streams in.
  const complete = useCreator((state) => (state.card?.status === "complete" ? state.card : null));
  const developing = useCreator((state) => state.art?.status === "running");
  const ideas = useCreator(
    (state) =>
      state.stage === "brainstorm" &&
      (state.brainstorm.status === "classifying" || state.brainstorm.status === "writing"),
  );
  const scroller = useRef<HTMLDivElement>(null);
  // A card that just finished writing stays in its frame while the frame's light closes on it.
  const [seen, setSeen] = useState(status);
  const [closing, setClosing] = useState(false);
  if (status !== seen) {
    setSeen(status);
    setClosing(seen === "writing" && status === "complete");
  }
  const shown = closing ? null : complete;
  const epoch = useCreator((state) => state.epoch);
  const finish = () => {
    if (!closing) return;
    inTransition(() => {
      const current = creatorStore.getState();
      if (current.epoch !== epoch || current.stage !== "card" || current.card !== complete) return;
      // The finished card has a different reading order and a Keep bar: reveal
      // its beginning in the same snapshot that replaces the writing frame.
      setClosing(false);
      scroller.current?.scrollTo({ top: 0, behavior: "instant" });
    }, "creator-complete");
  };
  // The navigation mark's drip quickens while ideas, the card or its art are in progress.
  const busy = status === "writing" || developing || ideas;

  useEffect(() => {
    setInFlight("creator", busy);
  }, [busy]);
  useEffect(() => {
    // A new visit starts fresh: the last Keep's gallery note has had its moment.
    keptStore.setState({ kept: null });
    return () => {
      setInFlight("creator", false);
      creatorStore.getState().leave();
    };
  }, []);

  return (
    <main
      data-creator=""
      data-writing={busy ? "" : undefined}
      className="relative flex min-w-0 flex-1 flex-col [timeline-scope:--thread]"
    >
      <ScreenHeader
        back={{ to: "/characters", label: "Characters" }}
        storyTitle={false}
        title="Create with AI"
        gutters={SCROLL_GUTTERS}
        frame={
          stage === "choose" || stage === "brainstorm" || stage === "describe" || status === null
            ? COLUMN
            : CREATOR_FRAME
        }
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
        {stage === "choose" && kind !== null ? (
          <Choose />
        ) : stage === "brainstorm" ? (
          <Brainstorm scroller={scroller} />
        ) : stage === "describe" || status === null ? (
          <Describe scroller={scroller} />
        ) : shown !== null ? (
          <Showcase card={shown} />
        ) : (
          <Writing scroller={scroller} onClosed={finish} />
        )}
      </div>
      {ideas && <BrainstormBar />}
      {shown !== null && <KeepBar kind={shown.kind} />}
      <LeaveGuard />
    </main>
  );
}

/** Whether leaving now would lose a card, or cut short its Keep. */
const guarded = () => {
  const state = creatorStore.getState();
  return keeping(state) || hasUnsavedCard(state);
};

/**
 * Leaving with a card that has not been kept asks first, as leaving a chat
 * does; a reload too. While Keep saves, leaving waits: the dialog says the
 * card is being kept, and once it is the owner goes on. A Keep that fails
 * to save the card turns the dialog into the usual question.
 */
function LeaveGuard() {
  const saving = useCreator(keeping);
  const unsaved = useCreator(hasUnsavedCard);
  return (
    <DraftLeaveGuard
      saving={saving}
      unsettled={unsaved}
      guarded={guarded}
      shouldBlock={guarded}
      savingTitle="Keeping this character…"
      savingDescription="It is being saved. You leave as soon as it is kept."
      leaveTitle="Leave and lose it?"
      leaveDescription="This character has not been kept. Nothing of it is saved anywhere, so it cannot be restored."
    />
  );
}
