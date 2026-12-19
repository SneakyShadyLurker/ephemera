import {
  applyChanges,
  type CharacterPatch,
  type CharacterSummary,
  type ReasoningEffort,
  type ReworkCard,
  type ReworkErrorCode,
  type StoredCharacter,
} from "@ephemera/core";
import { createStore } from "zustand/vanilla";
import { byName, fold } from "@/lib/find";
import { filterCharacters, isFiltering, repeatedNames } from "../../characters/filter.ts";
import type { SaveFailure, SaveResult } from "../../sheet/saving.ts";
import { type createSignIn, isSignedInPhase, SignedOut } from "../../signin/signin.ts";
import { storedReworkCard } from "../card.ts";
import {
  type ApplyProblem,
  acceptedChanges,
  createReworkStore,
  invalidField,
  type Refused,
  type ReworkState,
  type ReworkStore,
  type StreamRework,
} from "../store.ts";
import { clearWordDiffs } from "../tracked.ts";

/*
 * AI Rework for the whole collection (the collection rework): one request,
 * one model call per character card, at most `COLLECTION_PARALLEL` cards in
 * flight. Each card's answer is read, placed and decided in a store of its
 * own (`createReworkStore`); this store schedules them, derives each row's
 * state, and writes the accepted changes card by card, with Undo. The request,
 * the answers, the decisions, the frozen patches and the Undo snapshots are
 * creation drafts (PRINCIPLES.md 1): tab memory only. An epoch, as in the
 * single-card store: every operation that drops a run advances it, and a late
 * fetch, stream event or save of an older run lands nowhere.
 */

/** At most this many cards are read at once, the fetch and the stream together. */
export const COLLECTION_PARALLEL = 3;

/** One dock phase at a time: the composer, the run, the review, a write pass, its result. */
export type CollectionPhase = "composing" | "running" | "review" | "saving" | "applied";

/** With a gallery filter active: every character, or the ones the gallery shows. */
export type CollectionScope = "all" | "shown";

/** The review's list filter. */
export type ReviewFilter = "all" | "changed" | "unchanged" | "failed";

/** A row's state, as the spec's Terms define them, in their precedence. */
export type CardState = "waiting" | "reading" | "changed" | "unchanged" | "failed";

/**
 * Where a card's current attempt stands. `held`: refused by the sign-in
 * redirect before any answer, waiting for the renewal; it keeps its slot but
 * is not in flight.
 */
export type CardStep = "waiting" | "fetching" | "streaming" | "held" | "ended";

/**
 * Why a card's answer is incomplete or failed: the stream's codes
 * (`ReworkErrorCode`, a refusal, `stream` for cut off), `stopped`,
 * `unplaced` (complete with only changes that could not be placed),
 * `invalid_card` (the stored card is outside the rework schema) and
 * `unavailable` (its GET failed). Content-free.
 */
export type CardFailure =
  | ReworkErrorCode
  | Refused
  | "stream"
  | "stopped"
  | "unplaced"
  | "invalid_card"
  | "unavailable";

const TERMINAL: ReadonlySet<CardFailure> = new Set<CardFailure>([
  "not_found",
  "upstream_refused",
  "too_large",
  "context_window_unknown",
  "payload_too_large",
  "invalid_card",
  "invalid_request",
]);

/** A failure a rerun cannot change: the card is never sent again. */
export const isTerminal = (failure: CardFailure | null): boolean =>
  failure !== null && TERMINAL.has(failure);

/** What the collection reads of a card's store: counts and how it ended, never its text. */
export interface CardRun {
  /** Changes placed, accepted or not. */
  placed: number;
  /** Placed changes the owner accepted: what Apply writes. */
  accepted: number;
  /** Changes that could not be placed ("won't apply"). */
  unplaced: number;
  /** Whether the answer carried a summary. */
  summary: boolean;
  ended: ReworkState["ended"];
  failure: ReworkState["failure"];
}

/** A write pass's outcome for one card: pending, saved, or why not (`SaveFailure`). */
export type SaveOutcome = "pending" | "saved" | SaveFailure;

/** Undo's outcome for one card: restored, or why not (`SaveFailure`). */
export type UndoOutcome = "restored" | SaveFailure;

