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
  type CallPurpose,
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
  type ReasoningEffort,
  type ReworkEvent,
  reworkEventSchema,
  reworkPrompt,
  reworkRequestSchema,
  toSheetFields,
  validateCardAnswer,
  withoutUndefined,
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
import { type CreatorTask, creatorRoom } from "./creator-budget.ts";
import { toPortrait, toVisionImage } from "./images.ts";
import { boundedBody, requestLifetime, untilAborted } from "./lifetime.ts";
import { errorClass } from "./log.ts";
import { IMAGE_CARD_PATH } from "./paths.ts";
import type { Portrait, UserInstance } from "./persistence/store.ts";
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
  callEvents,
  effortSettings,
  type ModelRouteDeps,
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
 * What the creator's and the scene's routes take. The requester's stores
 * (user.ts) give a card request's persona, whose text goes to the model as
 * written, macros included; a rework's character, which must still exist and
 * whose stored portrait may go to the model; an image card's character, which
 * is created there; and the settings.
 */
export interface CreatorDeps extends ModelRouteDeps, ArtDeps {
  /** The requester's workflows and the server's, built for each request (api.ts). */
  catalogFor: CatalogFor;
  /** The process is stopping (index.ts): every creator run ends, and ComfyUI cleanup follows. */
  stopping?: AbortSignal | undefined;
}

/** Each route's log events; its `error` is the one name for every failure it logs. */
const CARD = callEvents("creator.card");
const IMAGE_CARD = callEvents("creator.image_card");
const BRAINSTORM = callEvents("creator.brainstorm");
/** The brainstorm's classifier call logs apart from its list calls. */
const CLASSIFY = callEvents("creator.brainstorm.classify", "creator.brainstorm");
const REWORK = callEvents("creator.rework");
const ART = callEvents("creator.art");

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

/** An answer that finished normally, and what its check made of it. */
interface Written<Checked> {
  end?: undefined;
  checked: Checked;
  answer: string;
}

/**
 * A card written as every card route writes it: a call that ends unchecked
 * (`cardCallEnd`) ends the run. An answer that finished normally and fails
 * `check` is written once more in the same request, with the answer and its
 * correction sent back, when that still fits the window.
 */
