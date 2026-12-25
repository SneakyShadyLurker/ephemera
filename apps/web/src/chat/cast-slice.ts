import {
  applyCastChanges,
  bindSheetIds,
  CAST_ANCHOR_FIELDS,
  CAST_LIMITS,
  type CallAccounting,
  type CallPurpose,
  type CallUsage,
  type CastAnchor,
  type CastCorrectionPatch,
  type CastEntry,
  type CastRegister,
  type CastSeedEntry,
  type CastSheetEntry,
  type CastSheetRequest,
  type CastState,
  type CastStateField,
  type CastUpdateRequest,
  type CharacterMemory,
  type ChatTurn,
  castIdentity,
  castKey,
  clampCastCorrection,
  emptyCastState,
  fillCastEntries,
  type MemoryText,
  memoryCastContext,
  memoryCastEntries,
  memoryIsOn,
  NO_PERSONA_NAME,
  type ReasoningEffort,
  resolveCastEntry,
  type Settings,
  sameMemoryText,
  withKnownIdentities,
  withSheet,
} from "@ephemera/core";
import type { StoreApi } from "zustand/vanilla";
import type { CastFailure, CastSheetOutcome, CastUpdateOutcome } from "../cast/queries.ts";
import { replyTopology } from "./reply-topology.ts";
import { shownReply } from "./shown-reply.ts";
import type { AssistantMessage, ChatMessage } from "./store.ts";
import { boundedTracker, type UsageHandle } from "./usage.ts";

/*
 * The cast register (PRINCIPLES.md 1): a snapshot per reply of
 * who is in the story and how they stand, kept by a keeper call after each
 * complete reply, the owner's corrections over it, and the cast sheet this
 * chat acknowledged. All of it is chat content, held in this store only: no
 * storage, URL, history state or log. Clear and `pagehide` drop it whole,
 * and a late answer for another epoch, character or call changes nothing.
 */

/** The register as a keeper call left it after one reply. */
interface CastSnapshot {
  register: CastRegister;
  correctionVersion?: number;
  /** A Continue keeps the reply id while changing its contents. */
  replyVersion?: number;
  /** Unused notebook admissions, recomposed after established people and the card. */
  seedOnly?: readonly string[];
  usage: CallUsage | null;
  at: number;
}

/** Deleted snapshots and the exact catch-up memberships a deletion can undo. */
export interface CastTaken {
  snapshots: Record<string, CastSnapshot>;
  recovery: Record<string, readonly string[] | undefined>;
}

/** A state correction and the correction version it was set at. */
type StateCorrections = {
  [K in keyof CastState]?: { value: CastState[K]; version: number };
};

/** The hidden fields the owner ended, each with the correction version it was ended at. */
type HiddenCorrections = { [K in CastStateField]?: { version: number } };

/** The owner's corrections to one entry. */
interface CastCorrection {
  /** Hold for the chat: applied over every base. */
  anchor: Partial<CastAnchor>;
  /** Yield to the first snapshot of a call built after them. */
  state: StateCorrections;
  /**
   * Hidden fields the owner ended: out of the register the narrator and the
   * keeper read. They yield as `state` does, so what a later batch
   * establishes again is recorded again.
   */
  hidden?: HiddenCorrections;
  /** Removed from the cast for this chat: left out everywhere, never added again. */
  removed?: true;
}

export interface CastCall {
  id: string;
  kind: "seed" | "update";
  replyId: string;
  replyVersion: number;
  correctionVersion: number;
}

export interface ChatCast {
  frequency: Settings["castFrequency"];
  /** A replaceable notebook overlay, never a second memory query cache. */
  memory: {
    characterId: string;
    revision: number;
    player: string | null;
    entries: CastSeedEntry[];
  } | null;
  /**
   * Discoveries of this chat that the owner has had the notebook forget
   * since, by entry and field, each as it stood: the next memory leaves them
   * out. The same thing found out anew has another quote, and counts again.
   */
  forgotten: Readonly<Record<string, string>>;
  /** The sheet this chat acknowledged, laid over every base; null without one. */
  sheet: { fingerprint: string; revision: number; entries: CastSheetEntry[] } | null;
  /** The persona's name, which the sheet's `{{user}}` reads as; null when none is chosen or known. */
  player: string | null;
  /** `waiting`: no usable cast model yet (none, or no known window), so nothing was asked. */
  sheetStatus: "idle" | "waiting" | "loading" | "failed";
  /** By reply id, greetings included. */
  snapshots: Record<string, CastSnapshot>;
  /** By entry id. */
  corrections: Record<string, CastCorrection>;
  /** One more per correction; a call records the value it was built at. */
  correctionVersion: number;
  /** The call in flight; every mutation a call makes checks its id first. */
  activeCall: CastCall | null;
  status: "idle" | "seeding" | "updating" | "failed";
  failure: CastFailure | null;
  /** Failures in a row since the last good snapshot. */
  failures: number;
  /** The last good call, for the inspector. */
  lastCall: { model: string; usage: CallUsage; at: number } | null;
}

export const EMPTY_CAST: ChatCast = {
  frequency: "every",
  memory: null,
  forgotten: {},
  sheet: null,
  player: null,
  sheetStatus: "idle",
  snapshots: {},
  corrections: {},
  correctionVersion: 0,
  activeCall: null,
  status: "idle",
  failure: null,
  failures: 0,
  lastCall: null,
};

export type CastField = keyof CastAnchor | keyof CastState;

export interface CastSliceState {
  cast: ChatCast;
  syncCastFrequency: () => void;
  /** Writes the owner's correction of an entry's fields, as the record shows them. */
  correctCast: (entryId: string, patch: CastCorrectionPatch) => void;
  /** Takes back the correction of one field, so the recorded value shows again. */
  revertCast: (entryId: string, field: CastField) => void;
  /** Ends a hidden field of an entry: the narrator and the keeper read it no longer. */
  endCastHidden: (entryId: string, field: CastStateField) => void;
  /** Takes the ending of a hidden field back, while no snapshot has taken it over. */
  restoreCastHidden: (entryId: string, field: CastStateField) => void;
  /** Leaves an entry out of the cast for this chat. */
  removeCast: (entryId: string) => void;
  /** Takes a removal back. */
  restoreCast: (entryId: string) => void;
  /** Runs the keeper for the newest reply now (Try again). */
  retryCast: () => void;
  /** A cast model became available: a sheet that waited for one is asked for now. */
  castModelReady: () => void;
  /** A memory query changed or became unavailable. Old seed-only identities are replaced. */
  receiveCastMemory: (characterId: string, memory: CharacterMemory | undefined) => void;
  /**
   * The memory `episodeId` is being forgotten with its notebook edits, which
   * leaves the notebook saying `before`. However that reaches the chat, by the
   * answer, a reload before it or one after it was lost, the memory gone and
   * those words back are that undo, not the owner forgetting what the chat
   * found out; the memory gone and any other words there are no undo at all.
   */
  expectCastUndo: (characterId: string, episodeId: string, before: MemoryText) => void;
}

export interface CastDeps {
  /** Uses the existing memory query lifecycle; missing or failed memory supplies no seed. */
  memory?: (characterId: string) => Promise<CharacterMemory | undefined>;
  update: (
    request: CastUpdateRequest,
    signal: AbortSignal,
    onAccounting?: (accounting: CallAccounting) => void,
  ) => Promise<CastUpdateOutcome>;
  sheet: (
    characterId: string,
    request: CastSheetRequest,
    signal: AbortSignal,
    onAccounting?: (accounting: CallAccounting) => void,
  ) => Promise<CastSheetOutcome>;
  /**
   * The cast model and effort Settings choose (core `castModelOf`,
   * `castReasoningOf`), and whether that model's context window is known: a
   * sheet waits for one, as the server cannot read the card without it.
   */
  settings: () => {
    frequency?: Settings["castFrequency"];
    model: string | null;
    reasoning: ReasoningEffort | null;
    windowKnown: boolean;
  };
  /** A new entry's id. */
  newId: () => string;
  /** The persona's name, never an entry; null when unknown. */
  player?: (personaId: string) => string | null;
}

/** What the chat store lends the slice. */
interface CastHost {
  generation?: (replyId: string) => string | null;
  trackUsage?: (
    purpose: CallPurpose,
    model: string,
    generation: string | null,
    id?: string,
  ) => UsageHandle;
  /** The chat's character and persona now. */
  chosen: () => { characterId: string | null; personaId: string | null };
  /** The shown turns of `messages[from, to)`. */
  turns: (from: number, to: number) => ChatTurn[];
  /** The register the next prompt carries changed: its preview follows. */
  changed: () => void;
}

