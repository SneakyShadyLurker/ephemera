import { createHash } from "node:crypto";
import {
  ANY_PLAYER,
  type CallAccounting,
  type CallUsage,
  type CastChanges,
  type CastRefusal,
  type CastRegister,
  type CastSheet,
  type CastSheetRequest,
  type CastUpdateRequest,
  type CharacterCard,
  type ChatTurn,
  cardGreeting,
  cardGreetings,
  castAdmitsNew,
  castCanon,
  castCardKind,
  castChangesSchema,
  castFingerprintInput,
  castLore,
  castSheetAnswerSchema,
  castSheetRequestSchema,
  castUpdateRequestSchema,
  clampCastChanges,
  clampCastSheetAnswer,
  greetingTurns,
  groundedCastChanges,
  keeperInstructions,
  keeperMessage,
  MAX_CHAT_BODY_BYTES,
  NO_CHARACTER_NAME,
  NO_PERSONA_NAME,
  openingFor,
  openingKeyInput,
  type SpeakerNames,
  sheetEntriesFromAnswer,
  sheetInstructions,
  sheetMessage,
  sheetShortfall,
  showsGreeting,
  withCardMeasurements,
  withSheet,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { boundedBody, requestLifetime, untilAborted } from "./lifetime.ts";
import { errorClass } from "./log.ts";
import {
  type ObjectCallTarget,
  objectCaller,
  objectCallTarget,
  roomFor,
  withinMacros,
} from "./object-call.ts";
import type { LinkedLorebook, UserInstance } from "./persistence/store.ts";
import { chosenPersona } from "./personas.ts";
import {
  COMMON_REFUSAL_STATUSES,
  characterParam,
  invalid,
  MAX_JSON_BYTES,
  notFound,
  type RefusalStatuses,
  refusedBeforeCall,
} from "./routes.ts";
import { streamedJson, streamSignal } from "./streams.ts";
import { countText } from "./tokens.ts";
import { type ModelRouteDeps, refusalBody } from "./upstream.ts";
import { type CallRecorder, callRecorder, emptyAccounting, reportedUsage } from "./usage.ts";
import { logFlushError, perUserMap, type UserEnv } from "./user.ts";

/*
 * The cast register's server side (PRINCIPLES.md 1). A keeper call's
 * register, turns, prompt and answer are chat content: they live in this
 * request's memory only and are never written, kept or logged; the browser
 * applies the changes. A cast sheet and its openings are character data read
 * from the card alone: their jobs read the card by id, never a request body,
 * and write only what they read there. A seed on a card's greeting names the
 * greeting, and its request decides at most whether the stored reading fits.
 */

/** Why a keeper or sheet call gave no result: a refusal its body names. */
type Refused = { ok: false; error: CastRefusal; retryAfterS?: number };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** A cast sheet's fingerprint: sha256 hex of the card's fingerprint input. */
const fingerprintOf = (card: CharacterCard) => sha256(castFingerprintInput(card));

/** A sheet job's outcome: the stored sheet, or why there is none. */
type SheetOutcome = ({ ok: true; sheet: CastSheet } | Refused) & { accounting?: CallAccounting };

/** An opening job's outcome: the greeting's reading, or why there is none. */
type OpeningOutcome = ({ ok: true; changes: CastChanges; usage: CallUsage } | Refused) & {
  accounting?: CallAccounting;
};

/**
 * Each character's running sheet job, and each greeting's opening job by
 * character and key, per instance: one at a time, joined by every caller.
 * Operational state; it lives and dies with the instance.
 */
const jobsOf = perUserMap<Promise<SheetOutcome>>();
const openingJobsOf = perUserMap<Promise<OpeningOutcome>>();

/** What a caller that stopped waiting for a job is told. */
const ABORTED = { ok: false, error: "aborted" } as const;

/** What a keeper call reads: a chat's request, or a card's greeting. */
interface KeeperInput {
  characterId: string | undefined;
  card: CharacterCard | undefined;
  /**
   * The card's current sheet stands in for canon. An empty one (a Scenario
   * card has no fixed people) leaves the keeper the card's people and setting
   * to invent from.
   */
  covered: boolean;
  names: SpeakerNames;
  /** The library books linked to the character. */
  linked: LinkedLorebook[];
  persona?: string | undefined;
  register: CastRegister;
  turns: readonly Pick<ChatTurn, "role" | "content" | "scanText" | "name">[];
  mode: CastUpdateRequest["mode"];
  cleared?: CastUpdateRequest["cleared"];
}

/** The status of each refusal before a keeper or sheet call. */
const REFUSAL_STATUSES = {
  ...COMMON_REFUSAL_STATUSES,
  not_found: 404,
  cast_failed: 409,
} as const satisfies RefusalStatuses<CastRefusal>;

export function createCastApi(deps: ModelRouteDeps) {
  const { log, catalog, upstream } = deps;
  const objectCall = objectCaller({ log, upstream });
  const lifetime = requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest);

  /** An unexpected fault of a call, logged by class. */
  const failed =
    (event: "cast.update" | "cast.sheet", model: string) =>
    (error: unknown): Refused => {
      log.error({ event: `${event}.error`, model, errorClass: errorClass(error) });
      return { ok: false, error: "cast_failed" };
    };

  /** Whether a stored sheet was read from the card as it is now. */
  const isCurrent = (sheet: CastSheet, card: CharacterCard) =>
    sheet.fingerprint === fingerprintOf(card);

  /** The character's current sheet, when the chat acknowledged that one; else null. */
  const acknowledged = (
    user: UserInstance,
    characterId: string,
    card: CharacterCard,
    fingerprint: string | null,
  ): CastSheet | null => {
    const sheet = user.stores.castSheets.get(characterId);
    return sheet !== null && sheet.fingerprint === fingerprint && isCurrent(sheet, card)
      ? sheet
      : null;
  };

  /**
   * A keeper call's prompt, fitted to the model's window, then the call to
   * run. The lorebook entries the turns bring in go whether or not a sheet
   * stands in for canon: a sheet is read from the card's description, never
   * from a lorebook.
   */
  function keeperCall(
    target: ObjectCallTarget,
    input: KeeperInput,
    signal: AbortSignal,
    recorder: CallRecorder,
  ):
    | { ok: true; run: () => Promise<{ changes: CastChanges; usage: CallUsage } | Refused> }
    | Refused {
    const { card, characterId, names, turns, mode, register } = input;
    // A seed or a catch-up beyond two exchanges may introduce several people.
    // This is minimum room to admit the batch, not a cap on its actual output.
    const call = { ...target, keeperReserve: mode === "seed" || turns.length > 4 ? 4096 : 2048 };
    let canon: string | null = null;
    let lore: string | null = null;
    if (card !== undefined && characterId !== undefined) {
      // Canon and lore: input for this request only, never stored, kept or logged.
      const count = (text: string) => countText(text) * call.ratio;
      const known = input.covered
        ? null
        : withinMacros(() => castCanon(card, names, input.persona));
      if (known === undefined) return { ok: false, error: "prompt_too_long" };
      canon = known;
      const found = withinMacros(() =>
        castLore({
          card,
          names,
          linked: input.linked,
          turns,
          window: call.window,
          count,
          taken: canon === null ? 0 : count(canon),
        }),
      );
      // Lorebooks whose macros exhaust their work allowance: the keeper reads on without lore.
      if (found === undefined)
        log.warn({ event: "cast.update", model: call.model, errorClass: "LoreMacroLimit" });
      lore = found ?? null;
    }
    const instructions = keeperInstructions();
    const message = keeperMessage({
      canon,
      lore,
      names,
      register,
      turns,
      mode,
      full: !castAdmitsNew(register),
      kind: castCardKind(card?.tags ?? []),
      ...(input.cleared === undefined ? {} : { cleared: input.cleared }),
    });
    const room = roomFor(call, [instructions, message], "cast.update");
    if (room === null) return { ok: false, error: "prompt_too_long" };
    const run = async () => {
      const answered = await objectCall(call, {
        event: "cast.update",
        instructions,
        message,
        room,
        schema: castChangesSchema,
        clamp: clampCastChanges,
        failure: "cast_failed",
        signal,
        recorder,
      });
      if (!answered.ok) return answered;
      return {
        changes: groundedCastChanges(
          answered.value,
          turns.map((turn) => turn.scanText ?? turn.content),
        ),
        usage: reportedUsage(answered.usage),
      };
    };
    return { ok: true, run };
  }

  /**
   * A keeper call's checks that need no model call, then the call to run:
   * the character there when named, a model with a known window and a prompt
   * that fits it. A seed on a card's greeting is answered by its opening.
   */
  async function prepareUpdate(
    request: CastUpdateRequest,
    signal: AbortSignal,
    user: UserInstance,
    recorder: CallRecorder,
  ): Promise<
    | { ok: true; run: () => Promise<{ changes: CastChanges; usage: CallUsage } | Refused> }
    | { ok: true; opening: CastChanges | Promise<OpeningOutcome>; player: string }
    | Refused
  > {
    const { stores } = user;
    const { characterId } = request;
    const card = characterId === undefined ? undefined : stores.characters.get(characterId)?.card;
    if (characterId !== undefined && card === undefined) return { ok: false, error: "not_found" };
    const persona = chosenPersona(stores.personas, request.personaId);
    const names = { char: card?.name ?? NO_CHARACTER_NAME, user: persona?.name ?? NO_PERSONA_NAME };
    const sheet =
      card === undefined || characterId === undefined
        ? null
        : acknowledged(user, characterId, card, request.sheetFingerprint);
    const greeting = greetingShown(request, card, names.user);
    if (
      sheet !== null &&
      greeting !== null &&
      card !== undefined &&
      // A sheet read again since names the same card's people anew: the chat reads for itself.
      sheet.revision === request.greeting?.sheetRevision
    ) {
      const opening = await openingOf(user, card, sheet, greeting, request, signal);
      return opening.ok ? { ...opening, player: names.user } : opening;
    }
    const target = await objectCallTarget(
      catalog,
      user,
      request,
      `cast:${characterId ?? ""}`,
      signal,
    );
    if (!target.ok) return target;
    return keeperCall(
      target.call,
      {
        ...request,
        characterId,
        card,
        covered: sheet !== null && sheet.entries.length > 0,
        names,
        linked: characterId === undefined ? [] : stores.lorebooks.booksOf(characterId),
        persona: persona?.description,
      },
      signal,
      recorder,
    );
  }

  /** The card's greeting a seed names, while its one turn shows it as the card writes it; else null. */
  function greetingShown(
    request: CastUpdateRequest,
    card: CharacterCard | undefined,
    player: string,
  ): string | null {
    const [turn, ...more] = request.turns;
    if (request.mode !== "seed" || request.greeting === undefined) return null;
    if (card === undefined || turn === undefined || more.length > 0) return null;
    const greeting = cardGreeting(card, request.greeting.at);
    return greeting !== null && showsGreeting(greeting, turn.scanText ?? turn.content, player)
      ? greeting
      : null;
  }

  /**
   * How `greeting` opens the story over the current `sheet`: the stored
   * reading, or the job that makes it, running already or started here. A
   * refusal when none can start.
   */
  async function openingOf(
    user: UserInstance,
    card: CharacterCard,
    sheet: CastSheet,
    greeting: string,
    request: Pick<CastSheetRequest, "model" | "reasoning">,
    signal: AbortSignal,
  ): Promise<{ ok: true; opening: CastChanges | Promise<OpeningOutcome> } | Refused> {
    const { stores } = user;
    const { characterId } = sheet;
    // Read once, for the key and the prompt alike: the books may change while the catalog loads.
    const linked = stores.lorebooks.booksOf(characterId);
    const key = sha256(openingKeyInput(card, greeting, linked));
    const stored = stores.castSheets.opening(characterId, key);
    if (stored !== null) return { ok: true, opening: stored };
    const jobs = openingJobsOf(user);
    const id = `${characterId}:${sheet.revision}:${key}`;
    const running = jobs.get(id);
    if (running !== undefined) return { ok: true, opening: running };
    const target = await objectCallTarget(catalog, user, request, `cast:${characterId}`, signal);
    // Another caller started one while the catalog loaded: this one joins it.
    const started = jobs.get(id);
    if (started !== undefined) return { ok: true, opening: started };
    if (!target.ok) return target;
    const recorder = callRecorder();
    const prepared = keeperCall(
      target.call,
      {
        characterId,
        card,
        covered: sheet.entries.length > 0,
        // Read for every persona, so none is named and none is described.
        names: { char: card.name, user: ANY_PLAYER },
        linked,
        register: withSheet(sheet, { entries: [] }),
        turns: greetingTurns(greeting),
        mode: "seed",
      },
      AbortSignal.timeout(deps.requestTimeoutMs),
      recorder,
    );
    if (!prepared.ok) return prepared;
    user.enter();
    const settle = async (): Promise<OpeningOutcome> => {
      const settled = await recorder.settle(
        async (): Promise<OpeningOutcome> => {
          const read = await prepared.run();
          if (!("changes" in read)) return read;
          keepOpening(user, sheet, greeting, key, read.changes);
          return { ok: true, ...read };
        },
        failed("cast.update", target.call.model),
      );
      if (jobs.get(id) === outcome) jobs.delete(id);
      await user.flushIfDirty().catch(logFlushError(log));
      user.leave();
      return settled;
    };
    const outcome = settle();
    jobs.set(id, outcome);
    return { ok: true, opening: outcome };
  }

  /**
   * Keeps a reading of `greeting` while it is still what a chat would ask
   * for: the greeting on the card, the lore it brings in the same (`key`) and
   * the sheet not written again. A slower reading of an older text or lore
   * ends here, and never takes the place of a newer one.
   */
  function keepOpening(
    user: UserInstance,
    sheet: CastSheet,
    greeting: string,
    key: string,
    changes: CastChanges,
  ) {
    const { characters, castSheets, lorebooks } = user.stores;
    const { characterId } = sheet;
    const card = characters.get(characterId)?.card;
    if (card === undefined) return;
    const now = openingKeyInput(card, greeting, lorebooks.booksOf(characterId));
    if (sha256(now) !== key) return;
    const opening = { greeting: sha256(greeting), key, changes };
    castSheets.putOpening(characterId, sheet.revision, opening, cardGreetings(card).map(sha256));
  }

  /**
   * Reads the card's first greeting over its current sheet for the chats to
   * come, whoever still waits; what goes wrong is left to the first chat.
   */
  async function readAhead(user: UserInstance, characterId: string, request: CastSheetRequest) {
    try {
      await readFirstGreeting(user, characterId, request);
    } catch (error) {
      failed("cast.update", request.model)(error);
    }
  }

  async function readFirstGreeting(
    user: UserInstance,
    characterId: string,
    request: CastSheetRequest,
  ): Promise<void> {
    const card = user.stores.characters.get(characterId)?.card;
    const sheet = user.stores.castSheets.get(characterId);
    const greeting = card === undefined ? null : cardGreeting(card, 0);
    if (card === undefined || greeting === null || sheet === null || !isCurrent(sheet, card))
      return;
    const lifetime = AbortSignal.timeout(deps.requestTimeoutMs);
    const read = await openingOf(user, card, sheet, greeting, request, lifetime);
    if (read.ok) await read.opening;
  }

  /**
   * The character's sheet job: one model call over the card alone, under its
   * own lifetime, not any caller's; its answer is clamped, given ids and
   * stored with `fingerprint`, the card's as read before the call, whoever
   * still waits. An answer with fewer people than the card's kind promises
   * is asked for once more (`sheetShortfall`). The instance stays in use, and
   * the sheet is made durable, until it settles.
   */
  function startSheetJob(
    user: UserInstance,
    characterId: string,
    job: {
      call: ObjectCallTarget;
      instructions: string;
      message: string;
      room: number;
      fingerprint: string;
      card: CharacterCard;
    },
  ): Promise<SheetOutcome> {
    const jobs = jobsOf(user);
    const { call } = job;
    const recorder = callRecorder();
    user.enter();
    const work = async (): Promise<SheetOutcome> => {
      const answered = await objectCall(call, {
        event: "cast.sheet",
        instructions: job.instructions,
        message: job.message,
        room: job.room,
        schema: castSheetAnswerSchema,
        clamp: clampCastSheetAnswer,
        correct: (answer) => sheetShortfall(job.card, answer.cast.length),
        failure: "cast_failed",
        signal: AbortSignal.timeout(deps.requestTimeoutMs),
        recorder,
      });
      if (!answered.ok) return answered;
      const now = user.stores.characters.get(characterId)?.card;
      // Deleted during the call: nothing is stored.
      if (now === undefined) return { ok: false, error: "not_found" };
      // The card changed during the call and its new sheet is there already: that one stands.
      const newer = user.stores.castSheets.get(characterId);
      if (newer !== null && newer.fingerprint !== job.fingerprint && isCurrent(newer, now))
        return { ok: true, sheet: newer };
      const entries = withCardMeasurements(
        job.card,
        sheetEntriesFromAnswer(answered.value, () => crypto.randomUUID()),
      );
      const sheet = user.stores.castSheets.put(characterId, {
        fingerprint: job.fingerprint,
        entries,
      });
      return { ok: true, sheet };
    };
    const settle = async (): Promise<SheetOutcome> => {
      const settled = await recorder.settle(work, failed("cast.sheet", call.model));
      // The next caller starts a new job; the sheet is durable before any answer.
      if (jobs.get(characterId) === outcome) jobs.delete(characterId);
      await user.flushIfDirty().catch(logFlushError(log));
      user.leave();
      return settled;
    };
    const outcome = settle();
    jobs.set(characterId, outcome);
    return outcome;
  }

  /** The character's running sheet job, or a new one; a refusal when none can start. */
  async function sheetJob(
    user: UserInstance,
    characterId: string,
    card: CharacterCard,
    request: CastSheetRequest,
    signal: AbortSignal,
  ): Promise<{ ok: true; outcome: Promise<SheetOutcome> } | Refused> {
    const running = jobsOf(user).get(characterId);
    if (running !== undefined) return { ok: true, outcome: running };
    const fingerprint = fingerprintOf(card);
    const target = await objectCallTarget(
      catalog,
      user,
      request,
      `cast-sheet:${characterId}`,
      signal,
    );
    // Another caller started one while the catalog loaded: this one joins it.
    const started = jobsOf(user).get(characterId);
    if (started !== undefined) return { ok: true, outcome: started };
    if (!target.ok) return target;
    const { call } = target;
    const instructions = sheetInstructions();
    const message = withinMacros(() => sheetMessage(card));
    const room = message && roomFor(call, [instructions, message], "cast.sheet");
    if (!message || !room) return { ok: false, error: "prompt_too_long" };
    const job = { call, instructions, message, room, fingerprint, card };
    return { ok: true, outcome: startSheetJob(user, characterId, job) };
  }

  /** A sheet as a caller reads it: with whether it matches the card now. */
  const sheetView = (sheet: CastSheet | null, card: CharacterCard) => ({
    sheet,
    current: sheet !== null && isCurrent(sheet, card),
  });

  return new Hono<UserEnv>()
    .post(
      "/update",
      lifetime,
      boundedBody(MAX_CHAT_BODY_BYTES),
      zValidator("json", castUpdateRequestSchema, invalid),
      async (c) => {
        const request = c.req.valid("json");
        const recorder = callRecorder();
        const { cancelled, signal } = streamSignal(c);
        const prepared = await prepareUpdate(request, signal, c.var.user, recorder);
        if (!prepared.ok)
          return refusedBeforeCall(
            c,
            log,
            "cast.refused",
            request.model,
            prepared.error,
            REFUSAL_STATUSES,
            "cast.update",
          );
        if ("opening" in prepared) {
          const { opening, player } = prepared;
          if (!(opening instanceof Promise))
            return c.json(
              { changes: openingFor(opening, player), usage: {}, accounting: emptyAccounting() },
              200,
            );
          // As a sheet's: a caller that goes only stops waiting, and the reading is kept.
          return streamedJson(
            c,
            { cancelled, failure: { log, event: "cast.update.error", code: "cast_failed" } },
            async () => {
              const read = (await untilAborted(opening, signal)) ?? ABORTED;
              const { accounting = emptyAccounting() } = read as OpeningOutcome;
              return read.ok
                ? { changes: openingFor(read.changes, player), usage: read.usage, accounting }
                : { ...refusalBody(read), accounting };
            },
          );
        }
        // As a memory call: 200 at once, keepalives, then the changes or the refusal as JSON.
        return streamedJson(
          c,
          { cancelled, failure: { log, event: "cast.update.error", code: "cast_failed" } },
          () =>
            recorder.settle(
              async () => {
                const outcome = await prepared.run();
                return "changes" in outcome ? outcome : refusalBody(outcome);
              },
              (error) => refusalBody(failed("cast.update", request.model)(error)),
            ),
        );
      },
    )
    .get("/sheets/:characterId", characterParam, (c) => {
      const { characterId } = c.req.valid("param");
      const { stores } = c.var.user;
      const card = stores.characters.get(characterId)?.card;
      if (card === undefined) return notFound(c);
      return c.json(sheetView(stores.castSheets.get(characterId), card), 200);
    })
    .post(
      "/sheets/:characterId",
      lifetime,
      characterParam,
      // The body is read within the deadline: the runtime's idle timeout is off here.
      boundedBody(MAX_JSON_BYTES),
      zValidator("json", castSheetRequestSchema, invalid),
      async (c) => {
        const { characterId } = c.req.valid("param");
        const request = c.req.valid("json");
        const { user } = c.var;
        const card = user.stores.characters.get(characterId)?.card;
        if (card === undefined) return notFound(c);
        const stored = user.stores.castSheets.get(characterId);
        if (stored !== null && isCurrent(stored, card) && !request.force) {
          if (request.opening) void readAhead(user, characterId, request);
          return c.json(
            {
              sheet: stored,
              current: true,
              accounting: emptyAccounting(),
            },
            200,
          );
        }
        // The description is all a sheet is read from: without one there is nothing to ask.
        if (card.description.trim() === "") {
          const sheet = user.stores.castSheets.put(characterId, {
            fingerprint: fingerprintOf(card),
            entries: [],
          });
          if (request.opening) void readAhead(user, characterId, request);
          return c.json({ sheet, current: true, accounting: emptyAccounting() }, 200);
        }
        const { cancelled, signal } = streamSignal(c);
        const job = await sheetJob(user, characterId, card, request, signal);
        if (!job.ok)
          return refusedBeforeCall(
            c,
            log,
            "cast.refused",
            request.model,
            job.error,
            REFUSAL_STATUSES,
            "cast.sheet",
          );
        if (request.opening) void job.outcome.then(() => readAhead(user, characterId, request));
        // 200 at once, keepalives, then the stored sheet or the refusal. A caller that goes
        // only stops waiting: the job runs on and stores its sheet.
        return streamedJson(
          c,
          { cancelled, failure: { log, event: "cast.sheet.error", code: "cast_failed" } },
          async () => {
            const outcome = (await untilAborted(job.outcome, signal)) ?? ABORTED;
            const accounting = "accounting" in outcome ? { accounting: outcome.accounting } : {};
            if (!outcome.ok) return { ...refusalBody(outcome), ...accounting };
            const now = user.stores.characters.get(characterId)?.card;
            return {
              ...(now === undefined
                ? { sheet: outcome.sheet, current: false }
                : sheetView(outcome.sheet, now)),
              ...accounting,
            };
          },
        );
      },
    );
}