async function writeCheckedCard<Checked extends { ok: boolean }>(options: {
  /** The request's turns: earlier ones, then the description, or an image and its text. */
  turns: ModelMessage[];
  room: number;
  write: (messages: ModelMessage[], room: number, attempt: 1 | 2) => Promise<CardCall>;
  signal: AbortSignal;
  check: (answer: string) => Checked;
  /** The user turn after a rejected answer (core's `cardRetryPrompt`). */
  correction: (checked: Checked) => string;
  /** Recalculate space after adding the rejected answer and its correction. */
  retryRoom: (answer: string, correction: string) => number | null;
  /** The retry is starting. */
  onRetry: (checked: Checked) => void;
}): Promise<Ended | Written<Checked>> {
  const { turns, room } = options;
  const write = async (
    messages: ModelMessage[],
    left: number,
    attempt: 1 | 2,
  ): Promise<Ended | Written<Checked>> => {
    const call = await options.write(messages, left, attempt);
    const { answer } = call;
    return cardCallEnd(call, options.signal) ?? { checked: options.check(answer), answer };
  };
  const first = await write(turns, room, 1);
  if (first.end !== undefined || first.checked.ok) return first;
  const { checked, answer } = first;
  // An empty answer (all of it reasoning, say) has nothing to correct, and an empty
  // assistant turn is one some backends refuse, so it is asked for again from the start.
  const blank = answer.trim() === "";
  const content = options.correction(checked);
  const left = blank ? room : options.retryRoom(answer, content);
  if (left === null) return first;
  options.onRetry(checked);
  const corrected: ModelMessage[] = [
    ...turns,
    { role: "assistant", content: answer },
    { role: "user", content },
  ];
  return write(blank ? turns : corrected, left, 2);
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
  const { log, catalog, upstream, comfyui, stopping } = deps;
  const imageJobs = perUserMap<ImageJob>();
  const lifetime = requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest);

  /**
   * One JSON event per line (`streamedResponse`), each checked against its
   * core schema before it is written. Cancelling the body (the client went
   * away) aborts `run`'s signal, as do the request's deadline and the process
   * stopping. Runs send a typed error for every failure they expect, saving
   * included; only an event that fails its schema, or an unexpected throw such
   * as a failed store read, ends the stream as `invalid_event`, logged under
   * the route's own error event, class only.
   */
  function eventStream<Event extends { type: string }>(
    c: StreamContext,
    schema: z.ZodType<Event>,
    route: CallEvents,
    run: (
      send: (event: Event) => void,
      signal: AbortSignal,
      recorder: CallRecorder,
    ) => Promise<void>,
  ): Response {
    const { cancelled, signal } = streamSignal(c, stopping);
    const recorder = callRecorder();
    const options = {
      contentType: "application/x-ndjson; charset=utf-8",
      cancelled,
      failure: { log, event: route.error, code: "invalid_event" },
    };
    return streamedResponse(c, options, (write) => {
      const send = (event: Event) => {
        // Atelier consumes a separate, strict wire format with no receipts.
        const receipt =
          route !== IMAGE_CARD && (event.type === "error" || event.type === "result")
            ? { accounting: recorder.snapshot() }
            : {};
        write(`${JSON.stringify(schema.parse({ ...event, ...receipt }))}\n`);
      };
      return run(send, signal, recorder);
    });
  }

  /**
   * A request's model for its calls: what the catalog says of it, the room an
   * answer has beside given texts, and `writer`, its calls. Null once `signal`
   * ended the request.
   */
  async function modelRun(
    user: UserInstance,
    request: {
      model: string;
      /** The effort, narrowed to the model's whatever the tab's catalog said; none sends the model default. */
      reasoning?: ReasoningEffort | undefined;
      /** The request's cache key, the same for its retry. */
      cacheKey?: string | undefined;
    },
    signal: AbortSignal,
    recorder: CallRecorder,
  ) {
    const { model } = request;
    const resolved = await resolveModel(catalog, model, user.stores.settings.get(), signal);
    if (resolved === null) return null;
    const ratio = user.calibration.get(model) ?? 1;
    const settings = upstream.settings(
      effortSettings(resolved.info, request.reasoning),
      request.cacheKey ?? requestCacheKey(),
    );

    /**
     * Streamed calls, a card's, an image card's or a rework's, through a
     * model that reads a leading `<think>` block out as reasoning (upstream.ts),
     * so the answer's parser never sees it. The answer stays in this request's
     * memory; an in-stream error ends the call at once. A refused call is
     * written again while the writer's one refusal budget lasts.
     */
    const writer = (options: {
      instructions: string;
      purpose: CallPurpose;
      events: CallEvents;
      /** Text as written, for a route that streams it. */
      onText?: (text: string) => void;
      /** The model is reasoning, for a route that says so. */
      onReasoning?: () => void;
      /** What was written so far is dropped: the call starts again. */
      onReset?: () => void;
    }) => {
      const retryRefusal = upstream.refusalBudget(model);
      return async (messages: ModelMessage[], room: number, attempt?: 1 | 2): Promise<CardCall> => {
        while (!signal.aborted) {
          // Ends this call alone, at once, when the stream reports an error.
          const call = new AbortController();
          const logging = streamLogging(log, options.events, withoutUndefined({ model, attempt }));
          const { onError } = logging.callbacks;
          const result = streamText({
            model: upstream.model(model, undefined, { recorder, purpose: options.purpose }),
            instructions: options.instructions,
            messages,
            maxOutputTokens: room,
            ...settings,
            // Ends upstream work, retries' waits included, when the client disconnects or the
            // lifetime bound passes.
            abortSignal: AbortSignal.any([signal, call.signal]),
            ...logging.callbacks,
          });
          let answer = "";
          let finish: FinishReason | undefined;
          try {
            for await (const part of result.stream) {
              if (part.type === "text-delta" && part.text !== "") {
                answer += part.text;
                options.onText?.(part.text);
              } else if (part.type === "reasoning-delta") options.onReasoning?.();
              else if (part.type === "finish") finish = part.finishReason;
              else if (part.type === "error") {
                onError(part);
                call.abort();
                break;
              }
            }
          } catch (error) {
            onError({ error });
          }
          const failure = logging.failure();
          const refused = finish === "content-filter" || failure?.upstream === "upstream_refused";
          if (!refused || signal.aborted) {
            const finished = finish === "stop" || finish === "length";
            const failed = failure !== undefined || signal.aborted || !finished;
            return { answer, failed, failure, finish };
          }
          if (!retryRefusal())
            return { answer: "", failed: false, failure, finish: "content-filter" };
          options.onReset?.();
        }
        return { answer: "", failed: true, failure: undefined, finish: undefined };
      };
    };
    return {
      ...resolved,
      room: (task: CreatorTask, texts: readonly string[], extraTokens?: number) =>
        creatorRoom(task, resolved, ratio, texts, extraTokens),
      writer,
    };
  }

  return new Hono<UserEnv>()
    .post(
      "/card",
      lifetime,
      boundedBody(MAX_CREATOR_BODY_BYTES),
      zValidator("json", creatorCardRequestSchema, invalid),
      (c) => {
        const { kind, description, personaId, ...request } = c.req.valid("json");
        const { user } = c.var;
        // A persona deleted since it was chosen leaves {{user}} to the description, as in chat.
        const prompt = cardPrompt(description, chosenPersona(user.stores.personas, personaId));
        const instructions = CARD_SYSTEM_PROMPTS[kind];
        return eventStream<CreatorCardEvent>(
          c,
          creatorCardEventSchema,
          CARD,
          async (send, signal, recorder) => {
            // An unknown window does not refuse: the catalog reports none for some models.
            const model = await modelRun(user, request, signal, recorder);
            if (model === null) return send({ type: "error", code: abortedCode(signal) });
            const available = (...retry: string[]) =>
              model.room("card", [instructions, prompt, ...retry]);
            const room = available();
            if (room === null) {
              log.warn({ event: CARD.error, model: request.model, errorClass: "PromptTooLarge" });
              return send({ type: "error", code: "too_large" });
            }
            const run = await writeCheckedCard({
              turns: [{ role: "user", content: prompt }],
              room,
              retryRoom: available,
              write: model.writer({
                instructions,
                purpose: "creator.card",
                events: CARD,
                onReset: () => send({ type: "reset" }),
                onText: (text) => send({ type: "delta", text }),
                onReasoning: thinkingThrottle(send),
              }),
              signal,
              check: (answer) => validateCardAnswer(kind, answer),
              correction: (checked) => (checked.ok ? "" : cardRetryPrompt(checked.problems)),
              onRetry: (checked) => {
                if (!checked.ok) send({ type: "retry", problems: checked.problems });
              },
            });
            if (run.end !== undefined)
              return send({ type: "error", code: run.end, ...waitOf(run) });
            const { checked } = run;
            send({
              type: "result",
              validation: checked.ok ? { ok: true } : { ok: false, problems: checked.problems },
              tokens: checked.ok ? blockTokens(kind, checked.card, checked.blocks) : [],
            });
          },
        );
      },
    )
    .post(
      "/brainstorm",
      lifetime,
      boundedBody(MAX_CREATOR_BODY_BYTES),
      zValidator("json", creatorBrainstormRequestSchema, invalid),
      (c) => {
        const { description, rounds, ...request } = c.req.valid("json");
        const { user } = c.var;
        return eventStream<CreatorBrainstormEvent>(
          c,
          creatorBrainstormEventSchema,
          BRAINSTORM,
          async (send, signal, recorder) => {
            // An unknown window does not refuse, as for a card: Describe shares the model picker.
            const model = await modelRun(user, request, signal, recorder);
            if (model === null) return send({ type: "error", code: abortedCode(signal) });
            const tooLarge = () => {
              const errorClass = "PromptTooLarge";
              log.warn({ event: BRAINSTORM.error, model: request.model, errorClass });
              send({ type: "error", code: "too_large" });
            };

            // A first round reads the request as one of the three kinds; later ones name it.
            let { kind } = request;
            if (kind === undefined) {
              const instructions = BRAINSTORM_CLASSIFY_PROMPT;
              const room = model.room("classify", [instructions, description]);
              if (room === null) return tooLarge();
              const classify = model.writer({
                instructions,
                purpose: "creator.classify",
                events: CLASSIFY,
              });
              const call = await classify([{ role: "user", content: description }], room);
              const ended = cardCallEnd(call, signal);
              if (ended !== undefined)
                return send({ type: "error", code: ended.end, ...waitOf(ended) });
              const read = parseBrainstormKind(call.answer);
              if (read === null) return send({ type: "error", code: "kind_unclear" });
              kind = read;
              send({ type: "kind", kind });
            }

            const instructions = BRAINSTORM_PROMPTS[kind];
            // The last turn is always the player's: the request, or what followed the last list.
            const turns = brainstormMessages(description, rounds, kind);
            const texts = [instructions, ...turns.map((turn) => turn.content)];
            const available = (...retry: string[]) =>
              model.room("brainstorm", [...texts, ...retry]);
            const room = available();
            if (room === null) return tooLarge();

            /*
             * Each attempt reads its own answer as it streams, so an idea is
             * sent as its line completes; its check reads the same text, so
             * the live and the final lists agree. The first attempt's list is
             * kept: a retry never ends with fewer ideas than it gave.
             */
            let reader = brainstormReader();
            let first: BrainstormOption[] | undefined;
            const sendIdeas = (accepted: BrainstormOption[]) => {
              const start = reader.options.length - accepted.length;
              for (const [at, option] of accepted.entries()) {
                send({ type: "option", index: start + at, option });
              }
            };
            const run = await writeCheckedCard({
              turns,
              room,
              retryRoom: available,
              write: model.writer({
                instructions,
                purpose: "creator.brainstorm",
                events: BRAINSTORM,
                onReset: () => {
                  reader = brainstormReader();
                  send({ type: "reset" });
                },
                onText: (text) => sendIdeas(reader.push(text)),
                onReasoning: thinkingThrottle(send),
              }),
              signal,
              check: (answer) => {
                // A last line without a newline completes here.
                sendIdeas(reader.end());
                const checked = parseBrainstormAnswer(answer);
                first ??= checked.options;
                return checked;
              },
              correction: (checked) => brainstormRetryPrompt(checked.options.length),
              onRetry: () => {
                reader = brainstormReader();
                send({ type: "retry" });
              },
            });
            // A retry that failed, or gave fewer, still leaves the first attempt's ideas.
            const last = run.end === undefined ? run.checked.options : [];
            const options = first !== undefined && first.length > last.length ? first : last;
            if (options.length > 0) return send({ type: "result", options });
            if (run.end === undefined) return send({ type: "error", code: "unusable" });
            send({ type: "error", code: run.end, ...waitOf(run) });
          },
        );
      },
    )
    .post(
      IMAGE_CARD_PATH,
      lifetime,
      imageCardAdmission(),
      boundedBody(MAX_REQUEST_BYTES),
      zValidator("form", imageCardFormSchema, invalid),
      async (c) => {
        const { file, id, kind, notes, direction } = c.req.valid("form");
        // The requester's own instance: a kept character, and the retry that finds it, stay theirs.
        const { user } = c.var;
        const { characters, settings } = user.stores;
        /** The kept card's result, once the encrypted file holds it; `model` when this run wrote it. */
        const keep = async (send: ImageListener, save: () => string, model?: string) => {
          try {
            const name = save();
            await user.flushIfDirty();
            send({ type: "result", id, name });
          } catch (error) {
            // Also when the save committed and only its read-back or the flush failed.
            const failed = { model, errorClass: errorClass(error) };
            log.error({ event: IMAGE_CARD.error, ...withoutUndefined(failed) });
            send({ type: "error", code: "save_failed" });
          }
        };
        // A prior keep may finish either before this attempt or while its upload decodes.
        const kept = characters.get(id)?.card.name;
        if (kept !== undefined) {
          return eventStream(c, creatorImageCardEventSchema, IMAGE_CARD, (send) =>
            keep(send, () => kept),
          );
        }
        let portrait: Portrait;
        /** The model's copy: a small JPEG, since a full PNG can pass a proxy's request body limit. */
        let vision: Uint8Array;
        try {
          portrait = await toPortrait(await fileBytes(file));
          vision = await toVisionImage(portrait.png);
        } catch (error) {
          return imageRefused(c, log, IMAGE_CARD.error, error);
        }
        const text = imageCardPrompt(kind, notes || null, direction || null);
        const instructions = CARD_SYSTEM_PROMPTS[kind];

        const write = async (send: ImageListener, signal: AbortSignal, recorder: CallRecorder) => {
          const saved = characters.get(id)?.card.name;
          if (saved !== undefined) return keep(send, () => saved);
          const { model } = settings.get();
          const refuse = (code: CreatorImageCardErrorCode, errorClass: string) => {
            const named = model === null ? {} : { model };
            log.warn({ event: IMAGE_CARD.error, ...named, errorClass });
            send({ type: "error", code });
          };
          if (model === null) return refuse("no_model", "NoModel");
          // No effort, and no text to the caller: the model writes at its default.
          const writing = await modelRun(user, { model }, signal, recorder);
          const stopped = () => send({ type: "error", code: abortedCode(signal) });
          if (writing === null) return stopped();
          // A catalog silent on images proceeds with the image, as rework does.
          if (writing.info?.images === false) return refuse("text_only_model", "TextOnlyModel");
          if (writing.window === null)
            return refuse("context_window_unknown", "ContextWindowUnknown");
          const available = (...retry: string[]) =>
            writing.room("card", [instructions, text, ...retry], REWORK_LIMITS.portraitTokens);
          const room = available();
          if (room === null) return refuse("too_large", "PromptTooLarge");
          send({ type: "status", phase: "writing" });
          const run = await writeCheckedCard<ImageCardCheck>({
            // The vision copy of the stored portrait, as rework sends it.
            turns: [userTurn(text, vision)],
            room,
            retryRoom: available,
            write: writing.writer({
              instructions,
              purpose: "creator.imageCard",
              events: IMAGE_CARD,
            }),
            signal,
            check: (answer) => {
              const checked = validateCardAnswer(kind, answer);
              if (!checked.ok) return { ok: false, problems: checked.problems, empty: [] };
              const empty = incompleteForAutomaticKeep(kind, checked.card, checked.blocks);
              return empty.length === 0
                ? { ok: true, card: checked.card }
                : { ok: false, problems: [], empty };
            },
            correction: (checked) =>
              checked.ok ? "" : cardRetryPrompt(checked.problems, checked.empty),
            onRetry: () => {
              log.warn({ event: IMAGE_CARD.error, model, errorClass: "UnusableAnswer" });
              send({ type: "status", phase: "rewriting" });
            },
          });
          /*
           * The caller's codes: a filtered answer is a refusal, which ends as a
           * failed call does; a cut one is an unusable card, never retried.
           */
          if (run.end === "filtered" || run.end === "upstream_refused")
            return refuse("upstream", "ContentFiltered");
          if (run.end === "upstream_quota") return refuse("upstream", "QuotaExceeded");
          if (run.end === "cut") return refuse("invalid_card", "AnswerCut");
          if (run.end !== undefined) return send({ type: "error", code: run.end, ...waitOf(run) });
          if (!run.checked.ok) return refuse("invalid_card", "UnusableAnswers");
          send({ type: "status", phase: "saving" });
          const fields = toSheetFields(kind, run.checked.card);
          const card = applySheetPatch(blankCard(fields.name), fields);
          if (!fitsNativeFile("ephemera.character", card))
            return refuse("invalid_card", "CardTooLarge");
          if (signal.aborted) return stopped();
          // The click in Atelier is the user's Keep: the card and its portrait become character data.
          const save = () => {
            characters.create(card, portrait, id);
            // A concurrent first request with this id may have saved first: name what exists, not this draft.
            const stored = characters.get(id);
            if (stored === undefined) throw new Error("character_missing");
            return stored.card.name;
          };
          return keep(send, save, model);
        };

        const release = c.get("imageCardSlot")();
        return eventStream(
          c,
          creatorImageCardEventSchema,
          IMAGE_CARD,
          async (listener, caller, recorder) => {
            const run = (send: ImageListener, signal: AbortSignal) =>
              write(send, signal, recorder).catch((error: unknown) => {
                // Any other fault, such as a failed settings read: one typed error, logged by class.
                log.error({ event: IMAGE_CARD.error, errorClass: errorClass(error) });
                send({ type: "error", code: "internal" });
              });
            const timeout = c.get("requestTimeout");
            await joinImageJob(imageJobs(user), id, listener, caller, timeout, run).finally(
              release,
            );
          },
        );
      },
    )
    .post(
      "/rework",
      lifetime,
      boundedBody(MAX_REWORK_BODY_BYTES),
      zValidator("json", reworkRequestSchema, invalid),
      (c) => {
        const request = c.req.valid("json");
        const { characterId } = request;
        const { user } = c.var;
        const { characters, personas } = user.stores;
        return eventStream<ReworkEvent>(
          c,
          reworkEventSchema,
          REWORK,
          async (send, signal, recorder) => {
            const refuse = (
              code: "not_found" | "context_window_unknown" | "too_large",
              errorClass: string,
            ) => {
              log.warn({ event: REWORK.error, model: request.model, errorClass });
              send({ type: "error", code });
            };
            if (!characters.exists(characterId)) return refuse("not_found", "CharacterNotFound");
            // A persona deleted since it was chosen leaves {{user}} to the card, as in chat.
            const persona = chosenPersona(personas, request.personaId);
            const model = await modelRun(user, request, signal, recorder);
            if (model === null) return send({ type: "error", code: abortedCode(signal) });
            if (model.window === null)
              return refuse("context_window_unknown", "ContextWindowUnknown");
            // The vision copy of the stored PNG (images.ts), small enough for a proxy's body limit.
            const stored =
              request.portrait && model.info?.images !== false
                ? (await characters.portrait(characterId, "full"))?.bytes
                : undefined;
            const portrait = stored && (await toVisionImage(stored));
            const text = reworkPrompt(request.card, request.request, persona, !!portrait);
            // The collection's rework makes only the requested edits (schema.ts).
            const instructions = request.precise
              ? REWORK_PRECISE_SYSTEM_PROMPT
              : REWORK_SYSTEM_PROMPT;
            const portraitTokens = portrait ? REWORK_LIMITS.portraitTokens : 0;
            const room = model.room("rework", [instructions, text], portraitTokens);
            if (room === null) return refuse("too_large", "PromptTooLarge");

            // The whole answer stays in this request's memory for the final check.
            const write = model.writer({
              instructions,
              purpose: "rework",
              events: REWORK,
              onReset: () => send({ type: "reset" }),
              onText: (text) => send({ type: "delta", text }),
            });
            const call = await write([userTurn(text, portrait)], room);
            if (call.failed) return send({ type: "error", ...failedCode(call.failure, signal) });
            if (call.finish === "content-filter")
              return send({ type: "error", code: "upstream_refused" });
            const { problems } = parseReworkAnswer(call.answer);
            // The model hit its output ceiling, even between two change blocks.
            const cut = call.finish === "length" && !problems.includes("incomplete");
            send({ type: "result", problems: cut ? ["incomplete", ...problems] : problems });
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
        return artEventStream(c, stopping, { log, event: ART.error }, (send, signal) =>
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