type CastView = { messages: ChatMessage[]; cast: ChatCast };
type CastStore = CastSliceState & CastView & { epoch: number };

const isAssistant = (message: ChatMessage | undefined): message is AssistantMessage =>
  message?.role === "assistant";

function covered(state: CastView, message: AssistantMessage): boolean {
  const reply = shownReply(message);
  const snapshot = state.cast.snapshots[reply.id];
  return snapshot !== undefined && (snapshot.replyVersion ?? 0) === (reply.castVersion ?? 0);
}

/** The old snapshot remains displayable during Continue, but cannot advance keeper coverage. */
function baseIndex(state: CastView, index: number, currentOnly = false): number {
  for (let at = Math.min(index, state.messages.length) - 1; at >= 0; at--) {
    const message = state.messages[at];
    if (
      isAssistant(message) &&
      (currentOnly
        ? covered(state, message)
        : state.cast.snapshots[shownReply(message).id] !== undefined)
    ) {
      return at;
    }
  }
  return -1;
}

/**
 * Whether the register before `index` was read before the newest reply
 * there: a reply with text follows the snapshot it comes from (or no
 * snapshot exists) and has none of its own, because the keeper has not
 * read it yet, failed on it, or never reads its kind.
 */
export function castBehindAt(state: CastView, index: number): boolean {
  const end = Math.min(index, state.messages.length);
  return state.messages
    .slice(baseIndex(state, index, true) + 1, end)
    .some((message) => isAssistant(message) && shownReply(message).text !== "");
}

/**
 * The card's greeting a reply shows, over the sheet the chat holds: what the
 * server answers with the card's stored reading. Nothing for the memory's
 * opening, or once the owner corrected the cast, which only a call of this
 * chat's own reads.
 */
function cardGreetingOf(
  reply: { greetingKey?: string },
  { sheet, corrections }: Pick<ChatCast, "sheet" | "corrections">,
): Pick<CastUpdateRequest, "greeting"> {
  const at = /^card:(\d+)$/.exec(reply.greetingKey ?? "")?.[1];
  return at === undefined || sheet === null || Object.keys(corrections).length > 0
    ? {}
    : { greeting: { at: Number(at), sheetRevision: sheet.revision } };
}

const EMPTY_REGISTER: CastRegister = { entries: [] };

/** The register the newest snapshot before `index` holds; empty without one. */
export function baseBefore(state: CastView, index: number): CastRegister {
  const message = state.messages[baseIndex(state, index)];
  return isAssistant(message)
    ? (state.cast.snapshots[shownReply(message).id]?.register ?? EMPTY_REGISTER)
    : EMPTY_REGISTER;
}

const putState = <K extends keyof CastState>(
  target: CastState,
  field: K,
  value: CastState[K] | undefined,
) => {
  if (value !== undefined) target[field] = value;
};

const putAnchor = <K extends keyof CastAnchor>(
  target: CastAnchor,
  field: K,
  value: CastAnchor[K],
) => {
  target[field] = value;
};

/** The owner's state corrections over a register: a call's snapshot keeps the ones it read. */
const withStateCorrections = (
  register: CastRegister,
  corrections: ChatCast["corrections"],
): CastRegister => ({
  entries: register.entries.map((entry) => {
    const correction = corrections[entry.id];
    if (correction === undefined || Object.keys(correction.state).length === 0) return entry;
    const state = { ...entry.state };
    for (const field of Object.keys(correction.state) as (keyof CastState)[]) {
      putState(state, field, correction.state[field]?.value);
    }
    return { ...entry, state };
  }),
});

/** The owner's anchor corrections over a register: never kept in a snapshot. */
const withAnchorCorrections = (
  register: CastRegister,
  corrections: ChatCast["corrections"],
): CastRegister => ({
  entries: register.entries.map((entry) => {
    const anchor = corrections[entry.id]?.anchor;
    if (anchor === undefined || Object.keys(anchor).length === 0) return entry;
    const developments = { ...entry.developments };
    for (const field of Object.keys(developments) as (keyof typeof developments)[]) {
      const value = anchor[field];
      if (value !== undefined) developments[field] = value;
    }
    return {
      ...entry,
      anchor: { ...entry.anchor, ...anchor },
      ...(entry.developments === undefined ? {} : { developments }),
    };
  }),
});

/** The hidden fields a correction ended. */
const endedHidden = (correction: CastCorrection | undefined): CastStateField[] =>
  Object.keys(correction?.hidden ?? {}) as CastStateField[];

/**
 * A register without the hidden fields `ended` names by entry id: the ones
 * the owner ended, out of what the narrator, the keeper and the panel read.
 * An entry whose last hidden field ended carries none.
 */
function withoutEndedHidden(
  register: CastRegister,
  ended: (entryId: string) => readonly CastStateField[],
): CastRegister {
  return {
    entries: register.entries.map((entry) => {
      const fields = ended(entry.id).filter((field) => entry.hidden?.[field] !== undefined);
      if (fields.length === 0) return entry;
      const { hidden: held, ...rest } = entry;
      const hidden = { ...held };
      for (const field of fields) delete hidden[field];
      return Object.keys(hidden).length === 0 ? rest : { ...rest, hidden };
    }),
  };
}

/**
 * An entry's hidden state as the newest snapshot recorded it, before the
 * owner's endings: what the record lists under "Hidden from you", and what
 * an ending taken back shows again. Never the panel's public projection.
 */
export const recordedHidden = (state: CastView, entryId: string): CastEntry["hidden"] =>
  baseBefore(state, state.messages.length).entries.find((entry) => entry.id === entryId)?.hidden;

/**
 * The anchor fields the owner set to empty, for the entries of `register`:
 * what a keeper call is not asked to fill (`castUpdateRequestSchema`).
 */
function clearedFields(
  register: CastRegister,
  corrections: ChatCast["corrections"],
): NonNullable<CastUpdateRequest["cleared"]> {
  return Object.fromEntries(
    register.entries.flatMap((entry) => {
      const anchor = corrections[entry.id]?.anchor ?? {};
      const fields = CAST_ANCHOR_FIELDS.filter((field) => anchor[field] === "");
      return fields.length === 0 ? [] : [[entry.id, fields]];
    }),
  );
}

/** The acknowledged sheet with the persona's name where the card writes `{{user}}`. */
const namedSheet = ({ sheet, player }: ChatCast): ChatCast["sheet"] =>
  sheet === null
    ? null
    : { ...sheet, entries: fillCastEntries(sheet.entries, player ?? NO_PERSONA_NAME) };

/**
 * Without what a notebook said of them: that is laid over again from the
 * notebook as it is now, so a detail forgotten there leaves the record too.
 */
const withoutRecalled = (register: CastRegister): CastRegister =>
  register.entries.some((entry) => entry.recalled !== undefined)
    ? { entries: register.entries.map(({ recalled: _recalled, ...entry }) => entry) }
    : register;

/** The sheet over the base at `index`, with no correction. */
function sheetedAt(
  state: CastView,
  index: number,
  recovering: CastRegister = EMPTY_REGISTER,
): CastRegister {
  const base = withoutRecalled(baseBefore(state, index));
  const { memory } = state.cast;
  const sheet = namedSheet(state.cast);
  const message = state.messages[baseIndex(state, index)];
  const seedOnly = new Set(
    isAssistant(message) ? state.cast.snapshots[shownReply(message).id]?.seedOnly : [],
  );
  // Let the shared sheet resolver claim seed identities before recomposing unused seeds.
  // A claimed entry is copied by withSheet, preserving its id and scene state.
  const overlaid = sheet === null ? base : withSheet(sheet, base);
  const originals = new Map(base.entries.map((entry) => [entry.id, entry]));
  const retained = {
    entries: overlaid.entries.filter((entry) => {
      const original = originals.get(entry.id);
      return (
        original !== undefined &&
        (!seedOnly.has(entry.id) ||
          state.cast.corrections[entry.id] !== undefined ||
          entry !== original)
      );
    }),
  };
  const recovered = withKnownIdentities(retained, recovering);
  // Sheet admission comes first, remembered lines fill gaps, and the card's anchors win.
  const card = sheet === null ? recovered : withSheet(sheet, recovered);
  const seeded =
    memory === null
      ? card
      : withSheet(
          { entries: fillCastEntries(memory.entries, memory.player ?? NO_PERSONA_NAME) },
          card,
          { fillOnly: true, player: memory.player ?? NO_PERSONA_NAME },
        );
  return sheet === null ? seeded : withSheet(sheet, seeded);
}

/** The sheet over the base at `index`, with the state corrections; no anchor correction. */
const recordedAt = (state: CastView, index: number): CastRegister =>
  withStateCorrections(sheetedAt(state, index), state.cast.corrections);