/** Not reached or signed out: worth sending again. */
export const isRetryable = (outcome: SaveOutcome | UndoOutcome | null): boolean =>
  outcome === "unreachable" || outcome === "signed_out";

/** What Apply froze for one card, then what its saves left. */
export interface CardSave {
  /** The accepted result to write; null once saved or final. */
  patch: Partial<ReworkCard> | null;
  /** The written fields as read, which Undo writes back; null once restored or never needed. */
  previous: Partial<ReworkCard> | null;
  /** The revision the next write goes against: the one read, then the one each save returned. */
  revision: number;
  /** The changes the patch carries. */
  count: number;
  outcome: SaveOutcome;
  /** Null until Undo runs for this card. */
  undo: UndoOutcome | null;
}

/** One target of the run: the snapshot taken at submit, then its attempt and its save. */
export interface CollectionCard {
  id: string;
  /** The name as listed at submit; the row shows it for the whole run. */
  name: string;
  /** Portrait version at submit; null without a portrait. */
  portrait: number | null;
  /** The creator where the name repeats in the collection, else empty. */
  caption: string;
  step: CardStep;
  /** Why the card ended before generation; null otherwise. */
  refused: CardFailure | null;
  /** The card's answer as counted; null until it is sent. */
  run: CardRun | null;
  /**
   * The card's own rework store while its proposals are under review: the
   * value of `ReworkStoreContext` for its review (decisions go through it).
   */
  store: ReworkStore | null;
  /** The revision the card was read at. */
  revision: number | null;
  /** From Apply on, for a card with accepted changes. */
  save: CardSave | null;
}

/** Why Apply sent nothing: every card whose accepted changes break the schema, and the first one's field. */
export interface ApplyRefusal extends ApplyProblem {
  /** The failing cards, in row order; the first is opened. */
  ids: string[];
}

/** Apply's writes (Try again included) or Undo's. */
export type WritePass = "apply" | "undo";

/** The request, model and reasoning as sent; a rerun sends them again. */
interface Sent {
  cacheKey: string;
  request: string;
  model: string;
  reasoning: ReasoningEffort;
}

/** The gallery's filter, as `filterCharacters` takes it. */
export type GalleryFilter = Parameters<typeof filterCharacters>[1];

interface StartOptions {
  /** The whole character list. */
  characters: CharacterSummary[];
  /** The gallery's filter, which `scope: "shown"` follows. */
  filter: GalleryFilter;
  /** The resolved model and effort at submission. */
  model: string;
  reasoning: ReasoningEffort;
}

export interface CollectionState {
  /** Advances whenever a run, a pass or the whole collection is dropped. */
  epoch: number;
  phase: CollectionPhase;
  /** The composer's request: kept by Discard and Edit request, cleared by Apply, Done and `pagehide`. */
  request: string;
  /** The composer's model; null follows the saved model. */
  model: string | null;
  reasoning: ReasoningEffort;
  scope: CollectionScope;
  /** The rows, in name order, from submit until Discard, Done or clear. */
  cards: CollectionCard[];
  /** Whether the owner stopped the run (the summary line says so). */
  stopped: boolean;
  /** Stop dispatching on a provider-wide error. Already sent cards can still finish. */
  pause: {
    reason: "upstream_signed_out" | "upstream_quota" | "upstream_busy";
    retryAt: number;
  } | null;
  filter: ReviewFilter;
  /** Whether the owner chose a filter or opened a row: the run then leaves the filter. */
  touched: boolean;
  /** The ids of the open rows. */
  open: string[];
  /** Set when Apply refused; cleared by the next decision, Apply or Discard. */
  applyProblem: ApplyRefusal | null;
  /** The write pass under way: cards done of the cards it writes. */
  progress: { pass: WritePass; done: number; total: number } | null;
  /** The write pass that ran last: the applied bar describes it. */
  lastPass: WritePass | null;
  /** The model the run was sent with, from submit until the run is dropped; a setting, not a draft. */
  sentModel: string | null;
  /** Advances with every clear, so the dock drops what it kept for its exit. */
  clears: number;

