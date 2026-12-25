import {
  type CallPurpose,
  type ChatMemoryState,
  type ChatTurn,
  eventsAfterFold,
  type ForgetEpisodeResponse,
  lorebookStateAfterFold,
  MAX_CHAT_BODY_BYTES,
  MAX_CHAT_TURNS,
  MEMORY_LIMITS,
  memoryModelOf,
  type RememberRequest,
  utf8Bytes,
} from "@ephemera/core";
import type { StoreApi } from "zustand/vanilla";
import type { RememberOutcome } from "../memory/queries.ts";
import { memoryContextAt } from "./cast-slice.ts";
import {
  ENDING_LEAST,
  editHolds,
  latestMemory,
  NO_MEMORY,
  partEnd,
  rememberedEnd,
  spanSize,
  spanToRemember,
  TRANSIENT_FAILURES,
  undoOf,
} from "./memory-span.ts";
import { isUser, sentMessages, shownTurns } from "./messages.ts";
import { continuesStory } from "./shown-reply.ts";
import type {
  ChatMemory,
  ChatState,
  HeldSpan,
  MemoryDeps,
  RememberRun,
  Selection,
} from "./store.ts";
import { boundedTracker, type UsageHandle } from "./usage.ts";

/*
 * The chat's memory (PRINCIPLES.md 1): the calls that remember a span of the
 * chat and forget a memory, the remembered spans requests still send, and
 * the fold that leaves the oldest of them out once a request no longer fits.
 * Which turns are held or folded is chat content, in tab memory only; the
 * server keeps what the memories say. A Clear or a reset aborts the call on
 * its way, and an answer for an older epoch is dropped.
 */

/** What the chat store lends the slice. */
interface MemoryHost {
  /** What the saved settings choose now. */
  selection: () => Selection;
  /** The store's subscription, to wait for a change of the chat. */
  subscribe: StoreApi<ChatState>["subscribe"];
  trackUsage: (
    purpose: CallPurpose,
    model: string,
    generation: string | null,
    id?: string,
  ) => UsageHandle;
  /** Resolves once the cast keeper has read what it was asked to; nothing while it is idle. */
  castSettled: () => Promise<void> | undefined;
  /** The album pictures of the turns from `from` to before `to`, by their ids there. */
  paintedPictures: (from: number, to: number) => string[];
  /** A memory took `pictures` with it; the others of its turns are filed under it now. */
  picturesFiled: (memoryId: string, pictures: readonly string[]) => void;
}

type MemoryActions = Pick<
  ChatState,
  | "rememberNow"
  | "rememberEnding"
  | "forgetLatest"
  | "episodeGone"
  | "memoriesGone"
  | "memoryReset"
  | "showFolded"
>;

