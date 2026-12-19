import { countOf } from "@/lib/text";
import { changes } from "../line.ts";
import {
  appliedTotals,
  type CardFailure,
  type CollectionCard,
  type CollectionState,
  canApply,
  cardFailure,
  cardState,
  emptyResult,
  finishedCount,
  heldCount,
  inFlight,
  remaining,
  totals,
} from "./store.ts";

/*
 * What the collection rework's rows, run summary and dock say, for each
 * state. Pure, so the words follow the store as it is at render.
 */

export const characters = (n: number) => countOf(n, "character");

/** Why a card was not reworked, in plain words. */
export const FAILURE: Record<CardFailure, string> = {
  too_large: "Too long for this model",
  context_window_unknown: "This model has no context window",
  payload_too_large: "Too large to send",
  not_found: "Deleted",
  upstream: "The model call failed",
  upstream_refused: "Provider declined the request",
  upstream_quota: "Provider out of quota",
  upstream_busy: "Provider busy",
  upstream_signed_out: "Provider signed out",
  timeout: "Timed out",
  stream: "Cut off",
  stopped: "Stopped",
  unplaced: "No change could be matched",
  invalid_card: "Can't be sent as it is",
  invalid_request: "Can't be sent as it is",
  unavailable: "Could not be read",
};

/** A row's status: its words, whether they report a failure, and whether the card is being read. */
export interface RowStatus {
  text: string;
  failure: boolean;
  reading: boolean;
}

const status = (text: string, failure = false, reading = false): RowStatus => ({
  text,
  failure,
  reading,
});

export function rowStatus(card: CollectionCard): RowStatus {
  const { save } = card;
  if (save !== null) {
    if (save.undo === "restored") return status("Restored");
    if (save.undo === "conflict") return status("Edited since, left as it is");
    if (save.undo !== null) return status("Not restored", true);
    if (save.outcome === "saved") return status("Saved");
    if (save.outcome === "conflict") return status("Edited since, skipped");
    if (save.outcome === "pending") return status(changes(save.count));
    return status("Not saved", true);
  }
  const run = card.run;
  switch (cardState(card)) {
    case "waiting":
      return status("Waiting");
    case "reading":
      if (card.step === "held") return status("Waiting for you to sign in");
      return status(
        run !== null && run.placed > 0 ? `Reading, ${changes(run.placed)}` : "Reading",
        false,
        true,
      );
    case "changed": {
      const placed = run?.placed ?? 0;
      const accepted = run?.accepted ?? 0;
      const count = accepted < placed ? `${accepted} of ${placed} accepted` : changes(placed);
      const failure = cardFailure(card);
      if (failure === null) return status(count);
      return status(`${failure === "stopped" ? "Stopped" : "Cut off"}, ${count}`);
    }
    case "unchanged":
      return status("No changes suggested");
    case "failed": {
      const failure = cardFailure(card) ?? "stream";
      return status(FAILURE[failure], failure !== "stopped");
    }
  }
}

/** The line above the filter once the run stopped or left cards unread; null otherwise. */
export function runSummary(
  state: Pick<CollectionState, "phase" | "cards" | "stopped"> &
    Partial<Pick<CollectionState, "pause">>,
): string | null {
  if (state.phase !== "review") return null;
  const left = remaining(state).length;
  if (state.pause) return `Paused. ${FAILURE[state.pause.reason]}. ${characters(left)} left.`;
  if (state.stopped) {
    const unread = state.cards.filter((card) => card.step === "waiting").length;
    return unread === 0
      ? "Stopped."
      : `Stopped. ${characters(unread)} ${unread === 1 ? "was" : "were"} not read.`;
  }
  return left === 0 ? null : `${characters(left)} did not finish.`;
}

/** What the dock says: its line, quiet counts beside it, what it announces, and whether it is a failure. */
export interface DockLine {
  line: string;
  meta: string | null;
  announce: string;
  failure: boolean;
}

const toApply = (state: Pick<CollectionState, "cards">): string => {
  const { changes: count, characters: cards, rejected } = totals(state);
  const base =
    count === 0 ? "Nothing to apply" : `${changes(count)} in ${characters(cards)} to apply`;
  return rejected > 0 ? `${base}, ${rejected} rejected` : base;
};