  setRequest: (request: string) => void;
  setModel: (model: string) => void;
  setReasoning: (reasoning: ReasoningEffort) => void;
  setScope: (scope: CollectionScope) => void;
  /** Snapshots the targets and starts the run; false without a request or a target. */
  start: (options: StartOptions) => boolean;
  /** Aborts the cards in flight, keeping their placed changes; waiting cards stay unread. */
  stop: () => void;
  /** Reruns the remaining cards with the request as sent, each read fresh. */
  reworkRemaining: () => void;
  /** Drops the run and its proposals; the composer's values stay (Discard, Edit request). */
  discard: () => void;
  setFilter: (filter: ReviewFilter) => void;
  /** Opens or closes a row. */
  setOpen: (id: string, open: boolean) => void;
  /** Validates every card, then writes the accepted changes card by card; the refusal, or null. */
  apply: () => ApplyRefusal | null;
  /** Writes the cards not reached or signed out once more. */
  retry: () => void;
  /** Writes each saved card's previous values back. */
  undo: () => void;
  /** Sends the cards a sign-in held once more, then fills the free slots. */
  resume: () => void;
  /** Done, leaving, `pagehide`: empties everything, the composer's values included. */
  clear: () => void;
}

export interface CollectionDeps {
  /** The stored card, fetched fresh; null when it is gone (404). Throws `SignedOut` or any outage. */
  fetchCard: (id: string, signal: AbortSignal) => Promise<StoredCharacter | null>;
  streamRework: StreamRework;
  saveCharacter: (
    id: string,
    patch: CharacterPatch,
    revision: number,
  ) => Promise<SaveResult<{ revision: number }>>;
  /** After a card is saved or restored: the list, its sheet and its cast sheet reload. */
  refresh: (id: string) => void;
  /** Whether a request may go out now (`maySend`): false while the app's sign-in is gone or its renewal still saves. */
  signedIn: () => boolean;
  /** Told whether any card is in flight, for the navigation lamp. */
  writing: (writing: boolean) => void;
}

/** The characters a run would read under `scope`, as the gallery lists them. */
export function targetsOf(
  characters: CharacterSummary[],
  filter: GalleryFilter,
  scope: CollectionScope,
): CharacterSummary[] {
  return isFiltering(filter) && scope === "shown"
    ? filterCharacters(characters, filter)
    : characters;
}

/** A card holding one of the slots for real: its GET or its stream is under way. */
const inFlightStep = (step: CardStep): boolean => step === "fetching" || step === "streaming";

/** Cards whose GET or stream is under way: the scheduler's, the lamp's and the dock's count. */
export const inFlight = (state: Pick<CollectionState, "cards">): number =>
  state.cards.filter((card) => inFlightStep(card.step)).length;

/** Cards held for the app's sign-in. */
export const heldCount = (state: Pick<CollectionState, "cards">): number =>
  state.cards.filter((card) => card.step === "held").length;

/**
 * Why a card's answer is incomplete or failed, or null for a complete one
 * (changed or unchanged) and one not yet ended.
 */
export function cardFailure(card: CollectionCard): CardFailure | null {
  if (card.step !== "ended") return null;
  if (card.refused !== null) return card.refused;
  const run = card.run;
  if (run === null) return null;
  if (run.ended === "stopped") return "stopped";
  if (run.ended === "failed") return run.failure ?? "stream";
  if (run.placed === 0 && run.unplaced > 0) return "unplaced";
  return null;
}

/** A row's state, as the spec's Terms define them. */
export function cardState(card: CollectionCard): CardState {
  if (card.step === "waiting") return "waiting";
  if (card.step !== "ended") return "reading";
  if ((card.run?.placed ?? 0) > 0) return "changed";
  return cardFailure(card) === null ? "unchanged" : "failed";
}

/** Whether a rerun reads the card: unread, or ended incomplete without a terminal failure. */
const isRemaining = (card: CollectionCard): boolean => {
  if (card.step === "waiting") return true;
  if (card.step !== "ended") return false;
  const failure = cardFailure(card);
  return failure !== null && failure !== "unplaced" && !isTerminal(failure);
};

