import {
  type AnswerBlock,
  applySheetPatch,
  artMetaprompt,
  artPrompt,
  type BlockTokens,
  BRAINSTORM_CLASSIFY_PROMPT,
  BRAINSTORM_PROMPTS,
  type BrainstormOption,
  blankCard,
  brainstormMessages,
  brainstormReader,
  brainstormRetryPrompt,
  CARD_SYSTEM_PROMPTS,
  type CallSettings,
  type CardProblem,
  CREATOR_ART,
  CREATOR_LIMITS,
  type CreatorArtStatus,
  type CreatorBrainstormEvent,
  type CreatorCardErrorCode,
  type CreatorCardEvent,
  type CreatorImageCardErrorCode,
  type CreatorImageCardEvent,
  type CreatorKind,
  cardPrompt,
  cardRetryPrompt,
  coverRequirements,
  creatorArtRequestSchema,
  creatorArtStatusQuerySchema,
  creatorArtStatusSchema,
  creatorBrainstormEventSchema,
  creatorBrainstormRequestSchema,
  creatorCardEventSchema,
  creatorCardRequestSchema,
  creatorImageCardEventSchema,
  creatorKindSchema,
  fitsNativeFile,
  type GeneratedCard,
  imageCardPrompt,
  incompleteForAutomaticKeep,
  parseBrainstormAnswer,
  parseBrainstormKind,
  parseReworkAnswer,
  REWORK_LIMITS,
  REWORK_PRECISE_SYSTEM_PROMPT,
  REWORK_SYSTEM_PROMPT,
  type ReworkEvent,
  reworkEventSchema,
  reworkPrompt,
  reworkRequestSchema,
  toSheetFields,
  validateCardAnswer,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { type FinishReason, type ModelMessage, streamText } from "ai";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  ART_TIMEOUT_MS,
  type ArtDeps,
  abortedCode,
  admittedWorkflow,
  artEventStream,
  artStatus,
  comfyuiBaseStatus,
  failedCode,
  MAX_CREATOR_BODY_BYTES,
  paint,
  userTurn,
} from "./art.ts";
import type { CatalogFor } from "./comfyui/catalog.ts";
import { creatorRoom } from "./creator-budget.ts";
import { toPortrait, toVisionImage } from "./images.ts";
import { boundedBody, requestLifetime, untilAborted } from "./lifetime.ts";
import { errorClass, type Logger } from "./log.ts";
import { IMAGE_CARD_PATH } from "./paths.ts";
import type { Portrait } from "./persistence/store.ts";
import { chosenPersona } from "./personas.ts";
import {
  fileBytes,
  imageRefused,
  invalid,
  invalidRequest,
  MAX_JSON_BYTES,
  MAX_REQUEST_BYTES,
} from "./routes.ts";
import { type StreamContext, streamedResponse, streamSignal } from "./streams.ts";
import { countText } from "./tokens.ts";
import {
  type CallEvents,
  type CallFailure,
  effortSettings,
  requestCacheKey,
  resolveModel,
  streamLogging,
  waitOf,
} from "./upstream.ts";
import { type CallRecorder, callRecorder } from "./usage.ts";
import { perUserMap, type UserEnv } from "./user.ts";

/*
 * AI card creation (PRINCIPLES.md 1). The owner's description, the card the
 * model writes, the image prompt and the four portraits are creation drafts:
 * they live in this request's memory only, stream to the browser as NDJSON
 * and are never written, cached or logged. A chosen persona joins the
 * description in the prompt, as it joins a chat's. A rework's request, the
 * card the browser sends, the stored portrait and the answer are drafts in
 * the same way. An image card's upload, notes and answer are drafts too;
 * only the card it keeps, with its portrait, is written. A brainstorm's
 * request, the earlier lists and feedback the browser sends back, and the
 * ideas the model writes are drafts as well: the server rebuilds the
 * conversation per request and holds nothing between rounds.
 */

/** Most one `thinking` event a second: the browser shows that the model thinks, nothing of what. */
const THINKING_INTERVAL_MS = 1_000;
/** Largest accepted rework body: the sheet's fields and the whole lorebook, as a character edit carries. */
export const MAX_REWORK_BODY_BYTES = MAX_JSON_BYTES;
/** Image card requests running at once; bounds the decode load (two 25-megapixel decodes). */
const IMAGE_CARD_MAX_IN_FLIGHT = 2;
/** Seconds a refused image card request is told to wait. */
const IMAGE_CARD_RETRY_AFTER_S = 10;

/** Emits `{ type: "thinking" }` at most once per `THINKING_INTERVAL_MS`, carrying no reasoning text. */
function thinkingThrottle(send: (event: { type: "thinking" }) => void): () => void {
  let thought = Number.NEGATIVE_INFINITY;
  return () => {
    const now = performance.now();
    if (now - thought >= THINKING_INTERVAL_MS) {
      thought = now;
      send({ type: "thinking" });
    }
  };
}

/**
 * The image card form: the image, the caller's id for the character, the
 * card's kind (a Subject card when absent), optional notes and the owner's
 * optional direction.
 */