/** Every correction over the sheet over the base at `index`, removed entries kept. */
const chainAt = (state: CastView, index: number): CastRegister =>
  withoutEndedHidden(
    withAnchorCorrections(recordedAt(state, index), state.cast.corrections),
    (id) => endedHidden(state.cast.corrections[id]),
  );

/**
 * The keeper's answer as a snapshot keeps it: an anchor field still as the
 * owner corrected it takes back the value recorded before, so a Revert shows
 * that value and only the overlay carries the correction.
 */
function withoutAnchorCorrections(
  applied: CastRegister,
  recorded: readonly CastRegister[],
  corrections: ChatCast["corrections"],
): CastRegister {
  return {
    entries: applied.entries.map((entry) => {
      const corrected = corrections[entry.id]?.anchor;
      const before = entryIn(recorded, entry.id);
      if (corrected === undefined || before === undefined) return entry;
      const anchor = { ...entry.anchor };
      for (const field of Object.keys(corrected) as (keyof CastAnchor)[]) {
        if (anchor[field] === corrected[field]) putAnchor(anchor, field, before.anchor[field]);
      }
      // A correction masks a development only for readers, never in the saved snapshot.
      const developments = { ...entry.developments };
      for (const field of Object.keys(developments) as (keyof typeof developments)[]) {
        if (!(field in corrected)) continue;
        const original = before.developments?.[field];
        if (original === undefined) delete developments[field];
        else developments[field] = original;
      }
      return { ...entry, anchor, ...(entry.developments === undefined ? {} : { developments }) };
    }),
  };
}

/** The entry with `id` in the first of these registers that has one. */
const entryIn = (registers: readonly CastRegister[], id: string) =>
  registers.flatMap((register) => register.entries).find((entry) => entry.id === id);

/**
 * The keeper's answer without the state corrections the call read that the
 * owner took back (or replaced) while it ran: a field still at the value it
 * read takes back the recorded one.
 */
function withoutRevertedState(
  applied: CastRegister,
  raw: readonly CastRegister[],
  read: ChatCast["corrections"],
  now: ChatCast["corrections"],
): CastRegister {
  return {
    entries: applied.entries.map((entry) => {
      const consumed = read[entry.id]?.state;
      const before = entryIn(raw, entry.id);
      if (consumed === undefined || before === undefined) return entry;
      const state = { ...entry.state };
      for (const field of Object.keys(consumed) as (keyof CastState)[]) {
        const correction = consumed[field];
        if (correction === undefined || now[entry.id]?.state[field] === correction) continue;
        if (state[field] === correction.value) putState(state, field, before.state[field]);
      }
      return { ...entry, state };
    }),
  };
}

const removedIds = (corrections: ChatCast["corrections"]): Set<string> =>
  new Set(Object.keys(corrections).filter((id) => corrections[id]?.removed === true));

const withoutRemoved = (register: CastRegister, removed: ReadonlySet<string>): CastRegister =>
  removed.size === 0
    ? register
    : { entries: register.entries.filter((entry) => !removed.has(entry.id)) };

/** The register as it stands before message `index`, removed entries left out. */
export const registerAt = (state: CastView, index: number): CastRegister =>
  state.cast.frequency === "off"
    ? EMPTY_REGISTER
    : withoutRemoved(chainAt(state, index), removedIds(state.cast.corrections));

/** Only a shown snapshot at/before the archival boundary lends context, never current seeds. */
export function memoryContextAt(state: CastView, boundary: number) {
  if (state.cast.frequency === "off") return undefined;
  const at = baseIndex(state, boundary, true) + 1;
  // What earlier chats taught comes from the notebook alone, as it is now: a snapshot may still
  // hold a detail the owner has forgotten there since.
  const register = withoutRemoved(
    withAnchorCorrections(withoutRecalled(baseBefore(state, at)), state.cast.corrections),
    removedIds(state.cast.corrections),
  );
  const { sheet, corrections, forgotten } = state.cast;
  const recalled = new Map(sheetedAt(state, at).entries.map((entry) => [entry.id, entry.recalled]));
  return register.entries.length === 0
    ? undefined
    : memoryCastContext(register, {
        ofCard: new Set(sheet?.entries.map((entry) => entry.id)),
        correction: (id) => corrections[id]?.anchor ?? {},
        recalled: (id) => recalled.get(id),
        forgotten: (id, field, item) =>
          item !== undefined && forgotten[`${id}:${field}`] === JSON.stringify(item),
      });
}

/**
 * This chat's discoveries that the notebook had taken over (`before`) and no
 * longer has (`now`), as `ChatCast.forgotten` holds them. One in other words
 * than the notebook's is news to it still. Both name people as the register
 * resolves them, so one the notebook renamed is still themselves.
 */
function forgottenSince(
  state: CastView,
  before: readonly CastSeedEntry[],
  now: readonly CastSeedEntry[],
): ChatCast["forgotten"] {
  const register = currentRegister(state);
  const whose = ({ anchor }: CastSeedEntry) => resolveCastEntry(register, anchor.name);
  const kept = new Map(now.map((entry) => [whose(entry)?.id, entry.recalled]));
  return Object.fromEntries(
    before.flatMap((earlier) => {
      const entry = whose(earlier);
      if (entry === undefined) return [];
      return CAST_ANCHOR_FIELDS.flatMap((field) => {
        const item = entry.discovered?.[field];
        const taken =
          item !== undefined && castKey(earlier.recalled?.[field] ?? "") === castKey(item.value);
        return taken && kept.get(entry.id)?.[field] === undefined
          ? [[`${entry.id}:${field}`, JSON.stringify(item)]]
          : [];
      });
    }),
  );
}

/** By the shown-reply topology and the cast it was read from: held no longer than they are. */
const currents = new WeakMap<object, WeakMap<ChatCast, CastRegister>>();

/**
 * The register as it stands after the newest message: what the next
 * request, the next keeper base and the panel read. The same object while
 * the shown reply IDs and the cast are, so a component can select it without
 * recomputing on streamed text chunks.
 */
export function currentRegister(state: CastView): CastRegister {
  const topology = replyTopology(state.messages);
  const byCast = currents.get(topology) ?? new WeakMap<ChatCast, CastRegister>();
  currents.set(topology, byCast);
  const known = byCast.get(state.cast);
  if (known !== undefined) return known;
  const register = registerAt(state, state.messages.length);
  byCast.set(state.cast, register);
  return register;
}

/** The newest assistant message whose shown reply has text. */
const newestReply = (messages: ChatMessage[]): AssistantMessage | undefined =>
  messages.findLast(
    (message): message is AssistantMessage =>
      isAssistant(message) && shownReply(message).text !== "",
  );

/** The newest shown completion the keeper may cover, independent of visible stale text. */
const newestKeeperTarget = (messages: readonly ChatMessage[]): AssistantMessage | undefined =>
  messages.findLast((message): message is AssistantMessage => {
    if (!isAssistant(message)) return false;
    const reply = shownReply(message);
    return (
      reply.status === "complete" &&
      reply.text !== "" &&
      reply.finishReason !== "length" &&
      reply.finishReason !== "content-filter"
    );
  });

/** Whether the newest eligible shown completion still needs keeper coverage. */
export function keeperTargetUncovered(state: CastView): boolean {
  const target = newestKeeperTarget(state.messages);
  return target !== undefined && !covered(state, target);
}

/** The newest reply has no snapshot and no call is writing one: the panel shows the previous one. */
export function stale(state: CastView): boolean {
  const newest = newestReply(state.messages);
  if (newest === undefined || covered(state, newest)) {
    return false;
  }
  return state.cast.status !== "updating" && state.cast.status !== "seeding";
}

/** A correction with nothing in it is no correction. */
const isEmpty = (correction: CastCorrection) =>
  correction.removed !== true &&
  Object.keys(correction.anchor).length === 0 &&
  Object.keys(correction.state).length === 0 &&
  endedHidden(correction).length === 0;

const withCorrection = (
  corrections: ChatCast["corrections"],
  entryId: string,
  correction: CastCorrection,
): ChatCast["corrections"] => {
  const { [entryId]: _old, ...rest } = corrections;
  return isEmpty(correction) ? rest : { ...rest, [entryId]: correction };
};

const NO_CORRECTION: CastCorrection = { anchor: {}, state: {} };