/** The cards "Rework remaining" reads again. */
export const remaining = (state: Pick<CollectionState, "cards">): CollectionCard[] =>
  state.cards.filter(isRemaining);

/** Cards whose attempt has ended. */
export const finishedCount = (state: Pick<CollectionState, "cards">): number =>
  state.cards.filter((card) => card.step === "ended").length;

/** The filter's live counts; waiting and reading rows count under All only. */
export function filterCounts(state: Pick<CollectionState, "cards">): Record<ReviewFilter, number> {
  const counts = { all: state.cards.length, changed: 0, unchanged: 0, failed: 0 };
  for (const card of state.cards) {
    const shown = cardState(card);
    if (shown === "changed" || shown === "unchanged" || shown === "failed") counts[shown] += 1;
  }
  return counts;
}

/** The rows the filter shows, in row order. */
export const shownCards = (state: Pick<CollectionState, "cards" | "filter">): CollectionCard[] =>
  state.filter === "all"
    ? state.cards
    : state.cards.filter((card) => cardState(card) === state.filter);

/** The bar's totals: the changes Apply writes, the cards it writes, and the changes rejected. */
export function totals(state: Pick<CollectionState, "cards">): {
  changes: number;
  characters: number;
  rejected: number;
} {
  let changes = 0;
  let characters = 0;
  let rejected = 0;
  for (const { run } of state.cards) {
    if (run === null) continue;
    changes += run.accepted;
    if (run.accepted > 0) characters += 1;
    rejected += run.placed - run.accepted;
  }
  return { changes, characters, rejected };
}

/** Whether Apply is offered: under review with at least one accepted change. */
export const canApply = (state: Pick<CollectionState, "phase" | "cards">): boolean =>
  state.phase === "review" && totals(state).changes > 0;

/**
 * A run that ended with no changed card and none remaining: `unchanged`
 * when at least one card needed no change ("No character needed a change."),
 * `none` when no card could be reworked. Null otherwise.
 */
export function emptyResult(
  state: Pick<CollectionState, "phase" | "cards">,
): "unchanged" | "none" | null {
  if (state.phase !== "review") return null;
  if (state.cards.some((card) => cardState(card) === "changed" || isRemaining(card))) return null;
  return state.cards.some((card) => cardState(card) === "unchanged") ? "unchanged" : "none";
}

/** What the write passes left, as the applied bar counts them. */
export function appliedTotals(state: Pick<CollectionState, "cards">) {
  const result = {
    /** Changes saved, and the cards they went into. */
    changes: 0,
    characters: 0,
    /** Cards edited since (409), left as they are. */
    skipped: 0,
    /** Cards not saved for any other reason, final or retryable. */
    notSaved: 0,
    /** Cards Try again writes. */
    retryable: 0,
    /** Cards Undo writes. */
    undoable: 0,
    /** Cards Undo restored, and the changes it took back. */
    restored: 0,
    restoredChanges: 0,
    /** Cards Undo left: edited since. */
    left: 0,
  };
  for (const { save } of state.cards) {
    if (save === null) continue;
    if (save.outcome === "saved") {
      result.changes += save.count;
      result.characters += 1;
      if (save.previous !== null) result.undoable += 1;
      if (save.undo === "restored") {
        result.restored += 1;
        result.restoredChanges += save.count;
      }
      if (save.undo === "conflict") result.left += 1;
    } else if (save.outcome === "conflict") {
      result.skipped += 1;
    } else if (save.outcome !== "pending") {
      result.notSaved += 1;
      if (isRetryable(save.outcome)) result.retryable += 1;
    }
  }
  return result;
}

const runOf = (state: ReworkState): CardRun => {
  let placed = 0;
  let unplaced = 0;
  for (const change of state.changes) {
    if (change.ok) placed += 1;
    else unplaced += 1;
  }
  return {
    placed,
    accepted: acceptedChanges(state).length,
    unplaced,
    summary: state.summary !== null,
    ended: state.ended,
    failure: state.failure,
  };
};

/** A card's step as its store's phase says. */
const stepOf = (phase: ReworkState["phase"]): CardStep | null =>
  phase === "working"
    ? "streaming"
    : phase === "waiting"
      ? "held"
      : phase === "review"
        ? "ended"
        : null;