const imageCardFormSchema = z.object({
  file: z.instanceof(File),
  id: z.uuid(),
  kind: creatorKindSchema.default("subject"),
  notes: z.string().trim().max(CREATOR_LIMITS.descriptionLength).optional(),
  direction: z.string().trim().max(CREATOR_LIMITS.imageCardDirectionLength).optional(),
});

/** Hands the admitted request's slot to its stream, which releases it when it ends. */
type ImageCardEnv = { Variables: { imageCardSlot: () => () => void } };

/**
 * The requester's stores (user.ts) give a card request's persona, whose text
 * goes to the model as written, macros included; a rework's character, which
 * must still exist and whose stored portrait may go to the model; an image
 * card's character, which is created there; and the settings.
 */
export interface CreatorDeps extends ArtDeps {
  /** The requester's workflows and the server's, built for each request (api.ts). */
  catalogFor: CatalogFor;
  /** The card request's lifetime: chat's. */
  requestTimeoutMs: number;
  onStreamingRequest?: (request: Request) => void;
  /** The process is stopping (index.ts): every creator run ends, and ComfyUI cleanup follows. */
  stopping?: AbortSignal;
}

/** Each creator route's error event, one name for every failure it logs. */
const CARD_ERROR = "creator.card.error";
const REWORK_ERROR = "creator.rework.error";
const ART_ERROR = "creator.art.error";
const IMAGE_CARD_ERROR = "creator.image_card.error";
const BRAINSTORM_ERROR = "creator.brainstorm.error";

/** A streamed call's log events, by route. */
const CARD_EVENTS: CallEvents = {
  error: CARD_ERROR,
  end: "creator.card.end",
  abort: "creator.card.abort",
};
const IMAGE_CARD_EVENTS: CallEvents = {
  error: IMAGE_CARD_ERROR,
  end: "creator.image_card.end",
  abort: "creator.image_card.abort",
};
/** The brainstorm's classifier call and its list calls log apart. */
const BRAINSTORM_CLASSIFY_EVENTS: CallEvents = {
  error: BRAINSTORM_ERROR,
  end: "creator.brainstorm.classify.end",
  abort: "creator.brainstorm.classify.abort",
};
const BRAINSTORM_EVENTS: CallEvents = {
  error: BRAINSTORM_ERROR,
  end: "creator.brainstorm.end",
  abort: "creator.brainstorm.abort",
};
const REWORK_EVENTS: CallEvents = {
  error: REWORK_ERROR,
  end: "creator.rework.end",
  abort: "creator.rework.abort",
};

/**
 * One JSON event per line (`streamedResponse`), each checked against its
 * core schema before it is written. Cancelling the body (the client went
 * away) aborts `run`'s signal, as do the request's deadline and the process
 * stopping.
 */
function eventStream<Event extends { type: string }>(
  c: StreamContext,
  schema: z.ZodType<Event>,
  stopping: AbortSignal | undefined,
  /** Where a run that throws is logged: the route's own error event, class only. */
  failure: { log: Logger; event: string },
  run: (send: (event: Event) => void, signal: AbortSignal, recorder: CallRecorder) => Promise<void>,
): Response {
  const { cancelled, signal } = streamSignal(c, stopping);
  const recorder = callRecorder();
  /*
   * Runs send a typed error for every failure they expect, saving included;
   * only an event that fails its schema, or an unexpected throw such as a
   * failed store read, ends the stream as `invalid_event`.
   */
  return streamedResponse(
    c,
    {
      contentType: "application/x-ndjson; charset=utf-8",
      cancelled,
      failure: { ...failure, code: "invalid_event" },
    },
    (write) =>
      run(
        (event) => {
          // Atelier consumes a separate, strict wire format with no receipts.
          const terminal = event.type === "error" || event.type === "result";
          const payload =
            terminal && failure.event !== IMAGE_CARD_ERROR
              ? { ...event, accounting: recorder.snapshot() }
              : event;
          write(`${JSON.stringify(schema.parse(payload))}\n`);
        },
        signal,
        recorder,
      ),
  );
}

/** Estimated tokens of each subject block, or of a Scenario's whole description, against its cap. */
function blockTokens(kind: CreatorKind, card: GeneratedCard, blocks: AnswerBlock[]): BlockTokens[] {
  if (kind === "scenario") {
    return [
      {
        block: "description",
        tokens: countText(card.description),
        cap: CREATOR_LIMITS.scenarioDescriptionTokens,
      },
    ];
  }
  return blocks.map((block) => ({
    block: block.name,
    tokens: countText(block.text),
    cap: CREATOR_LIMITS.subjectBlockTokens,
  }));
}

/**
 * Admits at most `IMAGE_CARD_MAX_IN_FLIGHT` image card requests before any
 * body is read. The slot is released when the request answers without a
 * stream, or, once the handler takes it, when the stream's run ends.
 */
function imageCardAdmission() {
  let inFlight = 0;
  return createMiddleware<ImageCardEnv>(async (c, next) => {
    if (inFlight >= IMAGE_CARD_MAX_IN_FLIGHT) {
      return c.json({ error: "busy" as const }, 429, {
        "Retry-After": String(IMAGE_CARD_RETRY_AFTER_S),
      });
    }
    inFlight += 1;
    let held = true;
    let taken = false;
    const release = () => {
      if (held) inFlight -= 1;
      held = false;
    };
    c.set("imageCardSlot", () => {
      taken = true;
      return release;
    });
    try {
      await next();
    } finally {
      if (!taken) release();
    }
  });
}