export function dockLine(
  state: Pick<CollectionState, "phase" | "cards" | "applyProblem" | "progress" | "lastPass"> &
    Partial<Pick<CollectionState, "pause">>,
): DockLine {
  switch (state.phase) {
    case "composing":
      return { line: "", meta: null, announce: "", failure: false };
    case "running": {
      const finished = `${finishedCount(state)} of ${state.cards.length} finished`;
      const { changes: count, characters: cards } = totals(state);
      const so = count === 0 ? null : `${changes(count)} in ${characters(cards)}`;
      if (state.pause) {
        const line = `Queue paused. ${FAILURE[state.pause.reason]}.`;
        return { line, meta: finished, announce: line, failure: true };
      }
      if (heldCount(state) > 0 && inFlight(state) === 0) {
        const line = "Paused: waiting for you to sign in";
        return { line, meta: finished, announce: `${line}.`, failure: false };
      }
      return { line: finished, meta: so, announce: "", failure: false };
    }
    case "review": {
      const empty = emptyResult(state);
      if (empty !== null) {
        const line =
          empty === "unchanged"
            ? "No character needed a change."
            : "No character could be reworked.";
        return { line, meta: null, announce: line, failure: false };
      }
      const line = toApply(state);
      if (state.applyProblem !== null) {
        const count = state.applyProblem.ids.length;
        const problem = `${characters(count)} can't be applied as selected.`;
        return { line: problem, meta: line, announce: problem, failure: true };
      }
      return { line, meta: null, announce: `${line}.`, failure: false };
    }
    case "saving": {
      const progress = state.progress;
      if (progress === null) return { line: "", meta: null, announce: "", failure: false };
      const at = Math.min(progress.done + 1, progress.total);
      const line = `${progress.pass === "apply" ? "Saving" : "Restoring"} ${at} of ${progress.total}`;
      return { line, meta: null, announce: "", failure: false };
    }
    case "applied": {
      const result = appliedTotals(state);
      const parts: string[] = [];
      let line: string;
      if (state.lastPass === "undo") {
        line = `Undo restored ${changes(result.restoredChanges)} in ${characters(result.restored)}.`;
        if (result.left > 0) {
          parts.push(
            `${result.left} edited since, left as ${result.left === 1 ? "it is" : "they are"}.`,
          );
        }
        const notRestored = state.cards.filter(
          (card) =>
            card.save?.undo != null &&
            card.save.undo !== "restored" &&
            card.save.undo !== "conflict",
        ).length;
        if (notRestored > 0) parts.push(`${notRestored} not restored.`);
      } else {
        // What stands saved: an earlier Undo took its cards back.
        const saved = result.characters - result.restored;
        line =
          saved === 0
            ? "Nothing was saved."
            : `Saved ${changes(result.changes - result.restoredChanges)} in ${characters(saved)}.`;
        if (result.skipped > 0) parts.push(`${result.skipped} edited since, skipped.`);
        if (result.notSaved > 0) parts.push(`${result.notSaved} not saved.`);
      }
      const meta = parts.length === 0 ? null : parts.join(" ");
      return {
        line,
        meta,
        announce: meta === null ? line : `${line} ${meta}`,
        failure: false,
      };
    }
  }
}

/**
 * Everything the dock shows, content-free: its words, counts and which
 * actions it offers, never the request, a card's text or an Undo snapshot,
 * so what it keeps for its exit holds no draft.
 */
export function dockView(state: CollectionState) {
  const words = dockLine(state);
  // Only the applied bar offers Try again and Undo: no other phase scans the saves.
  const result = state.phase === "applied" ? appliedTotals(state) : null;
  return {
    epoch: state.epoch,
    phase: state.phase,
    line: words.line,
    meta: words.meta,
    announce: words.announce,
    failure: words.failure,
    working: state.phase === "running" && inFlight(state) > 0,
    /** Running with every slot held for the sign-in: Discard instead of Stop. */
    held: inFlight(state) === 0 && heldCount(state) > 0,
    empty: emptyResult(state) !== null,
    canApply: canApply(state),
    retryable: result !== null && result.retryable > 0,
    undoable: result !== null && result.undoable > 0,
  };
}

export type DockView = ReturnType<typeof dockView>;