/** A row's attempt state before it is read. */
const UNREAD = {
  step: "waiting",
  refused: null,
  run: null,
  store: null,
  revision: null,
} as const satisfies Partial<CollectionCard>;

/** No run: the composer, with its values. */
const NO_RUN = {
  phase: "composing",
  cards: [],
  stopped: false,
  pause: null,
  filter: "all",
  touched: false,
  open: [],
  applyProblem: null,
  progress: null,
  lastPass: null,
  sentModel: null,
} as const satisfies Partial<CollectionState>;

const COMPOSER = {
  request: "",
  model: null,
  reasoning: "provider-default",
  scope: "shown",
} as const satisfies Partial<CollectionState>;

export function createCollectionStore(deps: CollectionDeps) {
  const store = createStore<CollectionState>()((set, get) => {
    /** The GET of each card under way, by id. */
    const fetches = new Map<string, AbortController>();
    /** Each card store's subscription, ended before the store is dropped. */
    const subscriptions = new Map<ReworkStore, () => void>();
    let sent: Sent | null = null;

    const cardOf = (id: string) => get().cards.find((card) => card.id === id);

    const patchCard = (id: string, change: Partial<CollectionCard>) =>
      set((state) => ({
        cards: state.cards.map((card) => (card.id === id ? { ...card, ...change } : card)),
      }));

    /** Ends a card store: its request, answer and changes go. */
    const dispose = (cardStore: ReworkStore | null) => {
      if (cardStore === null) return;
      subscriptions.get(cardStore)?.();
      subscriptions.delete(cardStore);
      cardStore.getState().clear();
    };

    /** Aborts every GET and drops every card store; the epoch to set, so nothing late lands. */
    const dropAll = () => {
      for (const controller of fetches.values()) controller.abort();
      fetches.clear();
      for (const card of get().cards) dispose(card.store);
      clearWordDiffs();
      return get().epoch + 1;
    };

    /** The run's end: to review, the filter to Changed while the owner has not touched it. */
    const toReview = (stopped: boolean) =>
      set((state) => ({
        phase: "review",
        stopped,
        ...(!state.touched && state.cards.some((card) => cardState(card) === "changed")
          ? { filter: "changed" as const }
          : {}),
      }));

    /** Starts waiting cards into the free slots; ends the run once every card has ended. */
    const pump = () => {
      const state = get();
      if (state.phase !== "running") return;
      if (state.cards.every((card) => card.step === "ended")) {
        toReview(false);
        return;
      }
      if (state.pause !== null) {
        if (inFlight(state) === 0) {
          // A login renewal must not restart a provider-paused queue.
          for (const card of state.cards)
            if (card.step === "held") {
              dispose(card.store);
              patchCard(card.id, UNREAD);
            }
          toReview(false);
        }
        return;
      }
      if (!deps.signedIn()) return;
      // A held card keeps its slot: a renewal never puts more than the cap in flight.
      let busy = state.cards.filter(
        (card) => inFlightStep(card.step) || card.step === "held",
      ).length;
      for (const card of state.cards) {
        if (busy >= COLLECTION_PARALLEL) break;
        if (card.step !== "waiting") continue;
        busy += 1;
        read(card.id);
      }
    };

    /** Mirrors a card store's counts and phase, only when they change (never on a bare delta). */
    const watch = (id: string, cardStore: ReworkStore) =>
      cardStore.subscribe((next, previous) => {
        if (
          next.changes === previous.changes &&
          next.phase === previous.phase &&
          next.ended === previous.ended &&
          next.failure === previous.failure &&
          next.summary === previous.summary
        )
          return;
        if (cardOf(id)?.store !== cardStore) return;
        const step = stepOf(next.phase);
        if (step === null) return;
        if (next.changes !== previous.changes) set({ applyProblem: null });
        patchCard(id, { step, run: runOf(next) });
        if (step === "ended" && previous.phase !== "review" && get().phase === "running") {
          const reason = next.failure;
          // Busy here has already exhausted the server's transient retry policy.
          if (
            reason === "upstream_signed_out" ||
            reason === "upstream_quota" ||
            reason === "upstream_busy"
          ) {
            const previousPause = get().pause;
            set({
              pause: {
                reason: reason === "upstream_busy" ? (previousPause?.reason ?? reason) : reason,
                retryAt: Math.max(
                  previousPause?.retryAt ?? 0,
                  Date.now() + (next.retryAfterS ?? 0) * 1000,
                ),
              },
            });
          }
          pump();
        } else if (step === "held" && get().pause !== null) pump();
      });

    /** Sends the card's precise request against the card as read. */
    const send = (id: string, card: ReworkCard, revision: number) => {
      if (sent === null) return;
      const { cacheKey } = sent;
      const cardStore = createReworkStore({
        streamRework: (request, signal) =>
          deps.streamRework({ ...request, cacheKey, precise: true }, signal),
        signedIn: deps.signedIn,
        // The collection owns the tab's word diffs: one card's start keeps the others' reviews.
        clearWordDiffs: () => {},
      });
      subscriptions.set(cardStore, watch(id, cardStore));
      patchCard(id, { store: cardStore, revision, step: "streaming", refused: null });
      const own = cardStore.getState();
      own.open(id);
      own.setRequest(sent.request);
      own.start({
        characterId: id,
        model: sent.model,
        reasoning: sent.reasoning,
        personaId: null,
        portrait: false,
        card,
      });
    };

    /** Reads the stored card fresh, then sends it; a sign-in refusal holds it. */
    const read = (id: string, retried = false) => {
      const { epoch } = get();
      const controller = new AbortController();
      fetches.set(id, controller);
      patchCard(id, { ...UNREAD, step: "fetching" });
      const current = () =>
        get().epoch === epoch && fetches.get(id) === controller && !controller.signal.aborted;
      const end = (refused: CardFailure) => {
        patchCard(id, { step: "ended", refused });
        pump();
      };
      void deps.fetchCard(id, controller.signal).then(
        (stored) => {
          if (!current()) return;
          fetches.delete(id);
          if (get().pause !== null) {
            patchCard(id, UNREAD);
            return pump();
          }
          if (stored === null) return end("not_found");
          const card = storedReworkCard(stored.card);
          if (card === null) return end("invalid_card");
          send(id, card, stored.revision);
        },
        (error: unknown) => {
          if (!current()) return;
          fetches.delete(id);
          if (get().pause !== null) {
            patchCard(id, UNREAD);
            return pump();
          }
          if (!(error instanceof SignedOut)) return end("unavailable");
          // A refusal older than the last renewal says nothing about the session now: once more,
          // then the card ends for Rework remaining, since no renewal is left to wake a held one.
          if (error.stale && deps.signedIn()) return retried ? end("unavailable") : read(id, true);
          patchCard(id, { step: "held" });
        },
      );
    };

    /** One write pass, a card at a time; a clear or another pass during it ends it. */
    const pass = async (kind: WritePass, ids: string[]) => {
      const epoch = get().epoch + 1;
      set({
        epoch,
        phase: "saving",
        progress: { pass: kind, done: 0, total: ids.length },
        lastPass: kind,
      });
      for (const id of ids) {
        const save = cardOf(id)?.save;
        const write = kind === "apply" ? save?.patch : save?.previous;
        if (save === undefined || save === null || write === null || write === undefined) continue;
        const result = await deps.saveCharacter(id, write, save.revision);
        if (get().epoch !== epoch) return;
        if (result.ok) {
          // A write stores exactly one revision past the one sent against; any other answer is
          // the server's no-op reply with a row edited elsewhere: skipped, as a conflict is.
          const own = result.saved.revision === save.revision + 1;
          patchCard(
            id,
            kind === "apply"
              ? {
                  save: own
                    ? { ...save, patch: null, outcome: "saved", revision: result.saved.revision }
                    : { ...save, patch: null, previous: null, outcome: "conflict" },
                }
              : {
                  save: {
                    ...save,
                    previous: null,
                    undo: "restored",
                    revision: result.saved.revision,
                  },
                },
          );
          deps.refresh(id);
        } else if (isRetryable(result.reason)) {
          patchCard(
            id,
            kind === "apply"
              ? { save: { ...save, outcome: result.reason } }
              : { save: { ...save, undo: result.reason } },
          );
        } else {
          // Final: nothing will be written for this card again.
          patchCard(
            id,
            kind === "apply"
              ? { save: { ...save, patch: null, previous: null, outcome: result.reason } }
              : { save: { ...save, previous: null, undo: result.reason } },
          );
        }
        set((state) =>
          state.progress === null
            ? {}
            : { progress: { ...state.progress, done: state.progress.done + 1 } },
        );
      }
      set({ phase: "applied", progress: null });
    };

    return {
      ...COMPOSER,
      ...NO_RUN,
      epoch: 0,
      clears: 0,

      setRequest: (request) => set({ request }),
      setModel: (model) => set({ model }),
      setReasoning: (reasoning) => set({ reasoning }),
      setScope: (scope) => set({ scope }),

      start: ({ characters, filter, model, reasoning }) => {
        const { phase, request, scope } = get();
        if (phase !== "composing" || request.trim() === "") return false;
        const targets = targetsOf(characters, filter, scope);
        if (targets.length === 0) return false;
        const repeated = repeatedNames(characters);
        const cards = [...targets]
          .sort((a, b) => byName(a.name, b.name))
          .map(
            (character): CollectionCard => ({
              id: character.id,
              name: character.name,
              portrait: character.portrait,
              caption: repeated.has(fold(character.name)) ? character.creator : "",
              ...UNREAD,
              save: null,
            }),
          );
        const epoch = dropAll();
        sent = { request, model, reasoning, cacheKey: crypto.randomUUID() };
        set({ ...NO_RUN, epoch, phase: "running", cards, sentModel: model });
        pump();
        return true;
      },

      stop: () => {
        if (get().phase !== "running") return;
        for (const controller of fetches.values()) controller.abort();
        fetches.clear();
        const { cards } = get();
        // A held card has no answer yet: it goes back to unread with the waiting ones.
        const unread = (card: CollectionCard) => card.step === "fetching" || card.step === "held";
        for (const card of cards) if (unread(card)) dispose(card.store);
        // Out of `running` first, so a card ending here starts nothing.
        set((state) => ({
          epoch: state.epoch + 1,
          phase: "review",
          cards: state.cards.map((card) => (unread(card) ? { ...card, ...UNREAD } : card)),
        }));
        for (const card of cards) if (card.step === "streaming") card.store?.getState().stop();
        toReview(true);
      },

      reworkRemaining: () => {
        if (get().phase !== "review" || sent === null) return;
        if ((get().pause?.retryAt ?? 0) > Date.now()) return;
        const rerun = remaining(get());
        if (rerun.length === 0) return;
        // The earlier attempt's proposals and decisions go; its events land nowhere.
        for (const card of rerun) dispose(card.store);
        const ids = new Set(rerun.map((card) => card.id));
        set((state) => ({
          epoch: state.epoch + 1,
          phase: "running",
          stopped: false,
          pause: null,
          applyProblem: null,
          cards: state.cards.map((card) => (ids.has(card.id) ? { ...card, ...UNREAD } : card)),
        }));
        pump();
      },

      discard: () => {
        const { phase } = get();
        if (phase !== "running" && phase !== "review") return;
        const epoch = dropAll();
        sent = null;
        set({ ...NO_RUN, epoch });
      },

      setFilter: (filter) => set({ filter, touched: true }),

      setOpen: (id, open) =>
        set((state) => ({
          touched: true,
          open: open
            ? state.open.includes(id)
              ? state.open
              : [...state.open, id]
            : state.open.filter((other) => other !== id),
        })),

      apply: () => {
        const state = get();
        if (!canApply(state)) return null;
        const frozen = new Map<string, CardSave>();
        const failing: string[] = [];
        let first: ApplyProblem | null = null;
        for (const card of state.cards) {
          const review = card.store?.getState();
          if (review === undefined || review.base === null || card.revision === null) continue;
          const accepted = acceptedChanges(review);
          if (accepted.length === 0) continue;
          const { base } = review;
          const result = applyChanges(base, accepted);
          // Placement measures each change against the proposal as a whole; the selection may differ.
          const problem = invalidField({ ...base, ...result.next });
          if (problem !== null) {
            failing.push(card.id);
            first ??= problem;
            continue;
          }
          const previous = Object.fromEntries(
            result.touched.map((key) => [key, base[key]]),
          ) as Partial<ReworkCard>;
          frozen.set(card.id, {
            patch: result.next,
            previous,
            revision: card.revision,
            count: accepted.length,
            outcome: "pending",
            undo: null,
          });
        }
        const [firstId] = failing;
        if (first !== null && firstId !== undefined) {
          const refusal: ApplyRefusal = { ...first, ids: failing };
          set((current) => {
            const hidden = !shownCards(current).some((card) => card.id === firstId);
            return {
              applyProblem: refusal,
              open: current.open.includes(firstId) ? current.open : [...current.open, firstId],
              ...(hidden ? { filter: "all" as const } : {}),
            };
          });
          return refusal;
        }
        // Frozen: the proposals go, each card keeps only what its saves and Undo need.
        for (const card of state.cards) dispose(card.store);
        clearWordDiffs();
        sent = null;
        set((current) => ({
          request: "",
          applyProblem: null,
          open: [],
          cards: current.cards.map((card) => ({
            ...card,
            store: null,
            save: frozen.get(card.id) ?? null,
          })),
        }));
        void pass(
          "apply",
          state.cards.flatMap((card) => (frozen.has(card.id) ? [card.id] : [])),
        );
        return null;
      },

      retry: () => {
        const state = get();
        if (state.phase !== "applied") return;
        const ids = state.cards.flatMap((card) =>
          card.save !== null && isRetryable(card.save.outcome) ? [card.id] : [],
        );
        if (ids.length > 0) void pass("apply", ids);
      },

      undo: () => {
        const state = get();
        if (state.phase !== "applied") return;
        const ids = state.cards.flatMap((card) =>
          card.save?.outcome === "saved" && card.save.previous !== null ? [card.id] : [],
        );
        if (ids.length > 0) void pass("undo", ids);
      },

      resume: () => {
        const state = get();
        // A held card goes again only when a request may: after the renewal's saves, as a new one.
        if (state.phase !== "running" || state.pause !== null || !deps.signedIn()) return;
        for (const card of state.cards) {
          if (card.step !== "held") continue;
          if (card.store === null) read(card.id);
          else card.store.getState().resume();
        }
        pump();
      },

      clear: () => {
        const epoch = dropAll();
        sent = null;
        set((state) => ({ ...COMPOSER, ...NO_RUN, epoch, clears: state.clears + 1 }));
      },
    };
  });

  // The lamp runs at the in-flight pace exactly while a card is read; told only on a change.
  let writing = false;
  store.subscribe((state) => {
    const now = inFlight(state) > 0;
    if (now === writing) return;
    writing = now;
    deps.writing(now);
  });

  return store;
}

export type CollectionStore = ReturnType<typeof createCollectionStore>;

/**
 * Whether the collection may send a request now: signed in, and the last
 * renewal's saves ended, so a card never reads settings a pending save is
 * about to change. Every start of a card asks it, a card's end included.
 */
export const maySend =
  (signIn: Pick<ReturnType<typeof createSignIn>, "signedIn" | "savesSettled">) => (): boolean =>
    signIn.signedIn() && signIn.savesSettled();

/** Signed in again: the cards the sign-in held are read once more, after the saves. */
export function followSignIn(
  collection: CollectionStore,
  signIn: Pick<ReturnType<typeof createSignIn>, "store" | "onRenewed">,
) {
  signIn.onRenewed(() => collection.getState().resume(), "resume");
  // The renewal's listeners run before the tab counts as signed in, and a run submitted while
  // signed out holds no card: the queue is asked again on the move to signed in itself. While
  // the renewal's saves are still under way `maySend` holds it, and the listener resumes it.
  signIn.store.subscribe((state, previous) => {
    if (isSignedInPhase(state.phase) && !isSignedInPhase(previous.phase)) {
      collection.getState().resume();
    }
  });
}
