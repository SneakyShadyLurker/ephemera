import { createHash } from "node:crypto";
import {
  applyMemoryAnswer,
  bookStory,
  type CallAccounting,
  chapterAnswerSchema,
  chapterCorrection,
  chapterInstructions,
  chapterMessage,
  chapterOutputSchema,
  chapterRoom,
  type characterMemorySchema,
  clampChapterOutput,
  clampMemoryAnswer,
  clampOpeningAnswer,
  episodePatchRequestSchema,
  fitChapterMembers,
  fitMemoryCast,
  forgetEpisodeRequestSchema,
  MAX_CHAT_BODY_BYTES,
  MEMORY_LIMITS,
  type MemoryRefusal,
  type MemoryState,
  type MemoryText,
  memberTurns,
  memoryAnswerSchema,
  memoryCanon,
  memoryIsOn,
  memoryStateOf,
  memoryStatePatchRequestSchema,
  NO_PERSONA_NAME,
  notebookHasContent,
  notebookRoom,
  type OpeningRefusal,
  type OpeningRequest,
  type OpeningResponse,
  openingAnswerSchema,
  openingInstructions,
  openingMessage,
  openingRequestSchema,
  previousEpisodes,
  RECAP_IDS,
  type RememberRequest,
  type RememberResponse,
  rebasedAnswer,
  recapAfter,
  recapBudget,
  reconcileRecap,
  rememberInstructions,
  rememberMessage,
  rememberRequestSchema,
  rollupDue,
  type SpeakerNames,
  type StoredEpisode,
  settledCastEdits,
  storyBefore,
  summaryWords,
  transcriptLines,
  unnamedAnswer,
  unnamedCast,
  userNameForms,
  withoutUndefined,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import type { z } from "zod";
import { filePictures } from "./album.ts";
import { boundedBody, requestLifetime, untilAborted } from "./lifetime.ts";
import { errorClass, type Logger } from "./log.ts";
import {
  type ObjectCallTarget,
  objectCaller,
  objectCallTarget,
  roomFor,
  withinMacros,
} from "./object-call.ts";
import type { UserInstance } from "./persistence/store.ts";
import { chosenPersona } from "./personas.ts";
import {
  answerUpdate,
  COMMON_REFUSAL_STATUSES,
  idParam,
  invalid,
  jsonLimit,
  MAX_JSON_BYTES,
  notFound,
  type RefusalStatuses,
  refusedBeforeCall,
  removed,
  requestTimeout,
} from "./routes.ts";
import { type StreamContext, streamedJson, streamSignal } from "./streams.ts";
import { countText } from "./tokens.ts";
import { type ModelRouteDeps, refusalBody } from "./upstream.ts";
import { callRecorder, emptyAccounting } from "./usage.ts";
import { perUserMap, type UserEnv } from "./user.ts";

/*
 * A character's memory (PRINCIPLES.md 1): the notebook and episodes are
 * character data, read and edited here. The span a memory call reads, its
 * transcript and the model's raw answer are chat content: they live in this
 * request's memory only and are never written, kept or logged. Only the
 * validated memory (title, summary, cues, notebook) is written. An opening
 * call writes nothing: its answer goes back to the owner, whose field saves it.
 */

/** Answers kept per instance for repeated attempts: a retry after a lost answer gets the same memory. */
export const KEPT_ATTEMPTS = 16;

/** Why a remember request got no memory: a refusal its body names, or the request ended. */
type Refusal = MemoryRefusal | "aborted";

/** A refusal, with a busy provider's wait when it said. */
type Refused = { ok: false; error: Refusal; retryAfterS?: number };

/** Why an opening request got no opening: a refusal its body names, or the request ended. */
type OpeningRefused = {
  ok: false;
  error: OpeningRefusal | "aborted";
  retryAfterS?: number;
  accounting?: CallAccounting;
};

/**
 * What an attempt keeps: the memory it wrote and the chapter, character data
 * only, with the character. The chat's recap is built for each answer from
 * that request's own episodes, so no chat's ids outlive their request.
 */
interface Written {
  characterId: string;
  episode: StoredEpisode;
  notebook: MemoryState;
  /** What its edits replaced; unknown once the kept answer is gone (`writtenBy`). */
  before?: MemoryText;
  chapter?: StoredEpisode;
  /** The chapter merged the book's story before the chat, so it is not the chat's. */
  book?: true;
}

type Outcome = ({ ok: true; written: Written } | Refused) & { accounting?: CallAccounting };

/** An attempt's answer, and while its call runs, the requests waiting on it. */
interface Attempt {
  outcome: Promise<Outcome>;
  settled: boolean;
  waiting: number;
  /** Ends the call once no request waits on it any more. */
  call: AbortController;
}

/** Answers kept by attempt id, per instance; they live and die with it. */
const attemptsOf = perUserMap<Attempt>();

/**
 * Counts the request `signal` ends with as waiting on the attempt's call. A
 * request that ends (its deadline, or its client gone) stops waiting; the
 * call ends only once none waits, so a repeat is not cut off with the
 * request that started it.
 */
function waitOn(entry: Attempt, signal: AbortSignal) {
  if (entry.settled) return;
  entry.waiting += 1;
  const gone = () => {
    entry.waiting -= 1;
    if (entry.waiting === 0 && !entry.settled) entry.call.abort();
  };
  if (signal.aborted) return gone();
  signal.addEventListener("abort", gone, { once: true });
  void entry.outcome.then(() => signal.removeEventListener("abort", gone));
}

/**
 * The outcome of an attempt: the one already running or kept, or `run`'s,
 * which runs until no request waits on it. A refused attempt is dropped once
 * it settles, so a retry calls again; at most `KEPT_ATTEMPTS` settled ones
 * are kept, the oldest evicted first, and a running one is never evicted.
 */
function attemptOnce(
  user: UserInstance,
  attempt: string,
  run: (signal: AbortSignal) => Promise<Outcome>,
  signal: AbortSignal,
) {
  const map = attemptsOf(user);
  const known = map.get(attempt);
  if (known !== undefined) {
    waitOn(known, signal);
    return known.outcome;
  }
  const evict = () => {
    for (const [id, entry] of map) {
      if (map.size <= KEPT_ATTEMPTS) break;
      if (entry.settled) map.delete(id);
    }
  };
  const call = new AbortController();
  const entry: Attempt = { outcome: run(call.signal), settled: false, waiting: 0, call };
  map.set(attempt, entry);
  evict();
  waitOn(entry, signal);
  void entry.outcome.then((settled) => {
    entry.settled = true;
    if (!settled.ok && map.get(attempt) === entry) map.delete(attempt);
    evict();
  });
  return entry.outcome;
}

/** An attempt already running or kept, without starting one; the request `signal` ends with waits on it. */
function joinAttempt(user: UserInstance, attempt: string, signal: AbortSignal) {
  const entry = attemptsOf(user).get(attempt);
  if (entry !== undefined) waitOn(entry, signal);
  return entry?.outcome;
}

/**
 * The id of the episode an attempt writes, the same for each repeat of it: a
 * digest as a UUID, so the store holds nothing an attempt can be read from.
 */
function episodeIdOf({ characterId, attempt }: RememberRequest): string {
  const hex = createHash("sha256").update(`${characterId} ${attempt}`).digest("hex");
  // Version 8, the one for ids an application derives, and the standard variant.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * What an attempt wrote, from the store alone: a retry whose kept answer is
 * gone (evicted, an idle instance flushed, a restart) still gets its memory
 * back, never a second one of the same turns.
 */
function writtenBy({ stores }: UserInstance, request: RememberRequest): Written | undefined {
  const episode = stores.memory.get(episodeIdOf(request));
  if (episode === undefined) return undefined;
  const { characterId } = episode;
  return {
    characterId,
    episode,
    notebook: memoryStateOf(stores.memory.state(characterId) ?? null),
  };
}

/** Drops a kept attempt whose memory no longer stands, so a retry calls again. */
function dropAttempt(user: UserInstance, attempt: string, outcome: Promise<Outcome>) {
  const kept = attemptsOf(user);
  if (kept.get(attempt)?.outcome === outcome) kept.delete(attempt);
}

/**
 * The tail of each character's queue of memory calls, per instance: a call
 * reads the notebook only once the one before it wrote, so one rewrite
 * never overwrites another. Operational state, no content.
 */
const queuesOf = perUserMap<Promise<unknown>>();

/**
 * A place in the character's queue: `ready` settles once every earlier call
 * for it finished, and `leave` lets the next one in once this one did.
 */
function queueFor(user: UserInstance, characterId: string) {
  const map = queuesOf(user);
  const previous = map.get(characterId);
  const ready = previous ?? Promise.resolve();
  const left = Promise.withResolvers<void>();
  const tail = ready.then(() => left.promise);
  map.set(characterId, tail);
  void tail.then(() => {
    if (map.get(characterId) === tail) map.delete(characterId);
  });
  return { ready, waiting: previous !== undefined, leave: () => left.resolve() };
}

/** The status of each refusal before a remember call. */
const REMEMBER_STATUSES = {
  ...COMMON_REFUSAL_STATUSES,
  memory_off: 409,
  too_many_memories: 409,
  too_many_chat_memories: 409,
  memory_failed: 409,
} as const satisfies RefusalStatuses<MemoryRefusal>;

/** The status of each refusal before an opening call. */
const OPENING_STATUSES = {
  ...COMMON_REFUSAL_STATUSES,
  memory_off: 409,
  nothing_to_remember: 409,
  memory_failed: 409,
} as const satisfies RefusalStatuses<OpeningRefusal>;

/** Pre-call / boundary refusal classes logged by `streamedRefusal` (model-call failures already logged by `objectCall`). */
const LOGGED_STREAM_REFUSALS = new Set([
  "memory_off",
  "too_many_memories",
  "too_many_chat_memories",
  "context_window_unknown",
  "prompt_too_long",
  "nothing_to_remember",
]);

/**
 * Formats a call's refusal for its streamed answer: the deadline as
 * `request_timeout`, a busy provider with its wait; pre-call refusals are logged.
 */
function streamedRefusal(
  log: Logger,
  operation: "memory.remember" | "memory.opening",
  model: string,
  refused: { error: string; retryAfterS?: number | undefined },
  accounting?: CallAccounting,
) {
  const { error } = refused;
  if (error === "prompt_too_long") {
    log.warn({ event: operation, model, errorClass: error });
  }
  if (LOGGED_STREAM_REFUSALS.has(error)) {
    log.warn({ event: "memory.refused", model, errorClass: error });
  }
  return {
    ...refusalBody(refused),
    ...(accounting === undefined ? {} : { accounting }),
  };
}

/** A memory call's canon, fitted to its target's window as the target's model counts. */
const canonFor = (
  call: ObjectCallTarget,
  input: Omit<Parameters<typeof memoryCanon>[0], "window" | "count">,
) => memoryCanon({ ...input, window: call.window, count: (text) => countText(text) * call.ratio });

/** Settles true once `ready` does, or false once `signal` aborts first. */
const awaitTurn = async (ready: Promise<unknown>, signal: AbortSignal) =>
  (await untilAborted(
    ready.then(() => true),
    signal,
  )) === true && !signal.aborted;

/**
 * How often each character's memory was forgotten or turned off, per
 * instance: a memory call that saw another count before it writes nothing.
 * Operational state, no content; it lives and dies with the instance.
 */
const generationsOf = perUserMap<number>();

const generationOf = (user: UserInstance, characterId: string) =>
  generationsOf(user).get(characterId) ?? 0;

function advanceGeneration(user: UserInstance, characterId: string) {
  const counts = generationsOf(user);
  counts.set(characterId, (counts.get(characterId) ?? 0) + 1);
}

/** A character's memory as the screen reads it: the notebook row (null while it has none) and the book. */
const memoryView = (
  stores: UserInstance["stores"],
  characterId: string,
): z.output<typeof characterMemorySchema> => ({
  state: stores.memory.state(characterId) ?? null,
  episodes: stores.memory.list(characterId),
});

export function createMemoryApi(deps: ModelRouteDeps) {
  const { log, catalog, upstream } = deps;

  const objectCall = objectCaller({ log, upstream });
  const lifetime = requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest);

  /** An unexpected fault of a call, logged by class. */
  const failed = (event: string, model: string, error: unknown) => {
    log.error({ event, model, errorClass: errorClass(error) });
    return { ok: false as const, error: "memory_failed" as const };
  };

  /**
   * Spec § Automatic creation, step 1: every check that needs no model call.
   * Passed, it gives the model phase (steps 2 to 5) to run once per attempt.
   * `generation` is the character's as the request entered its queue.
   */
  async function prepare(
    request: RememberRequest,
    generation: number,
    signal: AbortSignal,
    user: UserInstance,
  ): Promise<{ ok: true; run: (signal: AbortSignal) => Promise<Outcome> } | Refused> {
    const { stores } = user;
    const { characterId, model } = request;
    const moved = () => generationOf(user, characterId) !== generation;
    // Forgotten or turned off while it waited its turn, even if on again since.
    if (moved()) return { ok: false, error: "memory_off" };
    // A character without a notebook row reads as on, an empty notebook at revision 0.
    const state = memoryStateOf(stores.memory.state(characterId) ?? null);
    const character = stores.characters.get(characterId)?.card;
    if (!memoryIsOn(state) || character === undefined) {
      return { ok: false, error: "memory_off" };
    }
    const settings = stores.settings.get();
    // Per character within this instance: its calls share instructions and canon.
    const target = await objectCallTarget(catalog, user, request, characterId, signal);
    if (!target.ok) return target;
    const { call } = target;
    const book = stores.memory.list(characterId);
    // This chat's folded episodes and the ones it holds, as the book has them now (the one
    // recap rule).
    const recap = reconcileRecap(request.episodes, book);
    const held = reconcileRecap(request.held, book);
    // A full book takes no memory, and a chat at its bound could not hold the new one.
    if (book.length >= MEMORY_LIMITS.episodes) return { ok: false, error: "too_many_memories" };
    if (recap.length + held.length >= RECAP_IDS) {
      return { ok: false, error: "too_many_chat_memories" };
    }

    const persona = chosenPersona(stores.personas, request.personaId);
    const names: SpeakerNames = { char: character.name, user: persona?.name ?? NO_PERSONA_NAME };
    // The calls read the story as it is; what they write calls the persona `{{user}}`.
    const userNames = userNameForms(names);
    // Canon: input for this request only, never stored, kept or logged.
    const linked = stores.lorebooks.booksOf(characterId);
    const canonOf = (turns: RememberRequest["turns"]) =>
      canonFor(call, {
        card: character,
        names,
        ...(persona === null ? {} : { persona: persona.description }),
        linked,
        turns,
      });
    // The call is refused when no canon can be built, as the keeper route refuses a
    // description it cannot fill.
    const canon = withinMacros(() => canonOf(request.turns));
    if (canon === undefined) return { ok: false, error: "prompt_too_long" };
    const transcript = transcriptLines(request.turns, names);
    // A window too small for a full notebook tells the call the notebook's room.
    const notebookChars = notebookRoom(call.window);
    const instructions = rememberInstructions(names, {
      words: summaryWords(transcript),
      room: notebookChars,
    });
    const parts = {
      canon,
      notebook: state.notebook,
      // The story just before the span: the held memories are its newest part.
      previous: previousEpisodes([...recap, ...held], book),
      transcript,
      room: notebookChars,
    };
    const castContext = fitMemoryCast(
      request.castContext ?? [],
      state.notebook.cast,
      request.turns.map((turn) => turn.scanText ?? turn.content),
      names.user,
      Math.min(2048, Math.floor((call.window - MEMORY_LIMITS.replyReserve) / 8)),
      (text) => countText(text) * call.ratio,
    );
    // What the answer may say the player knows, the persona called as the answer calls it.
    const heard = unnamedCast(request.castContext ?? [], userNames);
    let message = rememberMessage({ ...parts, castContext });
    let room = roomFor(call, [instructions, message]);
    if (room === null && castContext.length > 0) {
      message = rememberMessage(parts);
      room = roomFor(call, [instructions, message]);
    }
    if (room === null) return { ok: false, error: "prompt_too_long" };

    // The model phase runs on the attempt's signal, not this request's (attemptOnce).
    const recorder = callRecorder();
    let committed: Extract<Outcome, { ok: true }> | undefined;
    const work = async (signal: AbortSignal): Promise<Outcome> => {
      const written = await objectCall(call, {
        event: "memory.remember",
        recorder,
        instructions,
        message,
        room,
        schema: memoryAnswerSchema,
        clamp: clampMemoryAnswer,
        failure: "memory_failed",
        signal,
      });
      if (!written.ok) return written;
      // Forgotten or turned off during the call, even if on again since: nothing is written.
      if (moved()) return { ok: false, error: "memory_off" };
      const answer = unnamedAnswer(written.value, userNames, memoryAnswerSchema, clampMemoryAnswer);
      // One cast line per person, by the notebook the message showed. The owner may have edited it
      // since: the edits go where its lines still stand.
      const cast = settledCastEdits(answer.notebook.cast, state.notebook.cast, heard);
      const now = memoryStateOf(stores.memory.state(characterId) ?? null);
      const stored = stores.memory.remember(characterId, {
        id: episodeIdOf(request),
        output: applyMemoryAnswer(
          now.notebook,
          rebasedAnswer({ ...answer, notebook: { ...answer.notebook, cast } }, state, now),
        ),
        turns: request.turns.length,
        notebookRevision: now.revision,
      });
      if (stored === "off" || stored === "missing") return { ok: false, error: "memory_off" };
      if (stored === "full") return { ok: false, error: "too_many_memories" };
      const { episode, notebook } = stored;
      // The pictures painted in these turns belong to their memory, whoever waits for its answer.
      filePictures(user, episode.id, request.pictures ?? []);
      const before = { notebook: now.notebook, opening: now.opening };
      const unrolled: Outcome = {
        ok: true,
        written: { characterId, episode, notebook, before },
      };
      // Optional roll-up must never make a committed episode retryable.
      committed = unrolled;

      // Roll-up: once the story a chat is told, its folded recap and what came before it, is past
      // its weight or its count, the heavier part's oldest half merges into a chapter, so both
      // keep fitting, the oldest part ever more condensed. Held memories, the new one among them,
      // are never members: their turns are still in the history, and a fold brings them into the
      // recap first.
      const budget = recapBudget(call.window, notebook.notebook, settings.memoryRecapTokens);
      const own = new Set([
        episode.id,
        ...request.held,
        ...[...recap, ...held].map(({ id }) => id),
      ]);
      const due = rollupDue(
        { before: bookStory(stores.memory.list(characterId), own), recap },
        budget,
      );
      if (due === null) return unrolled;
      const { members, book: ofBook } = due;
      // The chapter's summary takes its share of the recap it lives in.
      const summaryRoom = chapterRoom(budget);
      const chapterSystem = chapterInstructions(names, summaryRoom);
      // Too much to merge in this window (a long book's oldest half): the oldest part that fits.
      const fitted = fitChapterMembers(
        members,
        (merged) =>
          chapterMessage({
            canon: canonOf(memberTurns(merged, names.user)),
            notebook: notebook.notebook,
            members: merged,
          }),
        (chapterInput) => roomFor(call, [chapterSystem, chapterInput], "memory.chapter"),
      );
      if (fitted === null) {
        log.warn({ event: "memory.chapter", model, errorClass: "prompt_too_long" });
        return unrolled;
      }
      const chapter = await objectCall(call, {
        event: "memory.chapter",
        recorder,
        instructions: chapterSystem,
        message: fitted.input,
        room: fitted.room,
        schema: chapterAnswerSchema,
        // Title and cues within bounds; a summary past its room is asked to compress, not cut.
        clamp: (value) => clampChapterOutput(value, Number.POSITIVE_INFINITY),
        correct: ({ summary }) => chapterCorrection(summary, summaryRoom),
        failure: "memory_failed",
        signal,
      });
      // A chapter that fails leaves the episode written; the next memory tries again.
      if (!chapter.ok) return unrolled;
      // Forgotten or turned off during the chapter call: the episode is written and stays the
      // answer (after Forget it is gone, and `standing` refuses it); no chapter is written.
      if (moved()) return unrolled;
      // Cut only when the correction went past the room too, or the window held none. A cut
      // that leaves nothing valid writes no chapter; the episode stays written and answered.
      const clamped = chapterOutputSchema.safeParse(clampChapterOutput(chapter.value, summaryRoom));
      if (!clamped.success) {
        log.warn({ event: "memory.chapter", model, errorClass: "invalid_chapter" });
        return unrolled;
      }
      const output = clamped.data;
      const kept = stores.memory.chapter(characterId, {
        output: unnamedAnswer(output, userNames, chapterOutputSchema, clampChapterOutput),
        members: fitted.members.map(({ id, revision, chapterId }) => ({ id, revision, chapterId })),
      });
      if (typeof kept === "string") {
        log.warn({ event: "memory.chapter.error", model, errorClass: kept });
        return unrolled;
      }
      return {
        ok: true,
        written: {
          characterId,
          episode,
          notebook,
          before,
          chapter: kept,
          ...(ofBook ? { book: true as const } : {}),
        },
      };
    };
    return {
      ok: true,
      run: (signal) =>
        recorder.settle<Outcome>(
          () => work(signal),
          (error) => {
            const event = committed ? "memory.chapter.error" : "memory.remember.error";
            const fault = failed(event, model, error);
            return committed ?? fault;
          },
        ),
    };
  }

  /**
   * An opening call's checks that need no model call, then the call to run:
   * memory on and the character there, something remembered to write from
   * (the notebook or a memory), a model with a known window and a prompt
   * that fits it. The call reads canon, the notebook and the newest of the
   * book's story that the memory blocks' share holds, as a new chat's
   * "Before this chat" tells it (generation.ts). It writes nothing; a
   * Forget or memory off during it refuses its answer.
   */
  async function prepareOpening(
    characterId: string,
    request: OpeningRequest,
    signal: AbortSignal,
    user: UserInstance,
  ): Promise<{ ok: true; run: () => Promise<OpeningResponse | OpeningRefused> } | OpeningRefused> {
    const { stores } = user;
    const { model } = request;
    const generation = generationOf(user, characterId);
    const state = memoryStateOf(stores.memory.state(characterId) ?? null);
    const character = stores.characters.get(characterId)?.card;
    if (!memoryIsOn(state) || character === undefined) return { ok: false, error: "memory_off" };
    const book = stores.memory.list(characterId);
    if (!notebookHasContent(state.notebook) && book.length === 0) {
      return { ok: false, error: "nothing_to_remember" };
    }
    const target = await objectCallTarget(catalog, user, request, characterId, signal);
    if (!target.ok) return target;
    const { call } = target;
    const persona = chosenPersona(stores.personas, request.personaId);
    const names: SpeakerNames = { char: character.name, user: persona?.name ?? NO_PERSONA_NAME };
    // Canon: input for this request only, never stored, kept or logged; no turns, so constant entries only.
    const canon = withinMacros(() =>
      canonFor(call, {
        card: character,
        names,
        ...(persona === null ? {} : { persona: persona.description }),
        linked: stores.lorebooks.booksOf(characterId),
        turns: [],
      }),
    );
    if (canon === undefined) return { ok: false, error: "prompt_too_long" };
    const instructions = openingInstructions(names);
    const message = openingMessage({
      canon,
      notebook: state.notebook,
      // The newest of the story that fit, in story order, as a new chat is told them.
      episodes: storyBefore(book, call.window),
    });
    const room = roomFor(call, [instructions, message], "memory.opening");
    if (room === null) return { ok: false, error: "prompt_too_long" };
    const recorder = callRecorder();
    const work = async (): Promise<OpeningResponse | OpeningRefused> => {
      const written = await objectCall(call, {
        event: "memory.opening",
        recorder,
        instructions,
        message,
        room,
        schema: openingAnswerSchema,
        clamp: clampOpeningAnswer,
        failure: "memory_failed",
        signal,
      });
      if (!written.ok) return written;
      // Forgotten or turned off during the call, even if on again since: no answer.
      if (generationOf(user, characterId) !== generation) return { ok: false, error: "memory_off" };
      const { opening } = unnamedAnswer(
        written.value,
        userNameForms(names),
        openingAnswerSchema,
        clampOpeningAnswer,
      );
      return { opening };
    };
    return {
      ok: true,
      run: () =>
        recorder.settle<OpeningResponse | OpeningRefused>(work, (error) =>
          failed("memory.opening.error", model, error),
        ),
    };
  }

  /**
   * What of a kept memory still stands for this request: its episode, while
   * it is there (Forget and a delete take it), with its chapter while that is
   * there too; undefined once the episode is gone or the attempt was another
   * character's. A written episode is answered whatever memory did since, so
   * a refusal always means nothing of the attempt stands, and a retry under a
   * new attempt never writes the span twice.
   */
  function standing(
    request: RememberRequest,
    written: Written,
    user: UserInstance,
  ): Written | undefined {
    const { characterId, episode, chapter, ...rest } = written;
    const { memory } = user.stores;
    if (request.characterId !== characterId || memory.get(episode.id) === undefined) {
      return undefined;
    }
    return chapter === undefined || memory.get(chapter.id) !== undefined
      ? written
      : { characterId, episode, ...rest };
  }

  /**
   * Spec § Automatic creation, step 6, for one request: the memory written
   * and this chat's folded recap from its own episodes, reconciled with the
   * book as it is now (`recapAfter`), so a replay sees later chapters too.
   * The new episode is not in it: the tab holds it.
   */
  function answerOf(
    request: RememberRequest,
    { characterId, episode, notebook, before, chapter, book }: Written,
    stores: UserInstance["stores"],
  ): RememberResponse {
    // A chapter of the story before the chat stays out of the recap.
    const recap = recapAfter(request.episodes, stores.memory.list(characterId), {
      episode,
      chapter: book ? undefined : chapter,
    });
    return { episode, notebook, recap, ...withoutUndefined({ chapter, before }) };
  }

  /**
   * A queued call's or model phase's answer (`streamedResponse`): 200 at
   * once, then one JSON text once the outcome settles, the memory or
   * `{ error }`. Blank lines keep the connection open meanwhile; a JSON
   * parser skips them as whitespace. The instance stays in use until the
   * outcome settled, and its writes are made durable before the body ends
   * (user.ts). Cancelling the body (the client went away) aborts
   * `cancelled`, the call this request started.
   */
  function answered(
    c: StreamContext,
    user: UserInstance,
    request: RememberRequest,
    outcome: Promise<Outcome>,
    cancelled: AbortController,
    attemptOutcome: () => Promise<Outcome> | undefined = () => outcome,
  ): Response {
    return streamedJson(
      c,
      { cancelled, failure: { log, event: "memory.remember.error", code: "memory_failed" } },
      async () => {
        let settled = await outcome;
        const receipt = settled.accounting;
        // A kept memory gone since is not replayed: the attempt goes, a retry calls again.
        if (settled.ok) {
          const written = standing(request, settled.written, user);
          const original = attemptOutcome();
          if (written === undefined && original !== undefined) {
            dropAttempt(user, request.attempt, original);
          }
          settled =
            written === undefined ? { ok: false, error: "memory_off" } : { ok: true, written };
        }
        if (settled.ok) {
          // A repeat names the pictures finished since the attempt it repeats.
          filePictures(user, settled.written.episode.id, request.pictures ?? []);
          const answer = answerOf(request, settled.written, user.stores);
          // One read back from the store lost its receipt: the tab's row of the call stays unknown.
          return receipt === undefined ? answer : { ...answer, accounting: receipt };
        }
        return streamedRefusal(
          log,
          "memory.remember",
          request.model,
          settled,
          receipt ?? emptyAccounting(),
        );
      },
    );
  }

  return new Hono<UserEnv>()
    .get("/characters/:id", idParam, (c) => {
      const { id } = c.req.valid("param");
      const { stores } = c.var.user;
      if (!stores.characters.exists(id)) return notFound(c);
      return c.json(memoryView(stores, id), 200);
    })
    .patch(
      "/characters/:id",
      idParam,
      jsonLimit,
      zValidator("json", memoryStatePatchRequestSchema, invalid),
      (c) => {
        const { id } = c.req.valid("param");
        const { revision, ...patch } = c.req.valid("json");
        // A character without a notebook row is at revision 0; this write creates it.
        const result = c.var.user.stores.memory.setState(id, patch, revision);
        // Off: a memory call running now writes nothing.
        if (result.status === "updated" && patch.enabled === false) {
          advanceGeneration(c.var.user, id);
        }
        return answerUpdate(c, result);
      },
    )
    .delete("/characters/:id", idParam, (c) => {
      const { id } = c.req.valid("param");
      const { user } = c.var;
      if (!user.stores.memory.forget(id)) return notFound(c);
      // Forgotten: a memory call running now writes nothing.
      advanceGeneration(user, id);
      // The memory as Forget left it: the emptied notebook at its new revision, and no memories.
      return c.json(memoryView(user.stores, id), 200);
    })
    .patch(
      "/episodes/:id",
      idParam,
      jsonLimit,
      zValidator("json", episodePatchRequestSchema, invalid),
      (c) => {
        const { revision, ...patch } = c.req.valid("json");
        return answerUpdate(
          c,
          c.var.user.stores.memory.update(c.req.valid("param").id, patch, revision),
        );
      },
    )
    .delete("/episodes/:id", idParam, (c) =>
      removed(c, c.var.user.stores.memory.remove(c.req.valid("param").id)),
    )
    .post(
      "/episodes/:id/forget",
      idParam,
      jsonLimit,
      zValidator("json", forgetEpisodeRequestSchema, invalid),
      (c) => {
        const { memory } = c.var.user.stores;
        const forgotten = memory.forgetEpisode(c.req.valid("param").id, c.req.valid("json"));
        return forgotten === undefined ? notFound(c) : c.json(forgotten, 200);
      },
    )
    .post(
      "/characters/:id/opening",
      lifetime,
      idParam,
      // The body is read within the deadline: the runtime's idle timeout is off here.
      boundedBody(MAX_JSON_BYTES),
      zValidator("json", openingRequestSchema, invalid),
      async (c) => {
        const { id } = c.req.valid("param");
        const request = c.req.valid("json");
        const { cancelled, signal } = streamSignal(c);
        const prepared = await prepareOpening(id, request, signal, c.var.user);
        if (!prepared.ok) {
          return refusedBeforeCall(
            c,
            log,
            "memory.refused",
            request.model,
            prepared.error,
            OPENING_STATUSES,
            "memory.opening",
          );
        }
        // As a memory call's model phase: 200 at once, then the opening or the refusal as JSON.
        return streamedJson(
          c,
          { cancelled, failure: { log, event: "memory.opening.error", code: "memory_failed" } },
          async () => {
            const outcome = await prepared.run();
            const { accounting, ...body } = outcome;
            if (!("ok" in body))
              return { ...body, ...(accounting === undefined ? {} : { accounting }) };
            return streamedRefusal(log, "memory.opening", request.model, body, accounting);
          },
        );
      },
    )
    .post(
      "/remember",
      lifetime,
      boundedBody(MAX_CHAT_BODY_BYTES),
      zValidator("json", rememberRequestSchema, invalid),
      async (c) => {
        const request = c.req.valid("json");
        const { user } = c.var;
        const { cancelled, signal } = streamSignal(c);
        // A repeat of a known attempt waits for its answer; a new one is checked first.
        let outcome = joinAttempt(user, request.attempt, signal);
        if (outcome !== undefined) return answered(c, user, request, outcome, cancelled);
        // Forget everything or memory off while this one waits refuses it.
        const generation = generationOf(user, request.characterId);
        // One call per character at a time: this one reads the notebook once the one before wrote.
        const place = queueFor(user, request.characterId);
        const start = (prepared: Extract<Awaited<ReturnType<typeof prepare>>, { ok: true }>) =>
          attemptOnce(user, request.attempt, prepared.run, signal);
        const resolveOrStart = async (): Promise<
          { ok: true; outcome: Promise<Outcome> } | Refused
        > => {
          const joined = joinAttempt(user, request.attempt, signal);
          if (joined !== undefined) return { ok: true, outcome: joined };
          const written = writtenBy(user, request);
          if (written !== undefined) {
            return { ok: true, outcome: Promise.resolve({ ok: true, written }) };
          }
          const prepared = await prepare(request, generation, signal, user);
          if (!prepared.ok) return prepared;
          return { ok: true, outcome: start(prepared) };
        };
        if (place.waiting) {
          // Send headers and keepalives while queued, before reading the previous call's notebook.
          let original: Promise<Outcome> | undefined;
          const waiting = (async (): Promise<Outcome> => {
            try {
              if (!(await awaitTurn(place.ready, signal))) return { ok: false, error: "aborted" };
              const resolved = await resolveOrStart();
              if (!resolved.ok) return resolved;
              original = resolved.outcome;
              return await original;
            } finally {
              place.leave();
            }
          })();
          return answered(c, user, request, waiting, cancelled, () => original);
        }
        try {
          if (!(await awaitTurn(place.ready, signal))) {
            place.leave();
            return requestTimeout(c);
          }
          const resolved = await resolveOrStart();
          if (!resolved.ok) {
            place.leave();
            return refusedBeforeCall(
              c,
              log,
              "memory.refused",
              request.model,
              resolved.error,
              REMEMBER_STATUSES,
              "memory.remember",
            );
          }
          outcome = resolved.outcome;
        } catch (error) {
          place.leave();
          throw error;
        }
        void outcome.then(place.leave, place.leave);
        return answered(c, user, request, outcome, cancelled);
      },
    );
}