export function createMemorySlice(
  set: StoreApi<ChatState>["setState"],
  get: StoreApi<ChatState>["getState"],
  deps: MemoryDeps | undefined,
  host: MemoryHost,
) {
  const { selection } = host;
  /** The memory call running, apart from generations: Stop leaves it, Clear aborts it. */
  let remembering: AbortController | undefined;
  /** That call's run until the chat took its answer: remembering the ending waits for it. */
  let rememberRun: Promise<RememberRun> | undefined;
  /** The Forget running, by a token only it holds; nothing is remembered meanwhile. */
  let forgetting: object | null = null;
  /** That Forget's call until it answered: remembering the ending waits for it. */
  let forgetRun: Promise<unknown> | undefined;
  /**
   * The last automatic memory call was held by an open edit in its span: once
   * that edit closes or another opens, it is asked for again.
   */
  let heldForEdit = false;
  let heldMemoryGeneration: string | null = null;

  /** Resolves once `done` holds, checked now and on every change of the state. */
  const until = (done: () => boolean) =>
    new Promise<void>((resolve) => {
      if (done()) return resolve();
      const stop = host.subscribe(() => {
        if (!done()) return;
        stop();
        resolve();
      });
    });

  /** Memory is on for the character a request goes with. */
  const memoryOn = (characterId: string | null): characterId is string =>
    characterId !== null && deps?.enabled(characterId) === true;

  /** The history turns a held span covers, as a request sends them. */
  const spanTurns = (span: HeldSpan) =>
    sentMessages(get().messages.slice(span.from, span.to)).length;

  /**
   * The memory a request carries while memory is on, nothing otherwise:
   * this chat's folded episodes, how many turns they fold, and the held
   * spans whose turns lead the request's history.
   */
  const recapFor = (chosen: Selection): ChatMemoryState | null => {
    if (!memoryOn(chosen.characterId)) return null;
    const { messages, memory } = get();
    const { recap, held } = memory;
    const folded = sentMessages(messages.slice(0, memory.horizon));
    return {
      recap,
      folded: folded.length,
      // Sent even at zero: it tells the server this tab carries timing inside folded turns.
      foldedUsers: folded.filter(isUser).length,
      held: held.map((span) => ({ id: span.id, turns: spanTurns(span) })),
      continued: continuesStory(messages),
    };
  };

  /**
   * The history turns between two horizons, oldest first, by role, and their
   * count: positive when `to` folds more, negative when it unfolds.
   */
  const crossed = (from: number, to: number) => {
    const { messages } = get();
    const roles = sentMessages(messages.slice(Math.min(from, to), Math.max(from, to))).map(
      (message) => message.role,
    );
    return { count: from <= to ? roles.length : -roles.length, roles };
  };

  /**
   * Moves the horizon to `to`, with the rest of `memory`: the timed lorebook
   * state and the events state move with the history, as deleting (or
   * putting back) the turns would; an Undo saved before is no longer
   * right, and an edit of a message now read-only closes.
   */
  const moveHorizon = (to: number, memory: Partial<ChatMemory>) => {
    const { count, roles } = crossed(get().memory.horizon, to);
    set((state) => {
      const next = { ...state.memory, ...memory, horizon: to };
      const editing =
        state.editing === null
          ? null
          : state.messages.findIndex((message) => message.id === state.editing?.id);
      return {
        memory: next,
        lorebookState: lorebookStateAfterFold(state.lorebookState, count),
        eventsState: eventsAfterFold(state.eventsState, count, roles),
        ...(count !== 0 && state.deleted?.kind === "messages" ? { deleted: null } : {}),
        ...(editing !== null && editing < to ? { editing: null } : {}),
      };
    });
  };

  /**
   * Folds the oldest `count` held spans: the horizon moves to where the
   * last of them ends and their memories join the recap, the newest of
   * them now the latest folded one.
   */
  const applyFold = (count: number) => {
    const { held, recap } = get().memory;
    const folding = held.slice(0, count);
    const last = folding.at(-1);
    if (last === undefined) return;
    moveHorizon(last.to, {
      held: held.slice(count),
      recap: [...recap, ...folding.map((span) => span.id)],
      foldedLatest: {
        id: last.id,
        title: last.title,
        from: last.from,
        ...(last.undo === undefined ? {} : { undo: last.undo }),
      },
    });
  };

  /**
   * The request `build` makes, within the server's bounds: while it would
   * carry more turns than `MAX_CHAT_TURNS` or more bytes than
   * `MAX_CHAT_BODY_BYTES`, or the chat holds more than
   * `MEMORY_LIMITS.held` memories, the oldest held span folds here, as the
   * server would fold it, and the request is built again. Without a held
   * memory it goes as it is, for the server to refuse.
   */
  const withinLimits = <T extends { messages: ChatTurn[] }>(build: () => T): T => {
    for (;;) {
      const request = build();
      const { held } = get().memory;
      if (held.length === 0) return request;
      const fits =
        held.length <= MEMORY_LIMITS.held &&
        request.messages.length <= MAX_CHAT_TURNS &&
        utf8Bytes(JSON.stringify(request)) <= MAX_CHAT_BODY_BYTES;
      if (fits) return request;
      applyFold(1);
    }
  };

  /**
   * One memory call over the unremembered turns but the newest `keep`
   * (Settings' `keepTurns` by default), at least `least` turns: `force`
   * (Remember now, the ending) whatever their size, otherwise once they
   * reach the span; of a backlog, its oldest part (`partEnd`). A call whose
   * answer was lost goes again with its attempt and span. An open edit in
   * the span holds the call before anything locks or goes out. On success
   * for this chat the span is held: its turns are still sent until a
   * request folds them.
   */
  const rememberSpan = async (
    force: boolean,
    keep?: number,
    least = 2,
    generation: string | null = null,
    until = Number.POSITIVE_INFINITY,
  ): Promise<RememberRun> => {
    const nothing: RememberRun = { status: "none" };
    // An automatic call is held only by the edit open when it was last asked for.
    if (!force) {
      heldForEdit = false;
      heldMemoryGeneration = null;
    }
    const memoryDeps = deps;
    const chosen = selection();
    const { characterId, personaId } = chosen;
    if (memoryDeps === undefined || !memoryOn(characterId)) {
      return { status: "failed", reason: "memory_off" };
    }
    let { memory } = get();
    const { messages, epoch } = get();
    if (forgetting !== null || memory.status === "remembering") return { status: "busy" };
    // A lost answer's attempt holds only while its turns are all there.
    const stale = memory.pending;
    if (
      stale !== null &&
      (rememberedEnd(memory) !== stale.from || stale.boundary > messages.length)
    ) {
      memory = { ...memory, status: "idle", boundary: null, pending: null };
      set({ memory });
    }
    // A lost answer and a transient refusal are asked for again with the next reply; another refusal waits for Try again.
    if (
      !force &&
      memory.status === "failed" &&
      memory.pending === null &&
      (memory.failure === null || !TRANSIENT_FAILURES.has(memory.failure))
    )
      return nothing;
    const settings = memoryDeps.settings();
    const model = memoryModelOf({ memoryModel: settings.memoryModel, model: chosen.model });
    if (model === null) return { status: "failed", reason: "no_model" };
    const span = spanToRemember({ memory, messages }, keep ?? settings.keepTurns);
    const { from, again } = span;
    // A manual run over several parts ends where it was asked to: later turns are not its.
    const to = again === null ? Math.min(span.to, until) : span.to;
    if (to <= from) return nothing;
    // A lost attempt goes again over its own span, one turn if an ending's was.
    if (shownTurns(messages.slice(from, to)).length < (again === null ? least : 1)) return nothing;
    const eligible = spanSize(messages.slice(from, to));
    if (!force && again === null && eligible < Math.max(settings.spanTokens, memory.retryAt))
      return nothing;
    const boundary =
      again === null
        ? partEnd(messages, { from, to }, settings.spanTokens * MEMORY_LIMITS.spanParts, least)
        : to;
    // The span would go as it was and lock the edit's message: an automatic call is asked for
    // again once that edit closes (saved, cancelled, deleted or ended) or another opens.
    if (editHolds(get(), { from, to: boundary })) {
      if (!force) {
        heldForEdit = true;
        heldMemoryGeneration = generation;
      }
      return { status: "editing" };
    }
    const ask = (from: number, boundary: number, shrinks: boolean) =>
      callMemory(
        memoryDeps,
        get().memory,
        { characterId, personaId, model, settings },
        {
          epoch,
          from,
          boundary,
          attempt: again?.attempt ?? crypto.randomUUID(),
          generation,
          // The next automatic call waits for some more turns than these, should this one be refused.
          retryAt: eligible + Math.round(settings.spanTokens / 4),
          shrinks,
        },
      );
    /** Where half of a part ends, `least` turns at least; its own end when it can go no shorter. */
    const shorter = (start: number, end: number) =>
      again === null
        ? partEnd(
            messages,
            { from: start, to: end },
            Math.floor(spanSize(messages.slice(start, end)) / 2),
            least,
          )
        : end;
    /** The part, and while the memory model's window is too small for it, half of it, down to `least` turns. */
    const askWithin = async (): Promise<RememberRun> => {
      let start = from;
      let end = boundary;
      for (;;) {
        const run = await ask(start, end, end > shorter(start, end));
        if (run.status !== "too_long") return run;
        // A memory deleted before it meanwhile freed its turns: the shorter part starts with them.
        start = get().memory.pending?.from ?? start;
        end = shorter(start, end);
      }
    };
    const run = askWithin();
    rememberRun = run;
    void run.finally(() => {
      if (rememberRun === run) rememberRun = undefined;
    });
    return run;
  };

  /**
   * The memory call `rememberSpan` decided on, its answer taken for this
   * chat; `too_long`, saying nothing in the chat, when the memory model's
   * window cannot take its turns and fewer can go (`shrinks`).
   */
  const callMemory = async (
    memoryDeps: MemoryDeps,
    memory: ChatMemory,
    chosen: {
      characterId: string;
      personaId: string | null;
      model: string;
      settings: ReturnType<MemoryDeps["settings"]>;
    },
    call: {
      epoch: number;
      from: number;
      boundary: number;
      attempt: string;
      generation: string | null;
      retryAt: number;
      shrinks: boolean;
    },
  ): Promise<RememberRun | { status: "too_long" }> => {
    const { characterId, personaId, model, settings } = chosen;
    const { epoch, from, boundary, attempt } = call;
    const turns = shownTurns(get().messages.slice(from, boundary));
    // What the notebook says as the call goes out: a memory read back after a restart comes
    // without what it replaced, and this tells it (`undoOf`). A retry keeps the first one's.
    const known = memory.pending?.attempt === attempt ? memory.pending.known : undefined;
    const pending = { attempt, boundary, from, known: known ?? memoryDeps.state?.(characterId) };
    const controller = new AbortController();
    remembering = controller;
    set({
      memory: {
        ...memory,
        status: "remembering",
        boundary,
        pending,
      },
    });
    const castContext = memoryContextAt(get(), boundary);
    const pictures = host.paintedPictures(from, boundary);
    const request: RememberRequest = {
      characterId,
      ...(personaId === null ? {} : { personaId }),
      model,
      ...(settings.reasoning === null ? {} : { reasoning: settings.reasoning }),
      turns,
      ...(castContext === undefined ? {} : { castContext }),
      episodes: memory.recap,
      held: memory.held.map((span) => span.id),
      ...(pictures.length === 0 ? {} : { pictures }),
      attempt,
    };
    let outcome: RememberOutcome;
    const tracker = boundedTracker(
      host.trackUsage("memory.remember", model, call.generation, attempt),
      controller.signal,
      "memory_failed",
    );
    try {
      outcome = await memoryDeps.remember(request, controller.signal, tracker.onReceipt);
    } catch {
      outcome = { ok: false, reason: "unreachable", lost: true };
    }
    tracker.finish(outcome);
    if (remembering === controller) remembering = undefined;
    // Cleared, reset or another character meanwhile: the server's write stands, this chat moves on.
    if (controller.signal.aborted || get().epoch !== epoch) return { status: "cancelled" };
    // The memory before it may be gone meanwhile: its turns joined this span (`episodeGone`).
    const start = get().memory.pending?.from ?? from;
    if (!outcome.ok) {
      if (call.shrinks && outcome.reason === "prompt_too_long") return { status: "too_long" };
      set((state) => ({
        memory: {
          ...state.memory,
          status: "failed",
          failure: outcome.reason,
          retryAt: outcome.lost ? state.memory.retryAt : call.retryAt,
          pending: outcome.lost ? { ...pending, from: start } : null,
        },
      }));
      if (outcome.reason === "memory_off") memoryDeps.changed?.(characterId);
      return { status: "failed", reason: outcome.reason };
    }
    const { episode, recap, notebook } = outcome.response;
    const undo = undoOf(outcome.response, pending.known);
    // No edit is open in the span: none was when the call went out (`editHolds`), and the span
    // has been read-only since.
    set((state) => ({
      memory: {
        ...state.memory,
        held: [
          ...state.memory.held,
          {
            id: episode.id,
            title: episode.title,
            from: start,
            to: boundary,
            ...(undo === undefined ? {} : { undo }),
          },
        ],
        // The answer's recap is the one the call sent, as the server has it now; memories a
        // request folded meanwhile were held then, newer than all of it, so they follow it.
        recap: [
          ...recap,
          ...state.memory.recap.filter((id) => !memory.recap.includes(id) && !recap.includes(id)),
        ],
        boundary: null,
        status: "idle",
        retryAt: 0,
        pending: null,
      },
    }));
    host.picturesFiled(episode.id, pictures);
    get().schedulePreview();
    memoryDeps.changed?.(characterId, notebook, episode);
    return { status: "written", episodeId: episode.id };
  };

  /**
   * The automatic call an edit held is asked for again, unless a reply is
   * streaming: once it settles, it asks.
   */
  const releaseHeld = () => {
    if (!heldForEdit || get().generating) return;
    void rememberSpan(false, undefined, 2, heldMemoryGeneration);
  };

  const actions: MemoryActions = {
    rememberNow: async () => {
      // All there is now, a single turn included: a backlog goes part by part, and turns sent
      // meanwhile stay out.
      const { from, to } = spanToRemember(get(), deps?.settings().keepTurns ?? 0);
      const chosen = new Set(
        get()
          .messages.slice(from, to)
          .map((message) => message.id),
      );
      // Turns may be deleted between two parts: the last one left of those it was asked for
      // says where it ends.
      const until = () => get().messages.findLastIndex(({ id }) => chosen.has(id)) + 1;
      let run = await rememberSpan(true, undefined, 1, null, until());
      while (run.status === "written" && rememberedEnd(get().memory) < until())
        run = await rememberSpan(true, undefined, 1, null, until());
    },

    rememberEnding: async () => {
      const { epoch } = get();
      const moved = () => get().epoch !== epoch;
      let episodeId: string | null = null;
      for (;;) {
        // An open edit among the ending's turns holds it whole, before anything is written or
        // waited for: the chat stays as it is until the edit is saved or cancelled.
        const state = get();
        if (editHolds(state, { from: rememberedEnd(state.memory), to: state.messages.length })) {
          return { status: "editing" };
        }
        // A reply still streaming settles first, whole; then a memory call or a Forget under
        // way answers. Each may start the next (a settled reply starts a call), so all of
        // them are checked again after any wait.
        if (get().generating) {
          await until(() => !get().generating || moved());
        } else if (rememberRun !== undefined) {
          // It may be all the ending needed: a retry of a lost answer covers every turn.
          const under = await rememberRun;
          if (under.status === "written") episodeId = under.episodeId;
        } else if (forgetRun !== undefined) {
          await forgetRun;
        }
        if (moved()) return { status: "cancelled" };
        if (get().generating || rememberRun !== undefined || forgetRun !== undefined) continue;
        // The keeper may still be reading the last reply: what the player learned in it is
        // remembered only from the cast.
        const reading = host.castSettled();
        if (reading !== undefined) {
          await reading;
          // The chat may have moved on, or taken an edit, meanwhile.
          if (moved()) return { status: "cancelled" };
          continue;
        }
        // Newest turns included, and a single one is enough: nothing of the ending is left out.
        const run = await rememberSpan(true, 0, ENDING_LEAST);
        switch (run.status) {
          case "written":
            // A lost answer's span, or a backlog's part, may have been all it took: the rest goes next.
            episodeId = run.episodeId;
            continue;
          case "busy":
            continue;
          case "none":
            return { status: "done", episodeId };
          case "editing":
            return { status: "editing" };
          case "cancelled":
            return { status: "cancelled" };
          case "failed":
            // A lost answer keeps its span read-only, with its attempt, for the next call.
            return { status: "failed", reason: run.reason };
        }
      }
    },

    forgetLatest: async (id) => {
      const memoryDeps = deps;
      const { epoch, memory } = get();
      const latest = latestMemory(memory);
      const end = rememberedEnd(memory);
      // A memory being written, or one whose answer was lost, starts where the latest ends.
      if (memoryDeps === undefined || latest === null || memory.pending !== null) return false;
      // The latest one may be another by now: only the one the owner confirmed goes.
      if (latest.id !== id || forgetting !== null) return false;
      const token = {};
      forgetting = token;
      let forgot: ForgetEpisodeResponse | null;
      const call = memoryDeps.forget(latest.id, latest.undo);
      forgetRun = call;
      try {
        forgot = await call;
      } catch {
        forgot = null;
      } finally {
        if (forgetting === token) forgetting = null;
        if (forgetRun === call) forgetRun = undefined;
      }
      // Only for the chat, the memory and the remembered turns it was asked for. A request
      // folding it meanwhile leaves both as they were: it unfolds instead of being freed.
      const now = get();
      if (forgot === null) return false;
      if (now.epoch !== epoch) return true;
      if (latestMemory(now.memory)?.id !== latest.id || rememberedEnd(now.memory) !== end)
        return true;
      get().episodeGone(latest.id);
      const { characterId } = selection();
      if (characterId !== null) memoryDeps.changed?.(characterId);
      return true;
    },

    episodeGone: (id) => {
      const { memory } = get();
      const { held, foldedLatest } = memory;
      const at = held.findIndex((span) => span.id === id);
      const recap = memory.recap.filter((other) => other !== id);
      // The remembered end moves back. A memory under way or unconfirmed may be written already,
      // so its attempt stays, and the turns before it join its span as they would a held one's.
      const joined = (from: number): Partial<ChatMemory> =>
        memory.pending === null ? {} : { pending: { ...memory.pending, from } };
      if (at !== -1 && at === held.length - 1) {
        // The latest memory, held: its turns are no longer remembered, and the next memory
        // call takes them again.
        const from = held[at]?.from ?? memory.horizon;
        set({ memory: { ...memory, held: held.slice(0, -1), ...joined(from) } });
      } else if (at !== -1) {
        // An older held one: its turns join the next held span, so nothing is remembered
        // twice, and the story goes without that memory, as without a deleted folded one.
        const next = held[at + 1];
        if (next === undefined) return;
        set({
          memory: {
            ...memory,
            held: held.toSpliced(at, 2, { ...next, from: held[at]?.from ?? next.from }),
          },
        });
      } else if (foldedLatest?.id === id && held.length === 0) {
        // The latest memory, folded: the horizon moves back and its turns unfold.
        moveHorizon(foldedLatest.from, {
          recap,
          foldedLatest: null,
          ...joined(foldedLatest.from),
        });
      } else if (memory.recap.includes(id) || foldedLatest?.id === id) {
        // An older folded episode leaves the recap; the horizon stays, and so does a pending
        // attempt. Behind held memories, the newest folded one is no longer Forget's to unfold.
        set({
          memory: {
            ...memory,
            recap,
            ...(foldedLatest?.id === id ? { foldedLatest: null } : {}),
          },
        });
      } else {
        return;
      }
      get().schedulePreview();
    },

    memoriesGone: () => {
      const { pending, status, failure, boundary } = get().memory;
      if (pending === null) return get().memoryReset();
      // The one under way or unconfirmed may be written: it answers for all the turns before it.
      moveHorizon(0, {
        ...NO_MEMORY,
        status,
        failure,
        boundary,
        pending: { ...pending, from: 0 },
      });
      get().schedulePreview();
    },

    memoryReset: () => {
      remembering?.abort();
      remembering = undefined;
      forgetting = null;
      const { horizon, held, boundary, recap, foldedLatest, status, pending } = get().memory;
      const empty =
        horizon === 0 &&
        held.length === 0 &&
        boundary === null &&
        recap.length === 0 &&
        foldedLatest === null &&
        pending === null;
      if (empty && status === "idle") return;
      moveHorizon(0, NO_MEMORY);
      get().schedulePreview();
    },

    showFolded: (shown) => set((state) => ({ memory: { ...state.memory, shown } })),
  };

  return {
    actions,
    recapFor,
    withinLimits,
    applyFold,
    crossed,
    rememberSpan,
    releaseHeld,
    /** The last automatic memory call is held by an open edit in its span. */
    heldForEdit: () => heldForEdit,
    /** Clear: the call and the Forget on their way end; the store empties `memory`. */
    reset: () => {
      // A memory call of the old chat is aborted; the server's write, if any, stands.
      remembering?.abort();
      remembering = undefined;
      forgetting = null;
      heldForEdit = false;
      heldMemoryGeneration = null;
    },
  };
}