/** One streamed call: its answer, kept in the request's memory, and how the call ended. */
interface CardCall {
  answer: string;
  /** The call failed, or the request's signal ended it. */
  failed: boolean;
  /** The error the call reported, when it did. */
  failure: CallFailure | undefined;
  finish: FinishReason | undefined;
}

/** Why a card run ended before its answer was checked. */
type CardCallEnd = Exclude<CreatorCardErrorCode, "too_large">;

/** A run that ended before its answer was checked, with a busy provider's wait. */
interface Ended {
  end: CardCallEnd;
  retryAfterS?: number;
}

/**
 * The end of an answer that is not checked: a failure, the output ceiling or
 * the filter. None when the answer finished normally and goes to its check.
 */
function cardCallEnd(
  { failed, failure, finish }: CardCall,
  signal: AbortSignal,
): Ended | undefined {
  if (failed) {
    const { code, ...wait } = failedCode(failure, signal);
    return { end: code, ...wait };
  }
  if (finish === "length") return { end: "cut" };
  if (finish === "content-filter") return { end: "filtered" };
  return undefined;
}

/**
 * A card written as both card routes write it: a call that ends unchecked
 * (`cardCallEnd`) ends the run. An answer that finished normally and fails
 * `check` is written once more in the same request, with the answer and its
 * correction sent back, when that still fits the window.
 */
async function writeCheckedCard<Checked extends { ok: boolean }>(options: {
  room: number;
  write: (messages: ModelMessage[], attempt: 1 | 2, room: number) => Promise<CardCall>;
  /** Earlier turns sent before `user` in both attempts: a brainstorm's lists and what followed them. */
  history?: ModelMessage[];
  /** The request's user turn: the description, or an image and its text. */
  user: ModelMessage;
  signal: AbortSignal;
  check: (answer: string) => Checked;
  /** The user turn after a rejected answer (core's `cardRetryPrompt`). */
  correction: (checked: Checked) => string;
  /** Recalculate space after adding the rejected answer and its correction. */
  retryRoom: (answer: string, correction: string) => number | null;
  /** The retry is starting. */
  onRetry: (checked: Checked) => void;
}): Promise<Ended | { end?: undefined; checked: Checked }> {
  const { write, user, signal, check, history = [] } = options;
  const first = await write([...history, user], 1, options.room);
  const firstEnd = cardCallEnd(first, signal);
  if (firstEnd !== undefined) return firstEnd;
  const checked = check(first.answer);
  if (checked.ok) return { checked };
  const correction = options.correction(checked);
  const room =
    first.answer.trim() === "" ? options.room : options.retryRoom(first.answer, correction);
  if (room === null) return { checked };
  // One more call in the same request: the answer and what it lacks go back to the model.
  // An empty answer (all of it reasoning, say) has nothing to correct, and an empty
  // assistant turn is one some backends refuse, so it is asked for again from the start.
  options.onRetry(checked);
  const second = await write(
    first.answer.trim() === ""
      ? [...history, user]
      : [
          ...history,
          user,
          { role: "assistant", content: first.answer },
          { role: "user", content: correction },
        ],
    2,
    room,
  );
  const secondEnd = cardCallEnd(second, signal);
  if (secondEnd !== undefined) return secondEnd;
  return { checked: check(second.answer) };
}

/** An image card's check: the validator's, then the stricter bar for a keep without review. */
type ImageCardCheck =
  | { ok: true; card: GeneratedCard }
  | { ok: false; problems: CardProblem[]; empty: string[] };

type ImageListener = (event: CreatorImageCardEvent) => void;
interface ImageJob {
  controller: AbortController;
  listeners: Set<ImageListener>;
  last?: CreatorImageCardEvent;
  done: Promise<void>;
}

// A retried upload joins the same owner's in-flight keep. Each stream has its
// own lifetime. Only the last disconnect cancels shared work early.
// A later join cannot extend the original job's deadline.
async function joinImageJob(
  jobs: Map<string, ImageJob>,
  id: string,
  listener: ImageListener,
  signal: AbortSignal,
  timeout: AbortSignal,
  run: (send: ImageListener, signal: AbortSignal) => Promise<void>,
) {
  if (signal.aborted) return listener({ type: "error", code: abortedCode(signal) });
  let job = jobs.get(id);
  if (!job || job.controller.signal.aborted) {
    const current: ImageJob = {
      controller: new AbortController(),
      listeners: new Set(),
      done: Promise.resolve(),
    };
    current.done = Promise.resolve()
      .then(() =>
        run(
          (event) => {
            current.last = event;
            for (const send of current.listeners) send(event);
          },
          AbortSignal.any([current.controller.signal, timeout]),
        ),
      )
      .finally(() => {
        if (jobs.get(id) === current) jobs.delete(id);
      });
    job = current;
    jobs.set(id, job);
  }
  job.listeners.add(listener);
  try {
    if (job.last) listener(job.last);
    await untilAborted(job.done, signal);
    if (signal.aborted && job.last?.type !== "error" && job.last?.type !== "result") {
      listener({ type: "error", code: abortedCode(signal) });
    }
  } finally {
    job.listeners.delete(listener);
    if (job.listeners.size === 0 && signal.aborted) {
      job.controller.abort(signal.reason);
      await job.done;
    }
  }
}