export function createCastSlice(
  set: StoreApi<CastStore>["setState"],
  get: StoreApi<CastStore>["getState"],
  deps: CastDeps | undefined,
  host: CastHost,
) {
  /** The keeper call in flight; one at a time. */
  let calling: AbortController | undefined;
  let started = false;
  const frequency = () => deps?.settings().frequency ?? "every";
  const paused = () => get().cast.frequency === "off";
  type Start = {
    generation: string | null;
    epoch: number;
    characterId: string | null;
    personaId: string | null;
    messageId: string;
    replyId: string;
    replyVersion: number;
    replyText: string;
    source: readonly ChatMessage[];
    /** Only an explicit failed-sheet retry waits for canon before spending on the keeper. */
    waitForSheet: Promise<void> | undefined;
  };
  /** The run that holds `pending` or `running`, for whoever waits until the cast is up to date. */
  let work: Promise<void> | undefined;
  /** Reserve before awaiting readiness, including starts from same-tick source completions. */
  let pending: Start | undefined;
  let replacement: Start | undefined;
  let running: Start | undefined;
  let queued: Start | undefined;
  let runningValid: (() => boolean) | undefined;
  type Continuation = {
    source: readonly ChatMessage[];
    base: number;
    epoch: number;
    characterId: string | null;
    personaId: string | null;
    model: string;
    reasoning: ReasoningEffort | null;
    player: string | null;
    sheet: ChatCast["sheet"];
    memoryEntries: readonly CastSeedEntry[] | undefined;
    memoryPlayer: string | null | undefined;
    corrections: ChatCast["corrections"];
    correctionVersion: number;
    chain: CastRegister;
    previous: CastRegister;
    /** Entries a completed batch retired for a newcomer: known to the batches after it and, once the run commits, to the chat. */
    retired: CastEntry[];
    sheeted: CastRegister;
    recorded: CastRegister;
    recovering: { id: string; ids: readonly string[] }[];
    offset: number;
    limit: number;
    multibatch: boolean;
    sent: Set<string>;
    affirmed: Set<string>;
    /**
     * The hidden fields a batch of this run wrote, as `id:field`: an ending the owner made
     * before the run does not take what the keeper established again, in whatever words.
     */
    rewritten: Set<string>;
  };
  // One tab-only prefix, with source object identities rather than another transcript copy.
  let continuation: Continuation | undefined;
  const sourceValid = (source: readonly ChatMessage[]) =>
    source.every((message, at) => get().messages[at] === message);
  const startValid = (start: Start) =>
    !paused() &&
    get().epoch === start.epoch &&
    host.chosen().characterId === start.characterId &&
    host.chosen().personaId === start.personaId &&
    sourceValid(start.source);
  const contextValid = (progress: Continuation) =>
    get().epoch === progress.epoch &&
    host.chosen().characterId === progress.characterId &&
    host.chosen().personaId === progress.personaId &&
    deps?.settings().model === progress.model &&
    deps?.settings().reasoning === progress.reasoning &&
    playerNow() === progress.player &&
    get().cast.sheet === progress.sheet &&
    get().cast.memory?.entries === progress.memoryEntries &&
    get().cast.memory?.player === progress.memoryPlayer &&
    get().cast.corrections === progress.corrections &&
    sourceValid(progress.source);
  type ReplySource = Pick<Start, "messageId" | "replyId" | "replyVersion" | "replyText">;
  const failedStarts = new Map<string, ReplySource>();
  const matches = (start: ReplySource, message: AssistantMessage | undefined) =>
    message?.id === start.messageId &&
    shownReply(message).id === start.replyId &&
    (shownReply(message).castVersion ?? 0) === start.replyVersion &&
    shownReply(message).text === start.replyText;
  /**
   * Every entry this chat has known, by id: each committed snapshot's
   * (removed ones included) and the acknowledged sheet's, the latest per id.
   * A name the base lacks resolves here before a new id is minted, so a
   * person keeps her id, corrections and removal whatever became of the
   * reply that introduced her. Chat content: only Clear empties it.
   */
  const known = new Map<string, CastEntry>();
  /** Only edited or stopped replies lend identities to catch-up, never discarded branches. */
  const recovery = new Map<string, readonly string[]>();
  const learn = (entries: readonly CastEntry[]) => {
    for (const entry of entries) known.set(entry.id, entry);
  };
  /** The sheet request this chat made, and for which epoch and character. */
  let sheetFor: { epoch: number; characterId: string; controller: AbortController } | undefined;
  let sheetLoading: Promise<void> | undefined;
  /** A Forget on its way (`expectCastUndo`), until the memory it deletes is gone. */
  let undoing: { characterId: string; episodeId: string; before: MemoryText } | undefined;
  let memoryFor: { epoch: number; characterId: string; token: object; loaded: boolean } | undefined;
  let memoryLoading: Promise<void> | undefined;
  let releaseMemory: (() => void) | undefined;
  const seedIds = new Map<string, string>();
  const established = new Set<string>();
  const playerNow = () => {
    const { personaId } = host.chosen();
    return personaId === null ? null : (deps?.player?.(personaId) ?? null);
  };

  const patchCast = (patch: Partial<ChatCast> | ((cast: ChatCast) => Partial<ChatCast>)) =>
    set((state) => ({
      cast: { ...state.cast, ...(typeof patch === "function" ? patch(state.cast) : patch) },
    }));

  /** Card adoption and owner affirmation make an identity part of this chat. */
  const affirm = (entries: readonly CastEntry[]) => {
    for (const entry of entries) established.add(entry.id);
    learn(entries);
    patchCast((cast) => ({
      snapshots: Object.fromEntries(
        Object.entries(cast.snapshots).map(([id, snapshot]) => [
          id,
          snapshot.seedOnly === undefined
            ? snapshot
            : { ...snapshot, seedOnly: snapshot.seedOnly.filter((id) => !established.has(id)) },
        ]),
      ),
    }));
  };

  /** Context changes transfer existing authority, never create work from a failed checkpoint. */
  const handoffContext = (install: () => void = () => {}) => {
    const restart = [queued, replacement, pending, running].find(
      (start) =>
        start !== undefined &&
        startValid(start) &&
        matches(start, newestKeeperTarget(get().messages)),
    );
    cancelKeep(true);
    install();
    if (restart === undefined) return;
    replacement = restart;
    queueMicrotask(() => {
      if (replacement !== restart) return;
      replacement = undefined;
      if (
        startValid(restart) &&
        matches(restart, newestKeeperTarget(get().messages)) &&
        deps?.settings().model !== null
      )
        keep(restart.messageId, { waitForSheet: restart.waitForSheet });
    });
  };

  /** An owner's change to the corrections: the next prompt's preview follows. */
  const correct = (change: (cast: ChatCast) => Partial<ChatCast>) => {
    const before = get().cast.corrections;
    patchCast((cast) => {
      const patch = change(cast);
      return patch.corrections === undefined
        ? patch
        : { ...patch, correctionVersion: cast.correctionVersion + 1 };
    });
    if (get().cast.corrections !== before) {
      // Single-request corrections retain their existing merge/revert semantics. A dependent
      // batch chain, however, cannot reuse results computed under another correction context.
      if (continuation?.multibatch) handoffContext();
      else continuation = undefined;
      host.changed();
    }
  };

  /** Seed-only people come from this overlay, including after a snapshot or Undo. */
  const replaceSeedOverlay = (memory: ChatCast["memory"]) => {
    const prior = get().cast.memory;
    const removed = new Set(
      (prior?.entries ?? []).map((entry) => entry.id).filter((id) => !established.has(id)),
    );
    for (const id of removed) known.delete(id);
    handoffContext(() =>
      patchCast((cast) => ({
        memory,
        snapshots: Object.fromEntries(
          Object.entries(cast.snapshots).map(([id, snapshot]) => [
            id,
            {
              ...snapshot,
              register: {
                entries: snapshot.register.entries.filter((entry) => !removed.has(entry.id)),
              },
            },
          ]),
        ),
      })),
    );
    host.changed();
  };

  const receiveMemory = (characterId: string, memory: CharacterMemory | undefined) => {
    if (paused() || host.chosen().characterId !== characterId) return;
    const revision = memory?.state?.revision ?? -1;
    const expected = undoing?.characterId === characterId ? undoing : undefined;
    const gone =
      expected !== undefined &&
      memory !== undefined &&
      !memory.episodes.some(({ id }) => id === expected.episodeId);
    const undone = gone && memory.state !== null && sameMemoryText(memory.state, expected.before);
    // Decided once: what changes after it is the owner's or a memory's again.
    if (gone) undoing = undefined;
    const on = memory !== undefined && memoryIsOn(memory.state);
    const prior = get().cast.memory;
    const player = playerNow();
    // Invalidate an older query completion even when this came from a manual cache update.
    memoryFor = { epoch: get().epoch, characterId, token: {}, loaded: memory !== undefined };
    if (!on && prior === null) return;
    const entries = on
      ? memoryCastEntries(memory.state?.notebook.cast ?? [], (name) => {
          const key = castKey(name);
          const id = seedIds.get(key) ?? deps?.newId() ?? crypto.randomUUID();
          seedIds.set(key, id);
          return id;
        })
      : [];
    // Other notebook fields advance the revision without changing any keeper input.
    if (
      on &&
      prior?.characterId === characterId &&
      prior.player === player &&
      JSON.stringify(prior.entries) === JSON.stringify(entries)
    ) {
      if (prior.revision !== revision) patchCast({ memory: { ...prior, revision } });
      return;
    }
    // Turned off, the notebook forgets nothing: it only stays out of this chat.
    const forgotten =
      on && !undone && prior?.characterId === characterId
        ? forgottenSince(
            get(),
            fillCastEntries(prior.entries, prior.player ?? NO_PERSONA_NAME),
            entries,
          )
        : {};
    replaceSeedOverlay(on ? { characterId, revision, player, entries } : null);
    if (Object.keys(forgotten).length > 0)
      patchCast((cast) => ({ forgotten: { ...cast.forgotten, ...forgotten } }));
  };

  const followMemory = (retry = true) => {
    const characterId = host.chosen().characterId;
    if (deps?.memory === undefined || characterId === null) return;
    if (
      memoryFor?.epoch === get().epoch &&
      memoryFor.characterId === characterId &&
      (memoryFor.loaded || memoryLoading !== undefined || !retry)
    )
      return;
    if (get().cast.memory !== null && get().cast.memory?.characterId !== characterId)
      receiveMemory(characterId, undefined);
    const token = {};
    const epoch = get().epoch;
    memoryFor = { epoch, characterId, token, loaded: false };
    // Let a generation waiting for notebook seeds proceed immediately when
    // casting is paused. The shared notebook query itself remains independent.
    const pausedLoad = new Promise<undefined>((resolve) => {
      releaseMemory = () => resolve(undefined);
    });
    const loading = Promise.race([deps.memory(characterId).catch(() => undefined), pausedLoad])
      .then((memory) => {
        if (
          memoryFor?.token !== token ||
          get().epoch !== epoch ||
          host.chosen().characterId !== characterId
        )
          return;
        receiveMemory(characterId, memory);
      })
      .finally(() => {
        if (memoryLoading === loading) {
          memoryLoading = undefined;
          releaseMemory = undefined;
        }
      });
    memoryLoading = loading;
    void loading.then(seedGreeting);
  };

  /** Generations read saved notebook seeds; the model-derived sheet stays in the background. */
  const ready = async (retry = true) => {
    follow(retry);
    if (deps?.memory !== undefined) await memoryLoading;
  };

  /** Attach explicit reload authority before any reserved target can be handed off. */
  const reloadFor = (start: Start) => {
    follow();
    start.waitForSheet = sheetLoading ?? start.waitForSheet;
  };

  /** The keeper reads the turns since the last good snapshot through message `messageId`. */
  const keep = (
    messageId: string,
    {
      reloadSheet = false,
      waitForSheet = [queued, replacement, pending, running].find(
        (start) => start !== undefined && startValid(start) && start.waitForSheet !== undefined,
      )?.waitForSheet,
    }: { reloadSheet?: boolean; waitForSheet?: Promise<void> | undefined } = {},
  ) => {
    if (paused() || deps === undefined || deps.settings().model === null) return;
    const state = get();
    const message = newestKeeperTarget(state.messages);
    if (message?.id !== messageId) return;
    const reply = shownReply(message);
    const start: Start = {
      generation: host.generation?.(reply.id) ?? null,
      epoch: state.epoch,
      characterId: host.chosen().characterId,
      personaId: host.chosen().personaId,
      messageId,
      replyId: reply.id,
      replyVersion: reply.castVersion ?? 0,
      replyText: reply.text,
      source: state.messages.slice(0, state.messages.indexOf(message) + 1),
      waitForSheet,
    };
    if (
      [pending, running].some(
        (current) => current !== undefined && startValid(current) && matches(current, message),
      )
    )
      return;
    const earlier = running ?? pending;
    if (
      earlier !== undefined &&
      earlier.source.length < start.source.length &&
      startValid(earlier) &&
      (runningValid?.() ?? true)
    ) {
      queued = start;
      if (reloadSheet) reloadFor(start);
      return;
    }
    queued = undefined;
    pending = start;
    replacement = undefined;
    calling?.abort();
    if (reloadSheet) reloadFor(start);
    work = runKeep(start).finally(() => {
      if (pending === start) pending = undefined;
      if (calling !== undefined || pending !== undefined) return;
      const next = queued;
      queued = undefined;
      if (
        next !== undefined &&
        startValid(next) &&
        matches(next, newestKeeperTarget(get().messages))
      )
        keep(next.messageId, { waitForSheet: next.waitForSheet });
    });
  };

  const runKeep = async (start: Start) => {
    if (deps === undefined) return;
    const { messageId } = start;
    if (start.waitForSheet !== undefined) await start.waitForSheet;
    if (pending !== start || !startValid(start) || deps.settings().model === null) return;
    if (deps.memory !== undefined) await ready(false);
    else follow(false);
    // A joined retry may attach its barrier while this reservation awaits notebook readiness.
    if (start.waitForSheet !== undefined) await start.waitForSheet;
    if (
      pending !== start ||
      !startValid(start) ||
      !matches(start, newestKeeperTarget(get().messages.slice(0, start.source.length)))
    )
      return;
    const state = get();
    const index = state.messages.findIndex((message) => message.id === messageId);
    const message = state.messages[index];
    if (!isAssistant(message)) return;
    const reply = shownReply(message);
    const { model, reasoning } = deps.settings();
    if (model === null) return;
    const { characterId, personaId } = host.chosen();
    const base = baseIndex(state, index, true);
    const turns = host.turns(base + 1, index + 1);
    if (turns.length === 0) return;
    const { corrections } = state.cast;
    const previous: CastRegister = {
      entries: [...known.values()].map((entry) => ({
        ...castIdentity(entry),
        state: emptyCastState(false),
      })),
    };
    const recovering = state.messages.slice(base + 1, index + 1).flatMap((message) => {
      const id = isAssistant(message) ? shownReply(message).id : undefined;
      const ids = id === undefined ? undefined : recovery.get(id);
      return id === undefined || ids === undefined ? [] : [{ id, ids }];
    });
    const candidates = new Set(recovering.flatMap(({ ids }) => ids));
    const sheeted = sheetedAt(state, base + 1, {
      entries: previous.entries.filter((entry) => candidates.has(entry.id)),
    });
    const recorded = withStateCorrections(sheeted, corrections);
    // The keeper reads every correction, so it never writes over one; removed entries stay in for
    // resolution and out of what it reads.
    const player = playerNow();
    const progress: Continuation =
      continuation !== undefined &&
      continuation.base === base &&
      continuation.source.length <= index + 1 &&
      contextValid(continuation)
        ? continuation
        : {
            source: state.messages.slice(0, index + 1),
            base,
            epoch: state.epoch,
            characterId,
            personaId,
            model,
            reasoning,
            player,
            sheet: state.cast.sheet,
            memoryEntries: state.cast.memory?.entries,
            memoryPlayer: state.cast.memory?.player,
            corrections,
            correctionVersion: state.cast.correctionVersion,
            chain: withAnchorCorrections(recorded, corrections),
            previous,
            retired: [],
            sheeted,
            recorded,
            recovering,
            offset: 0,
            limit: CAST_LIMITS.turns,
            multibatch: turns.length > CAST_LIMITS.turns,
            sent: new Set<string>(),
            affirmed: new Set<string>(),
            rewritten: new Set<string>(),
          };
    progress.source = state.messages.slice(0, index + 1);
    progress.multibatch ||= turns.length > progress.limit;
    continuation = progress;
    // Everyone the chat has known, as who they are, never how they stood: a name the base lacks
    // keeps its id, names and looks; the keeper describes her state from the turns it reads.
    const { epoch } = state;
    calling?.abort();
    const controller = new AbortController();
    calling = controller;
    running = start;
    const kind = message.greeting ? "seed" : "update";
    const call: CastCall = {
      id: crypto.randomUUID(),
      kind,
      replyId: reply.id,
      replyVersion: reply.castVersion ?? 0,
      correctionVersion: progress.correctionVersion,
    };
    patchCast({ activeCall: call, status: kind === "seed" ? "seeding" : "updating" });
    if (pending === start) pending = undefined;
    const request: CastUpdateRequest = {
      ...(characterId === null ? {} : { characterId }),
      ...(personaId === null ? {} : { personaId }),
      model,
      ...(reasoning === null ? {} : { reasoning }),
      mode: kind,
      ...(kind === "seed" && turns.length === 1 ? cardGreetingOf(reply, state.cast) : {}),
      sheetFingerprint: state.cast.sheet?.fingerprint ?? null,
      register: withoutRemoved(progress.chain, removedIds(corrections)),
      turns: [],
    };
    const own = () => get().epoch === epoch && get().cast.activeCall?.id === call.id;
    const source = state.messages.slice(0, index + 1);
    const valid = () =>
      !controller.signal.aborted &&
      deps.settings().model === model &&
      deps.settings().reasoning === reasoning &&
      host.chosen().characterId === characterId &&
      host.chosen().personaId === personaId &&
      playerNow() === player &&
      sourceValid(source) &&
      (!progress.multibatch || contextValid(progress));
    runningValid = valid;
    const ask = async (body: CastUpdateRequest) => {
      const tracker = boundedTracker(
        host.trackUsage?.("cast.update", model, start.generation),
        controller.signal,
        "cast_failed",
      );
      const outcome = await deps
        .update(body, controller.signal, tracker.onReceipt)
        .catch((): CastUpdateOutcome => ({ ok: false, reason: "unreachable" }));
      tracker.finish(outcome);
      return outcome;
    };
    try {
      // Only complete batches advance the private prefix. No target snapshot is visible until
      // every preceding turn is covered, including when a retry extends this unchanged source.
      let usage: CallUsage = {};
      const { sent, affirmed, rewritten } = progress;
      /** The hidden fields the owner ended before this run that no batch of it wrote again. */
      const endedBefore = (id: string) =>
        endedHidden(corrections[id]).filter((field) => !rewritten.has(`${id}:${field}`));
      while (progress.offset < turns.length) {
        // A single call may merge a correction or sheet, but shrinking it creates a dependent
        // chain. Recheck before every dispatch so that transition never pays for a stale batch.
        if (!own()) return;
        if (!valid()) {
          handoffContext();
          return;
        }
        const batch = turns.slice(progress.offset, progress.offset + progress.limit);
        // The keeper reads no hidden field the owner ended. The chain keeps it meanwhile, so an
        // answer that ends it, or an ending taken back while the call runs, is read as ever.
        const read = withoutEndedHidden(
          withoutRemoved(progress.chain, removedIds(get().cast.corrections)),
          endedBefore,
        );
        const cleared = clearedFields(read, corrections);
        const body = {
          ...request,
          register: read,
          ...(Object.keys(cleared).length === 0 ? {} : { cleared }),
          turns: batch,
        };
        const outcome = await ask(body);
        if (!own()) return;
        if (!valid()) {
          handoffContext();
          return;
        }
        if (!outcome.ok) {
          if (outcome.reason === "prompt_too_long" && batch.length > 1) {
            progress.limit = Math.ceil(batch.length / 2);
            progress.multibatch = true;
            continue;
          }
          failedStarts.set(start.replyId, {
            messageId: start.messageId,
            replyId: start.replyId,
            replyVersion: start.replyVersion,
            replyText: start.replyText,
          });
          patchCast((cast) => ({
            activeCall: null,
            status: "failed",
            failure: outcome.reason,
            failures: cast.failures + 1,
          }));
          return;
        }
        const { changes } = outcome.response;
        usage = outcome.response.usage;
        for (const entry of body.register.entries) sent.add(entry.id);
        const before = progress.chain;
        const applying = {
          player,
          newId: deps.newId,
          removed: removedIds(get().cast.corrections),
          // A sheet that landed mid-call may already own the id of a
          // person this answer introduces for the first time.
          previous:
            progress.sheet === get().cast.sheet
              ? progress.previous
              : {
                  entries: [...known.values()],
                },
          // Read now, as the corrections are: a sheet may land while a single call runs.
          sheet: get().cast.sheet?.entries ?? [],
          shown: batch.map((turn) => turn.scanText ?? turn.content),
          corrected: Object.fromEntries(
            [...new Set([...Object.keys(corrections), ...Object.keys(get().cast.corrections)])].map(
              (id) => [
                id,
                {
                  anchor: { ...corrections[id]?.anchor, ...get().cast.corrections[id]?.anchor },
                },
              ],
            ),
          ),
        };
        progress.chain = applyCastChanges(before, changes, applying);
        // Which ended hidden fields the answer wrote is the applicator's own word: the same
        // changes over the register the keeper read, where such a field is there afterwards
        // only if this batch set it. Never told by the value's words, which may be the very
        // ones the owner ended, nor by resolving the answer's names again.
        if (Object.keys(corrections).some((id) => endedBefore(id).length > 0)) {
          const written = applyCastChanges(withoutEndedHidden(before, endedBefore), changes, {
            ...applying,
            // Ids of entries this reading adds are never looked at.
            newId: () => crypto.randomUUID(),
          });
          for (const entry of written.entries) {
            for (const field of endedBefore(entry.id)) {
              if (entry.hidden?.[field] !== undefined) rewritten.add(`${entry.id}:${field}`);
            }
          }
        }
        // Whoever the batch retired for a newcomer stays known: a later batch of this run that
        // names them gives them their id and anchor back, as a later run does once this one commits.
        // They are kept as recorded, as a snapshot keeps its entries: the chain carries the owner's
        // anchor corrections, and only a removed entry leaves it corrected. Its corrected name
        // still finds it: `applyCastChanges` reads the corrections it is given as names too.
        const held = new Set(progress.chain.entries.map((entry) => entry.id));
        const gone = withoutAnchorCorrections(
          { entries: before.entries.filter((entry) => !held.has(entry.id)) },
          [progress.recorded, progress.previous],
          corrections,
        ).entries;
        if (gone.length > 0) {
          const ids = new Set(gone.map((entry) => entry.id));
          progress.retired.push(...gone);
          progress.previous = {
            entries: [
              ...progress.previous.entries.filter((entry) => !ids.has(entry.id)),
              ...gone.map((entry) => ({ ...castIdentity(entry), state: emptyCastState(false) })),
            ],
          };
        }
        for (const name of [...Object.keys(changes.cast), ...changes.absent]) {
          const entry = resolveCastEntry(progress.chain, name);
          if (entry !== undefined) affirmed.add(entry.id);
        }
        // A turn that names someone introduces her without the keeper's word: she is the chat's too.
        for (const entry of progress.chain.entries) {
          if (entry.introduced === true) affirmed.add(entry.id);
        }
        progress.offset += batch.length;
        progress.limit = CAST_LIMITS.turns;
      }
      failedStarts.delete(start.replyId);
      // A hidden field the owner ended before the call, and has not taken back since, leaves the
      // snapshot with the correction that yields to it, unless the keeper wrote it anew.
      const standing = get().cast.corrections;
      const register = withoutEndedHidden(
        withoutRevertedState(
          withoutAnchorCorrections(
            progress.chain,
            [progress.recorded, progress.previous],
            corrections,
          ),
          [progress.sheeted, progress.previous],
          corrections,
          standing,
        ),
        (id) =>
          sent.has(id)
            ? endedBefore(id).filter(
                (field) => standing[id]?.hidden?.[field] === corrections[id]?.hidden?.[field],
              )
            : [],
      );
      for (const id of affirmed) established.add(id);
      learn(register.entries.filter((entry) => established.has(entry.id)));
      const kept = new Set(register.entries.map((entry) => entry.id));
      learn(progress.retired.filter((entry) => established.has(entry.id) && !kept.has(entry.id)));
      for (const { id, ids } of progress.recovering) {
        if (recovery.get(id) === ids) recovery.delete(id);
      }
      const at = Date.now();
      if (continuation === progress) continuation = undefined;
      const seedOnly = [...seedIds.values()].filter(
        (id) =>
          !established.has(id) &&
          corrections[id] === undefined &&
          get().cast.corrections[id] === undefined,
      );
      patchCast((cast) => ({
        snapshots: {
          ...cast.snapshots,
          [call.replyId]: {
            register,
            replyVersion: call.replyVersion,
            correctionVersion: call.correctionVersion,
            seedOnly,
            usage,
            at,
          },
        },
        // State corrections and hidden endings the call read yield to its snapshot; later ones
        // stay, and so do those of entries its request did not carry (one a re-read reply
        // introduced, a removed one): the keeper never saw them, so they hold until a call that
        // did commits.
        corrections: Object.fromEntries(
          Object.entries(cast.corrections).flatMap(([id, correction]) => {
            if (!sent.has(id)) return [[id, correction]];
            const later = <T extends { version: number }>(fields: Record<string, T> = {}) =>
              Object.fromEntries(
                Object.entries(fields).filter(
                  ([, value]) => value.version > call.correctionVersion,
                ),
              );
            const state = later(correction.state) as StateCorrections;
            const hidden = later(correction.hidden) as HiddenCorrections;
            const { hidden: _hidden, ...rest } = correction;
            const next = {
              ...rest,
              state,
              ...(Object.keys(hidden).length === 0 ? {} : { hidden }),
            };
            return isEmpty(next) ? [] : [[id, next]];
          }),
        ),
        activeCall: null,
        status: "idle",
        failure: null,
        failures: 0,
        lastCall: { model, usage, at },
      }));
      host.changed();
    } finally {
      if (calling === controller) {
        calling = undefined;
        running = undefined;
        runningValid = undefined;
      }
    }
  };

  /**
   * A seed call over the greeting, while it is the newest complete reply, has
   * no snapshot and a sheet landed. Once a message was sent, only for a card's
   * greeting, which has a stored reading; any other is read with the reply.
   */
  const seedGreeting = () => {
    if (paused()) return;
    const { messages, cast } = get();
    const newest = newestKeeperTarget(messages);
    if (newest === undefined || !newest.greeting || (cast.sheet === null && cast.memory === null))
      return;
    const sent = messages.at(-1) !== newest;
    if (sent && cardGreetingOf(shownReply(newest), cast).greeting === undefined) return;
    if (deps?.memory !== undefined && (sheetLoading !== undefined || memoryLoading !== undefined))
      return;
    if (cast.activeCall !== null) {
      if (running === undefined || startValid(running)) return;
      cancelKeep();
    }
    const failed = failedStarts.get(shownReply(newest).id);
    if (failed !== undefined && matches(failed, newest)) return;
    if (covered(get(), newest)) return;
    void keep(newest.id);
  };

  /** Loads the character's sheet for this chat; when it lands for the same chat, it seeds. */
  const loadSheet = async (characterId: string) => {
    if (deps === undefined) return;
    const { epoch } = get();
    const changedCharacter =
      sheetFor !== undefined && (sheetFor.epoch !== epoch || sheetFor.characterId !== characterId);
    sheetFor?.controller.abort();
    const { model, reasoning, windowKnown } = deps.settings();
    // Nothing the server could read it with: the sheet waits, without a failure, until it can.
    if (model === null || !windowKnown) {
      sheetFor = undefined;
      patchCast({ ...(changedCharacter ? { sheet: null } : {}), sheetStatus: "waiting" });
      return;
    }
    const controller = new AbortController();
    sheetFor = { epoch, characterId, controller };
    patchCast({ ...(changedCharacter ? { sheet: null } : {}), sheetStatus: "loading" });
    /** No sheet this time: the next trigger, or Try again, asks again. */
    const failed = () => {
      sheetFor = undefined;
      patchCast({ sheetStatus: "failed" });
    };
    const tracker = boundedTracker(
      host.trackUsage?.("cast.sheet", model, null),
      controller.signal,
      "cast_failed",
    );
    const outcome = await deps
      .sheet(
        characterId,
        { model, ...(reasoning === null ? {} : { reasoning }) },
        controller.signal,
        tracker.onReceipt,
      )
      .catch((): CastSheetOutcome => ({ ok: false, reason: "unreachable" }));
    // An answer without a sheet counts as no call.
    tracker.finish(outcome, outcome.ok && outcome.sheet === null);
    // Cleared, another character, or another request since: it is not this chat's.
    if (
      sheetFor?.controller !== controller ||
      get().epoch !== epoch ||
      host.chosen().characterId !== characterId
    ) {
      return;
    }
    // A sheet read from the card as it was is not this chat's canon: none is acknowledged.
    if (!outcome.ok || !outcome.current) {
      failed();
      return;
    }
    const identities = new Map(known);
    if (continuation !== undefined && !continuation.multibatch) {
      for (const entry of continuation.chain.entries) identities.set(entry.id, entry);
    }
    for (const entry of baseBefore(get(), get().messages.length).entries)
      identities.set(entry.id, entry);
    const sheet =
      outcome.sheet === null
        ? null
        : {
            fingerprint: outcome.sheet.fingerprint,
            revision: outcome.sheet.revision,
            entries: bindSheetIds(outcome.sheet.entries, [...identities.values()]),
          };
    const prior = get().cast.sheet;
    const changed =
      prior?.fingerprint !== sheet?.fingerprint ||
      JSON.stringify(prior?.entries) !== JSON.stringify(sheet?.entries);
    const install = () =>
      patchCast({
        sheet: changed ? sheet : prior,
        sheetStatus: "idle",
      });
    if (changed && continuation?.multibatch) handoffContext(install);
    else install();
    const named = namedSheet(get().cast);
    if (changed && named !== null) {
      const register = sheetedAt(get(), get().messages.length);
      // withSheet copies exactly the entries it claims, retaining their chat ids.
      affirm(
        withSheet(named, register).entries.filter((entry, at) => entry !== register.entries[at]),
      );
    }
    host.changed();
    if (deps.memory === undefined) seedGreeting();
  };

  /**
   * The sheet follows the chat's character: asked for once per chat and
   * character (a chat start, or the character changed in a chat under way),
   * dropped without one. True when this chat's request for it is already made.
   */
  function follow(retryMemory = true): boolean {
    started = true;
    if (paused() || deps === undefined) return false;
    if (get().cast.player !== playerNow()) {
      patchCast({ player: playerNow() });
      host.changed();
    }
    const overlay = get().cast.memory;
    if (overlay !== null && overlay.player !== playerNow())
      replaceSeedOverlay({ ...overlay, player: playerNow() });
    followMemory(retryMemory);
    const { characterId } = host.chosen();
    if (characterId === null) {
      if (get().cast.memory !== null) {
        memoryFor = undefined;
        replaceSeedOverlay(null);
      }
      const { sheet, sheetStatus } = get().cast;
      if (sheetFor !== undefined || sheet !== null || sheetStatus !== "idle") {
        sheetFor?.controller.abort();
        sheetFor = undefined;
        patchCast({ sheet: null, sheetStatus: "idle" });
      }
      return false;
    }
    if (sheetFor?.epoch === get().epoch && sheetFor.characterId === characterId) return true;
    // Completion callbacks may seed card-only casting, but never retry their own failed sheet.
    if (!retryMemory && get().cast.sheetStatus === "failed") return false;
    const loading = loadSheet(characterId).finally(() => {
      if (sheetLoading === loading) sheetLoading = undefined;
    });
    sheetLoading = loading;
    if (deps.memory !== undefined) void loading.then(seedGreeting);
    return false;
  }

  const actions: CastSliceState = {
    cast: { ...EMPTY_CAST, frequency: frequency() },
    syncCastFrequency: () => {
      const next = frequency();
      const prior = get().cast.frequency;
      if (next === prior) return;
      patchCast({ frequency: next });
      if (next === "off") {
        cancelKeep(true);
        sheetFor?.controller.abort();
        sheetFor = undefined;
        sheetLoading = undefined;
        memoryFor = undefined;
        releaseMemory?.();
        releaseMemory = undefined;
        memoryLoading = undefined;
        if (get().cast.memory !== null) replaceSeedOverlay(null);
        patchCast({ sheet: null, sheetStatus: "idle" });
      } else if (prior === "off" && started) {
        if (follow()) seedGreeting();
      }
      host.changed();
    },
    receiveCastMemory: receiveMemory,
    expectCastUndo: (characterId, episodeId, before) => {
      undoing = { characterId, episodeId, before };
    },

    correctCast: (entryId, patch) => {
      // Within the register's bounds, so the next request stays valid; a blank name is refused.
      const clamped = clampCastCorrection(patch);
      if (clamped === null) return;
      const entry = sheetedAt(get(), get().messages.length).entries.find(
        (entry) => entry.id === entryId,
      );
      if (entry !== undefined) affirm([entry]);
      correct((cast) => {
        const version = cast.correctionVersion + 1;
        const old = cast.corrections[entryId] ?? NO_CORRECTION;
        const state: StateCorrections = { ...old.state };
        for (const [field, value] of Object.entries(clamped.state ?? {})) {
          Object.assign(state, { [field]: { value, version } });
        }
        return {
          corrections: withCorrection(cast.corrections, entryId, {
            ...old,
            anchor: { ...old.anchor, ...clamped.anchor },
            state,
          }),
          correctionVersion: version,
        };
      });
    },

    revertCast: (entryId, field) =>
      correct((cast) => {
        const old = cast.corrections[entryId];
        if (old === undefined) return {};
        const { [field as keyof CastAnchor]: _anchor, ...anchor } = old.anchor;
        const { [field as keyof CastState]: _state, ...state } = old.state;
        return {
          corrections: withCorrection(cast.corrections, entryId, { ...old, anchor, state }),
        };
      }),

    endCastHidden: (entryId, field) => {
      // Only what the register holds can end: nothing to do for a field already ended or gone.
      const entry = currentRegister(get()).entries.find((entry) => entry.id === entryId);
      if (entry?.hidden?.[field] === undefined) return;
      correct((cast) => {
        const version = cast.correctionVersion + 1;
        const old = cast.corrections[entryId] ?? NO_CORRECTION;
        return {
          corrections: withCorrection(cast.corrections, entryId, {
            ...old,
            hidden: { ...old.hidden, [field]: { version } },
          }),
          correctionVersion: version,
        };
      });
    },

    restoreCastHidden: (entryId, field) =>
      correct((cast) => {
        const old = cast.corrections[entryId];
        if (old?.hidden?.[field] === undefined) return {};
        const { hidden: { [field]: _ended, ...hidden } = {}, ...rest } = old;
        return {
          corrections: withCorrection(cast.corrections, entryId, {
            ...rest,
            ...(Object.keys(hidden).length === 0 ? {} : { hidden }),
          }),
        };
      }),

    removeCast: (entryId) => {
      // The owner's word on that person, as a correction is: she stays known to the chat, so the
      // removal holds once a newcomer has taken her place in a full register.
      const entry = sheetedAt(get(), get().messages.length).entries.find(
        (entry) => entry.id === entryId,
      );
      if (entry !== undefined) affirm([entry]);
      correct((cast) => ({
        corrections: withCorrection(cast.corrections, entryId, {
          ...(cast.corrections[entryId] ?? NO_CORRECTION),
          removed: true,
        }),
      }));
    },

    restoreCast: (entryId) =>
      correct((cast) => {
        const old = cast.corrections[entryId];
        if (old === undefined) return {};
        const { removed: _removed, ...rest } = old;
        return { corrections: withCorrection(cast.corrections, entryId, rest) };
      }),

    retryCast: () => {
      if (paused()) return;
      followMemory();
      const sheetFailed = get().cast.sheetStatus === "failed";
      const newest = newestKeeperTarget(get().messages);
      if (newest === undefined || !keeperTargetUncovered(get())) {
        if (sheetFailed) follow();
        return;
      }
      // Join existing authority, including a reserved sheet wait or queued newest target.
      // Reloading canon alone must not discard valid paid work or its completed prefix.
      const authorized = [queued, replacement, pending, running].find(
        (start) => start !== undefined && startValid(start) && matches(start, newest),
      );
      if (authorized !== undefined) {
        if (sheetFailed) reloadFor(authorized);
        if (runningValid?.() === false) handoffContext();
        return;
      }
      keep(newest.id, { reloadSheet: sheetFailed });
    },

    castModelReady: () => {
      if (get().cast.sheetStatus !== "waiting") return;
      // As a chat start does: the sheet is asked for, and the greeting seeds once it lands.
      if (follow()) seedGreeting();
    },
  };

  const cancelKeep = (preserveFailure = false) => {
    pending = undefined;
    replacement = undefined;
    queued = undefined;
    continuation = undefined;
    runningValid = undefined;
    calling?.abort();
    calling = undefined;
    running = undefined;
    patchCast((cast) => ({
      activeCall: null,
      status: preserveFailure && cast.status === "failed" ? "failed" : "idle",
    }));
  };

  /** Takes these replies' snapshots out, returning them (for a deletion's Undo). */
  const take = (replyIds: readonly string[], invalidate = false): CastTaken => {
    cancelKeep();
    const { snapshots } = get().cast;
    const held: CastTaken["recovery"] = {};
    for (const id of replyIds) {
      const snapshot = snapshots[id];
      if (invalidate) {
        if (snapshot !== undefined)
          recovery.set(
            id,
            snapshot.register.entries.map((entry) => entry.id),
          );
      } else {
        const ids = recovery.get(id);
        held[id] = ids;
        recovery.delete(id);
      }
    }
    const taken = Object.fromEntries(
      replyIds.flatMap((id) => {
        const snapshot = snapshots[id];
        return snapshot === undefined ? [] : [[id, snapshot]];
      }),
    );
    if (Object.keys(taken).length > 0) {
      patchCast((cast) => ({
        snapshots: Object.fromEntries(
          Object.entries(cast.snapshots).filter(([id]) => !(id in taken)),
        ),
      }));
    }
    return { snapshots: taken, recovery: held };
  };

  return {
    actions,
    /** In paired mode defer only a clean user/reply pair after a covered, non-greeting reply.
     * No snapshot is recorded for it, so the next call also reads the deferred turns. */
    replied: (messageId: string, ordinary = false) => {
      const { messages, cast } = get();
      if (
        ordinary &&
        cast.frequency === "paired" &&
        cast.status === "idle" &&
        !pending &&
        !running &&
        !queued &&
        !replacement &&
        !continuation
      ) {
        const previous = messages.at(-3);
        if (
          isAssistant(previous) &&
          !previous.greeting &&
          messages.at(-2)?.role === "user" &&
          messages.at(-1)?.id === messageId &&
          covered(get(), previous) &&
          cast.snapshots[shownReply(previous).id]?.correctionVersion === cast.correctionVersion
        )
          return;
      }
      keep(messageId);
    },
    seedGreeting,
    /**
     * Once no keeper call is under way or about to start, or nothing when none
     * is: what a memory that ends the chat waits for, so the last reply's
     * discoveries go with it. It starts none, so a reply left for the next
     * pair stays unread.
     */
    settled: (): Promise<void> | undefined => {
      const busy = () =>
        pending !== undefined || running !== undefined || replacement !== undefined;
      return busy()
        ? (async () => {
            while (busy()) await work;
          })()
        : undefined;
    },
    /**
     * A chat's greeting was set: the character's sheet is asked for once per
     * chat and character; a refill of the same chat's greeting seeds again.
     */
    started: () => {
      if (follow()) seedGreeting();
    },
    follow,
    ready,
    take,
    /** A changed source invalidates every dependent branch, retaining only shown identities. */
    invalidateFrom: (index: number, deleting = false): CastTaken => {
      const messages = get().messages.slice(index);
      const taken = take(
        messages.flatMap((message) =>
          isAssistant(message) ? message.replies.map((reply) => reply.id) : [],
        ),
      );
      for (const [at, message] of messages.entries()) {
        if (!isAssistant(message) || (deleting && at === 0)) continue;
        const id = shownReply(message).id;
        const snapshot = taken.snapshots[id];
        const ids = snapshot?.register.entries.map((entry) => entry.id) ?? taken.recovery[id];
        if (ids !== undefined) recovery.set(id, ids);
      }
      return taken;
    },
    /** Puts snapshots back (Undo of a deletion). */
    restore: (taken: CastTaken | undefined) => {
      cancelKeep();
      if (taken === undefined) return;
      for (const [id, ids] of Object.entries(taken.recovery)) {
        if (ids === undefined) recovery.delete(id);
        else recovery.set(id, ids);
      }
      const { snapshots } = taken;
      // Undo restores chat identities, while seed-only people come from today's overlay.
      const seedOnly = new Set([...seedIds.values()].filter((id) => !established.has(id)));
      const restored = Object.fromEntries(
        Object.entries(snapshots).map(([id, snapshot]) => [
          id,
          {
            ...snapshot,
            register: {
              entries: snapshot.register.entries.filter((entry) => !seedOnly.has(entry.id)),
            },
          },
        ]),
      );
      // A retry can finish while a turn is deleted. Restore absence too
      // for every affected reply that previously lacked a snapshot.
      patchCast((cast) => {
        const snapshots = { ...cast.snapshots };
        for (const id of Object.keys(taken.recovery)) delete snapshots[id];
        return { snapshots: { ...snapshots, ...restored } };
      });
    },
    /** Clear: the call and the sheet wait end, and the chat's identities go; the store empties `cast`. */
    reset: () => {
      started = false;
      known.clear();
      recovery.clear();
      established.clear();
      seedIds.clear();
      failedStarts.clear();
      memoryFor = undefined;
      releaseMemory?.();
      releaseMemory = undefined;
      memoryLoading = undefined;
      sheetLoading = undefined;
      pending = undefined;
      replacement = undefined;
      queued = undefined;
      continuation = undefined;
      runningValid = undefined;
      calling?.abort();
      calling = undefined;
      running = undefined;
      sheetFor?.controller.abort();
      sheetFor = undefined;
    },
  };
}