export function createCreatorApi(deps: CreatorDeps) {
  const { log, catalog, upstream, comfyui } = deps;
  const imageJobs = perUserMap<ImageJob>();

  /**
   * One streamed call, a card's, an image card's or a rework's, through a
   * model that reads a leading `<think>` block out as reasoning (upstream.ts),
   * so the answer's parser never sees it. The answer stays in this request's
   * memory; an in-stream error ends the call at once.
   */
  async function writeCard(options: {
    model: string;
    instructions: string;
    messages: ModelMessage[];
    purpose:
      | "creator.card"
      | "creator.classify"
      | "creator.brainstorm"
      | "creator.imageCard"
      | "rework";
    recorder: CallRecorder;
    room: number;
    retryRefusal: () => boolean;
    onReset?: () => void;
    /** The effort, narrowed to the model's (`effortSettings`); none sends the model default. */
    settings: CallSettings;
    /** The request's cache key, the same for its retry. */
    cacheKey: string;
    signal: AbortSignal;
    /** Which call of the request this is, for a route that retries. */
    attempt?: 1 | 2;
    /** The route's log events. */
    events: CallEvents;
    /** Text as written, for a route that streams it. */
    onText?: (text: string) => void;
    /** The model is reasoning, for a route that says so. */
    onReasoning?: () => void;
  }): Promise<CardCall> {
    const { model, attempt, signal } = options;
    while (!signal.aborted) {
      // Ends this call alone, at once, when the stream reports an error.
      const call = new AbortController();
      let failed = false;
      const logging = streamLogging(log, options.events, {
        model,
        ...(attempt === undefined ? {} : { attempt }),
      });
      const result = streamText({
        model: upstream.model(model, undefined, {
          recorder: options.recorder,
          purpose: options.purpose,
        }),
        instructions: options.instructions,
        messages: options.messages,
        maxOutputTokens: options.room,
        ...upstream.settings(options.settings, options.cacheKey),
        // Ends upstream work, retries' waits included, when the client disconnects or the
        // lifetime bound passes.
        abortSignal: AbortSignal.any([signal, call.signal]),
        ...logging.callbacks,
        onError: (event) => {
          failed = true;
          logging.callbacks.onError(event);
        },
      });
      let answer = "";
      let finish: FinishReason | undefined;
      try {
        for await (const part of result.stream) {
          if (part.type === "text-delta" && part.text !== "") {
            answer += part.text;
            options.onText?.(part.text);
          } else if (part.type === "reasoning-delta") {
            options.onReasoning?.();
          } else if (part.type === "finish") {
            finish = part.finishReason;
          } else if (part.type === "error") {
            logging.callbacks.onError(part);
            failed = true;
            call.abort();
            break;
          }
        }
      } catch (error) {
        failed = true;
        logging.callbacks.onError({ error });
      }
      const failure = logging.failure();
      if (
        !signal.aborted &&
        (finish === "content-filter" || failure?.upstream === "upstream_refused")
      ) {
        if (options.retryRefusal()) {
          options.onReset?.();
          continue;
        }
        return { answer: "", failed: false, failure, finish: "content-filter" };
      }
      return {
        answer,
        failed: failed || signal.aborted || (finish !== "stop" && finish !== "length"),
        failure,
        finish,
      };
    }
    return { answer: "", failed: true, failure: undefined, finish: undefined };
  }

  return new Hono<UserEnv>()
    .post(
      "/card",
      requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest),
      boundedBody(MAX_CREATOR_BODY_BYTES),
      zValidator("json", creatorCardRequestSchema, invalid),
      (c) => {
        const {
          kind,
          description,
          model,
          reasoning,
          personaId,
          cacheKey: groupKey,
        } = c.req.valid("json");
        // A persona deleted since it was chosen leaves {{user}} to the description, as in chat.
        const prompt = cardPrompt(
          description,
          chosenPersona(c.var.user.stores.personas, personaId),
        );
        const instructions = CARD_SYSTEM_PROMPTS[kind];
        // The run reads the requester's settings after the handler returned.
        const { stores, calibration } = c.var.user;
        const { settings } = stores;
        return eventStream<CreatorCardEvent>(
          c,
          creatorCardEventSchema,
          deps.stopping,
          { log, event: CARD_ERROR },
          async (send, signal, recorder) => {
            // An unknown window does not refuse: the catalog reports none for some models.
            const resolved = await resolveModel(catalog, model, settings.get(), signal);
            if (resolved === null) return send({ type: "error", code: abortedCode(signal) });
            const cacheKey = groupKey ?? requestCacheKey();
            const retryRefusal = upstream.refusalBudget(model);
            const available = (...retry: string[]) =>
              creatorRoom("card", resolved, calibration.get(model) ?? 1, [
                instructions,
                prompt,
                ...retry,
              ]);
            const room = available();
            if (room === null) {
              log.warn({ event: CARD_ERROR, model, errorClass: "PromptTooLarge" });
              return send({ type: "error", code: "too_large" });
            }

            const onReasoning = thinkingThrottle(send);
            const run = await writeCheckedCard({
              room,
              retryRoom: available,
              write: (messages, attempt, remaining) =>
                writeCard({
                  model,
                  instructions,
                  messages,
                  purpose: "creator.card",
                  recorder,
                  room: remaining,
                  retryRefusal,
                  onReset: () => send({ type: "reset" }),
                  // The effort as the model offers it, whatever the tab's catalog said.
                  settings: effortSettings(resolved.info, reasoning),
                  cacheKey,
                  signal,
                  attempt,
                  events: CARD_EVENTS,
                  onText: (text) => send({ type: "delta", text }),
                  onReasoning,
                }),
              user: { role: "user", content: prompt },
              signal,
              check: (answer) => validateCardAnswer(kind, answer),
              correction: (checked) => (checked.ok ? "" : cardRetryPrompt(checked.problems)),
              onRetry: (checked) => {
                if (!checked.ok) send({ type: "retry", problems: checked.problems });
              },
            });
            if (run.end !== undefined) {
              return send({ type: "error", code: run.end, ...waitOf(run) });
            }
            const { checked } = run;
            send(
              checked.ok
                ? {
                    type: "result",
                    validation: { ok: true },
                    tokens: blockTokens(kind, checked.card, checked.blocks),
                  }
                : {
                    type: "result",
                    validation: { ok: false, problems: checked.problems },
                    tokens: [],
                  },
            );
          },
        );
      },
    )
    .post(
      "/brainstorm",
      requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest),
      boundedBody(MAX_CREATOR_BODY_BYTES),
      zValidator("json", creatorBrainstormRequestSchema, invalid),
      (c) => {
        const { description, rounds, model, reasoning, ...request } = c.req.valid("json");
        // The run reads the requester's settings after the handler returned.
        const { stores, calibration } = c.var.user;
        const { settings } = stores;
        return eventStream<CreatorBrainstormEvent>(
          c,
          creatorBrainstormEventSchema,
          deps.stopping,
          { log, event: BRAINSTORM_ERROR },
          async (send, signal, recorder) => {
            // An unknown window does not refuse, as for a card: Describe shares the model picker.
            const resolved = await resolveModel(catalog, model, settings.get(), signal);
            if (resolved === null) {
              return send({ type: "error", code: abortedCode(signal) });
            }
            const { info } = resolved;
            const cacheKey = request.cacheKey ?? requestCacheKey();
            const callSettings = effortSettings(info, reasoning);
            const ratio = calibration.get(model) ?? 1;
            const tooLarge = () => {
              log.warn({ event: BRAINSTORM_ERROR, model, errorClass: "PromptTooLarge" });
              send({ type: "error", code: "too_large" });
            };

            // A first round reads the request as one of the three kinds; later ones name it.
            let kind = request.kind;
            if (kind === undefined) {
              const room = creatorRoom("classify", resolved, ratio, [
                BRAINSTORM_CLASSIFY_PROMPT,
                description,
              ]);
              if (room === null) return tooLarge();
              const call = await writeCard({
                model,
                instructions: BRAINSTORM_CLASSIFY_PROMPT,
                messages: [{ role: "user", content: description }],
                purpose: "creator.classify",
                recorder,
                room,
                retryRefusal: upstream.refusalBudget(model),
                settings: callSettings,
                cacheKey,
                signal,
                events: BRAINSTORM_CLASSIFY_EVENTS,
              });
              const ended = cardCallEnd(call, signal);
              if (ended !== undefined) {
                return send({ type: "error", code: ended.end, ...waitOf(ended) });
              }
              const read = parseBrainstormKind(call.answer);
              if (read === null) return send({ type: "error", code: "kind_unclear" });
              kind = read;
              send({ type: "kind", kind });
            }

            const instructions = BRAINSTORM_PROMPTS[kind];
            const turns = brainstormMessages(description, rounds, kind);
            const texts = [instructions, ...turns.map((turn) => turn.content)];
            const available = (...retry: string[]) =>
              creatorRoom("brainstorm", resolved, ratio, [...texts, ...retry]);
            const room = available();
            if (room === null) return tooLarge();
            const retryRefusal = upstream.refusalBudget(model);
            const history: ModelMessage[] = turns.slice(0, -1);
            // The last turn is always the player's: the request, or what followed the last list.
            const user: ModelMessage = {
              role: "user",
              content: turns.at(-1)?.content ?? description,
            };

            /*
             * Each attempt reads its own answer as it streams, so an idea is
             * sent as its line completes; its check reads the same text, so
             * the live and the final lists agree. The first attempt's list is
             * kept: a retry never ends with fewer ideas than it gave.
             */
            let reader = brainstormReader();
            let attempt: 1 | 2 = 1;
            let first: BrainstormOption[] = [];
            const sendIdeas = (accepted: BrainstormOption[]) => {
              const start = reader.options.length - accepted.length;
              for (const [at, option] of accepted.entries()) {
                send({ type: "option", index: start + at, option });
              }
            };
            const onReasoning = thinkingThrottle(send);
            const run = await writeCheckedCard({
              room,
              retryRoom: available,
              write: (messages, current, remaining) => {
                reader = brainstormReader();
                attempt = current;
                return writeCard({
                  model,
                  instructions,
                  messages,
                  purpose: "creator.brainstorm",
                  recorder,
                  room: remaining,
                  retryRefusal,
                  onReset: () => {
                    reader = brainstormReader();
                    send({ type: "reset" });
                  },
                  settings: callSettings,
                  cacheKey,
                  signal,
                  attempt: current,
                  events: BRAINSTORM_EVENTS,
                  onText: (text) => sendIdeas(reader.push(text)),
                  onReasoning,
                });
              },
              history,
              user,
              signal,
              check: (answer) => {
                // A last line without a newline completes here.
                sendIdeas(reader.end());
                const checked = parseBrainstormAnswer(answer);
                if (attempt === 1) first = checked.options;
                return checked;
              },
              correction: (checked) => brainstormRetryPrompt(checked.options.length),
              onRetry: () => send({ type: "retry" }),
            });
            if (run.end !== undefined) {
              // A retry that failed still leaves the first attempt's ideas.
              if (first.length > 0) return send({ type: "result", options: first });
              return send({ type: "error", code: run.end, ...waitOf(run) });
            }
            const last = run.checked.options;
            const best = last.length >= first.length ? last : first;
            if (best.length === 0) return send({ type: "error", code: "unusable" });
            send({ type: "result", options: best });
          },
        );
      },
    )
    .post(
      IMAGE_CARD_PATH,
      requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest),
      imageCardAdmission(),
      boundedBody(MAX_REQUEST_BYTES),
      zValidator("form", imageCardFormSchema, invalid),
      async (c) => {
        const { file, id, kind, notes, direction } = c.req.valid("form");
        // The requester's own instance: a kept character, and the retry that finds it, stay theirs.
        const { user } = c.var;
        const { characters, settings } = user.stores;
        // A prior keep may finish either before this attempt or while its upload decodes.
        const replay = async (send: ImageListener, name: string) => {
          // An earlier save whose flush failed is made durable before its result is named.
          try {
            await user.flushIfDirty();
          } catch (error) {
            log.error({ event: IMAGE_CARD_ERROR, errorClass: errorClass(error) });
            send({ type: "error", code: "save_failed" });
            return;
          }
          send({ type: "result", id, name });
        };
        const kept = characters.get(id);
        if (kept !== undefined) {
          return eventStream<CreatorImageCardEvent>(
            c,
            creatorImageCardEventSchema,
            deps.stopping,
            { log, event: IMAGE_CARD_ERROR },
            (send) => replay(send, kept.card.name),
          );
        }
        let portrait: Portrait;
        /** The model's copy: a small JPEG, since a full PNG can pass a proxy's request body limit. */
        let vision: Uint8Array;
        try {
          portrait = await toPortrait(await fileBytes(file));
          vision = await toVisionImage(portrait.png);
        } catch (error) {
          return imageRefused(c, log, IMAGE_CARD_ERROR, error);
        }
        const given = (field: string | undefined) =>
          field === undefined || field === "" ? null : field;
        const text = imageCardPrompt(kind, given(notes), given(direction));
        const release = c.get("imageCardSlot")();
        return eventStream<CreatorImageCardEvent>(
          c,
          creatorImageCardEventSchema,
          deps.stopping,
          { log, event: IMAGE_CARD_ERROR },
          async (listener, caller, recorder) => {
            try {
              await joinImageJob(
                imageJobs(user),
                id,
                listener,
                caller,
                c.get("requestTimeout"),
                async (send, signal) => {
                  const stopped = () => send({ type: "error", code: abortedCode(signal) });
                  const refuse = (
                    code: CreatorImageCardErrorCode,
                    errorClass: string,
                    model?: string,
                  ) => {
                    log.warn({
                      event: IMAGE_CARD_ERROR,
                      ...(model === undefined ? {} : { model }),
                      errorClass,
                    });
                    send({ type: "error", code });
                  };
                  try {
                    const savedCard = characters.get(id);
                    if (savedCard !== undefined) return replay(send, savedCard.card.name);
                    const saved = settings.get();
                    const { model } = saved;
                    if (model === null) return refuse("no_model", "NoModel");
                    const resolved = await resolveModel(catalog, model, saved, signal);
                    if (resolved === null) return stopped();
                    // A catalog silent on images proceeds with the image, as rework does.
                    if (resolved.info?.images === false) {
                      return refuse("text_only_model", "TextOnlyModel", model);
                    }
                    const { window } = resolved;
                    if (window === null) {
                      return refuse("context_window_unknown", "ContextWindowUnknown", model);
                    }
                    const available = (...retry: string[]) =>
                      creatorRoom(
                        "card",
                        resolved,
                        user.calibration.get(model) ?? 1,
                        [CARD_SYSTEM_PROMPTS[kind], text, ...retry],
                        REWORK_LIMITS.portraitTokens,
                      );
                    const room = available();
                    if (room === null) return refuse("too_large", "PromptTooLarge", model);
                    const retryRefusal = upstream.refusalBudget(model);

                    send({ type: "status", phase: "writing" });
                    const cacheKey = requestCacheKey();
                    const run = await writeCheckedCard<ImageCardCheck>({
                      room,
                      retryRoom: available,
                      write: (messages, attempt, remaining) =>
                        // No effort, and no text to the caller: the model writes at its default.
                        writeCard({
                          model,
                          instructions: CARD_SYSTEM_PROMPTS[kind],
                          messages,
                          purpose: "creator.imageCard",
                          recorder,
                          room: remaining,
                          retryRefusal,
                          settings: {},
                          cacheKey,
                          signal,
                          attempt,
                          events: IMAGE_CARD_EVENTS,
                        }),
                      // The vision copy of the stored portrait, as rework sends it.
                      user: userTurn(text, vision),
                      signal,
                      check: (answer) => {
                        const checked = validateCardAnswer(kind, answer);
                        if (!checked.ok)
                          return { ok: false, problems: checked.problems, empty: [] };
                        const empty = incompleteForAutomaticKeep(
                          kind,
                          checked.card,
                          checked.blocks,
                        );
                        return empty.length === 0
                          ? { ok: true, card: checked.card }
                          : { ok: false, problems: [], empty };
                      },
                      correction: (checked) =>
                        checked.ok ? "" : cardRetryPrompt(checked.problems, checked.empty),
                      onRetry: () => {
                        log.warn({ event: IMAGE_CARD_ERROR, model, errorClass: "UnusableAnswer" });
                        send({ type: "status", phase: "rewriting" });
                      },
                    });
                    /*
                     * The caller's codes: a filtered answer is a refusal, which ends as a
                     * failed call does; a cut one is an unusable card, never retried.
                     */
                    if (run.end === "filtered" || run.end === "upstream_refused")
                      return refuse("upstream", "ContentFiltered", model);
                    if (run.end === "upstream_quota")
                      return refuse("upstream", "QuotaExceeded", model);
                    if (run.end === "cut") return refuse("invalid_card", "AnswerCut", model);
                    if (run.end !== undefined) {
                      return send({ type: "error", code: run.end, ...waitOf(run) });
                    }
                    if (!run.checked.ok) return refuse("invalid_card", "UnusableAnswers", model);
                    send({ type: "status", phase: "saving" });
                    const fields = toSheetFields(kind, run.checked.card);
                    const card = applySheetPatch(blankCard(fields.name), fields);
                    if (!fitsNativeFile("ephemera.character", card))
                      return refuse("invalid_card", "CardTooLarge", model);
                    if (signal.aborted) return stopped();
                    let name: string;
                    try {
                      // The click in Atelier is the user's Keep: the card and its portrait become character data.
                      characters.create(card, portrait, id);
                      // A concurrent first request with this id may have saved first: name what exists, not this draft.
                      const stored = characters.get(id);
                      if (stored === undefined) throw new Error("character_missing");
                      name = stored.card.name;
                      // The result is relied on as kept: the encrypted file holds it before the result is sent.
                      await user.flushIfDirty();
                    } catch (error) {
                      // Also when the create committed and only the read-back or the flush failed.
                      log.error({
                        event: IMAGE_CARD_ERROR,
                        model,
                        errorClass: errorClass(error),
                      });
                      send({ type: "error", code: "save_failed" });
                      return;
                    }
                    send({ type: "result", id, name });
                  } catch (error) {
                    // Any other fault, such as a failed settings read: one typed error, logged by class.
                    log.error({ event: IMAGE_CARD_ERROR, errorClass: errorClass(error) });
                    send({ type: "error", code: "internal" });
                  }
                },
              );
            } finally {
              release();
            }
          },
        );
      },
    )
    .post(
      "/rework",
      requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest),
      boundedBody(MAX_REWORK_BODY_BYTES),
      zValidator("json", reworkRequestSchema, invalid),
      (c) => {
        const request = c.req.valid("json");
        const { model, characterId } = request;
        // The run reads the requester's stores after the handler returned.
        const { stores, calibration } = c.var.user;
        const { characters, personas, settings } = stores;
        return eventStream<ReworkEvent>(
          c,
          reworkEventSchema,
          deps.stopping,
          { log, event: REWORK_ERROR },
          async (send, signal, recorder) => {
            const refuse = (code: "not_found" | "context_window_unknown" | "too_large") => {
              const errorClass = {
                not_found: "CharacterNotFound",
                context_window_unknown: "ContextWindowUnknown",
                too_large: "PromptTooLarge",
              }[code];
              log.warn({ event: REWORK_ERROR, model, errorClass });
              send({ type: "error", code });
            };
            if (!characters.exists(characterId)) return refuse("not_found");
            // A persona deleted since it was chosen leaves {{user}} to the card, as in chat.
            const persona = chosenPersona(personas, request.personaId);
            const resolved = await resolveModel(catalog, model, settings.get(), signal);
            if (resolved === null) {
              send({ type: "error", code: abortedCode(signal) });
              return;
            }
            const { window } = resolved;
            if (window === null) return refuse("context_window_unknown");
            const reads = resolved.info?.images;
            // The vision copy of the stored PNG (images.ts), small enough for a proxy's body limit.
            const stored =
              request.portrait && reads !== false
                ? (await characters.portrait(characterId, "full"))?.bytes
                : undefined;
            const portrait = stored === undefined ? undefined : await toVisionImage(stored);
            const text = reworkPrompt(
              request.card,
              request.request,
              persona,
              portrait !== undefined,
            );
            // The collection's rework makes only the requested edits (schema.ts).
            const instructions = request.precise
              ? REWORK_PRECISE_SYSTEM_PROMPT
              : REWORK_SYSTEM_PROMPT;
            const room = creatorRoom(
              "rework",
              resolved,
              calibration.get(model) ?? 1,
              [instructions, text],
              portrait === undefined ? 0 : REWORK_LIMITS.portraitTokens,
            );
            if (room === null) return refuse("too_large");

            // The whole answer stays in this request's memory for the final check.
            const call = await writeCard({
              model,
              instructions,
              messages: [userTurn(text, portrait)],
              purpose: "rework",
              recorder,
              room,
              retryRefusal: upstream.refusalBudget(model),
              onReset: () => send({ type: "reset" }),
              settings: effortSettings(resolved.info, request.reasoning),
              cacheKey: request.cacheKey ?? requestCacheKey(),
              signal,
              events: REWORK_EVENTS,
              onText: (text) => send({ type: "delta", text }),
            });
            if (call.failed) return send({ type: "error", ...failedCode(call.failure, signal) });
            if (call.finish === "content-filter")
              return send({ type: "error", code: "upstream_refused" });
            /** The model hit its output ceiling, even between two change blocks. */
            const cut = call.finish === "length";
            const { answer } = call;
            const { problems } = parseReworkAnswer(answer);
            send({
              type: "result",
              problems:
                cut && !problems.includes("incomplete") ? ["incomplete", ...problems] : problems,
            });
          },
        );
      },
    )
    .post(
      "/art",
      requestLifetime(ART_TIMEOUT_MS, deps.onStreamingRequest),
      boundedBody(MAX_CREATOR_BODY_BYTES),
      zValidator("json", creatorArtRequestSchema, invalid),
      (c) => {
        const { kind, composition, look, model, reasoning, source, direction, reference, ...body } =
          c.req.valid("json");
        // A Scenario poster has no catalogue; an explicit look is dropped as composition is for other kinds.
        const chosenLook = kind === "scenario" ? null : (look ?? null);
        // The run reads the requester's own stores after the handler returned.
        const { characters } = c.var.user.stores;
        const saved = c.var.user.stores.settings.get();
        const workflow = admittedWorkflow(deps.catalogFor(c), body.workflow, saved.comfyuiWorkflow);
        if (workflow === undefined) return invalidRequest(c);
        return artEventStream(c, deps.stopping, { log, event: ART_ERROR }, (send, signal) =>
          paint(deps, {
            event: "creator.art",
            cacheKey: body.cacheKey,
            ratio: c.var.user.calibration.get(model) ?? 1,
            model,
            reasoning,
            settings: saved,
            workflow,
            count: CREATOR_ART.count,
            /*
             * A reference loads the character's stored portrait from the
             * requester's own instance, so another user's id finds nothing. A
             * text-only model, or a portrait removed since, paints without it.
             */
            source: (info) => {
              if (reference !== undefined && !characters.exists(reference.characterId)) {
                return "not_found";
              }
              return {
                ...(reference === undefined || info?.images === false
                  ? {}
                  : {
                      portrait: async () =>
                        (await characters.portrait(reference.characterId, "full"))?.bytes,
                    }),
                instructions: artMetaprompt(workflow.family, kind, composition),
                requirements: coverRequirements(kind, source, !!direction),
                kind,
                ...(composition === undefined ? {} : { composition }),
                text: (portrait) =>
                  artPrompt(
                    source,
                    direction ?? null,
                    portrait,
                    chosenLook,
                    workflow.family,
                    kind,
                    composition,
                  ),
              };
            },
            send,
            signal,
          }),
        );
      },
    )
    .get("/art/status", zValidator("query", creatorArtStatusQuerySchema, invalid), async (c) => {
      const saved = c.var.user.stores.settings.get();
      const baseUrl = saved.comfyuiBaseUrl;
      const catalog = deps.catalogFor(c);
      const id = catalog.requested(c.req.valid("query").workflow, saved.comfyuiWorkflow);
      if (id === undefined) return invalidRequest(c);
      // A blocked workflow answers `missing` with its blocked classes, never refused.
      const workflow = catalog.get(id);
      const status: CreatorArtStatus =
        comfyuiBaseStatus(baseUrl, comfyui) ??
        artStatus(await comfyui.status({ baseUrl, workflow, signal: c.req.raw.signal }));
      if (status.state === "unavailable") {
        log.warn({ event: "creator.art.status", errorClass: status.reason });
      }
      return c.json(creatorArtStatusSchema.parse(status), 200);
    })
    .get("/art/workflows", (c) => c.json(deps.catalogFor(c).list, 200));
}
