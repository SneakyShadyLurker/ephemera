import {
  type CallAccounting,
  CHAT_DATA_PARTS,
  callAccountingSchema,
  type GenerateRequest,
  type InspectedPrompt,
  inspectedPromptSchema,
  MAX_RETRY_AFTER_S,
  type PreviewRequest,
  previewResponseSchema,
  promptUsageSchema,
  REPLY_HELD_HEADER,
  type RefusalCode,
  refusalCodeSchema,
  streamFailureSchema,
  UPSTREAM_FAILURES,
  type UpstreamFailure,
} from "@ephemera/core";
import {
  isReasoningUIPart,
  isTextUIPart,
  JSONParseError,
  parseJsonEventStream,
  readUIMessageStream,
  TypeValidationError,
  type UIMessageChunk,
  UIMessageStreamError,
  uiMessageChunkSchema,
} from "ai";
import { z } from "zod";
import { api } from "../api.ts";
import { refusedBeforeCall } from "../model-call.ts";
import { IdentityChanged } from "../signin/identity.ts";
import { SignedOut, signIn } from "../signin/signin.ts";
import {
  type HeldStreamDeps,
  heldStream,
  hiddenSince,
  pageReturn,
  type Reattached,
  reattached,
  SILENCE_MS,
} from "./held-stream.ts";

const refusalSchema = z.object({ error: refusalCodeSchema });

/**
 * `provider`: the stream carried the provider's error event; `stream`: the body broke off or
 * ended without the server's finish (the connection dropped); `unreadable`: a chunk or data
 * part failed validation, or the chunks did not make a message.
 */
type FailureReason =
  | "http"
  | "provider"
  | "stream"
  | "unreadable"
  | "aborted"
  | "refused"
  | "signed_out";

export class GenerationError extends Error {
  override name = "GenerationError";
  readonly reason: FailureReason;
  readonly code: RefusalCode | undefined;
  /** The stream said the model's provider stayed busy through the server's retries, or is signed out. */
  readonly upstream: UpstreamFailure | undefined;
  readonly retryAfterS: number | undefined;
  constructor(
    reason: FailureReason,
    code?: RefusalCode,
    upstream?: UpstreamFailure,
    retryAfterS?: number,
  ) {
    super(`Generation failed (${reason})`);
    this.reason = reason;
    this.code = code;
    this.upstream = upstream;
    this.retryAfterS = retryAfterS;
  }
}

/** Provider-ended partial replies, using the SDK's exact finish reason spelling. */
export type PartialReplyFinishReason = "length" | "content-filter";

/** The reply so far, with the exact prompt sent and, at the end, the model's own count. */
export interface ReplyUpdate {
  /** The previous attempt was refused. Discard its content and timings. */
  reset?: true;
  accounting?: CallAccounting;
  text: string;
  /** A provider-ended partial reply; exact SDK spelling, separate from transport failure. */
  finishReason?: PartialReplyFinishReason;
  /**
   * The model's reasoning so far; chat content, shown apart. It goes back to
   * the model only when the prompt preset's Add to Prompts says so.
   */
  reasoning?: string;
  prompt?: InspectedPrompt;
  inputTokens?: number;
  /** Of `inputTokens`, how many the provider read from its prompt cache. */
  cachedTokens?: number;
  cacheWriteTokens?: number;
  /** What the model wrote, when the provider says. */
  outputTokens?: number;
  /** Of `outputTokens`, how many were reasoning, when the provider says. */
  reasoningTokens?: number;
}

/** The stream arrived but could not be read: bad JSON, a chunk or data part off its schema, or chunks out of order. */
const isUnreadable = (error: unknown) =>
  JSONParseError.isInstance(error) ||
  TypeValidationError.isInstance(error) ||
  UIMessageStreamError.isInstance(error) ||
  error instanceof z.ZodError;

async function refusal(response: Response): Promise<RefusalCode | undefined> {
  const parsed = refusalSchema.safeParse(await response.json().catch(() => undefined));
  return parsed.success ? parsed.data.error : undefined;
}

/** Resolves once the tab is signed in again; rejects when `signal` aborts. */
function signedInAgain(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (end: () => void) => {
      unsubscribe();
      signal.removeEventListener("abort", aborted);
      end();
    };
    const aborted = () => settle(() => reject(signal.reason));
    const unsubscribe = signIn.store.subscribe(() => {
      if (signIn.signedIn()) settle(resolve);
    });
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
    else if (signIn.signedIn()) settle(resolve);
  });
}

/**
 * How long the server may take to answer a request for a held reply. It
 * answers from memory at once, so longer means the request or its answer was
 * lost on the way (a phone's network coming back) and it is asked again.
 */
export const RESUME_ANSWER_MS = 10_000;

/**
 * `send`'s answer, given up when none came within `ms`. Only the wait for
 * the answer is bounded: a stream it carries ends with `signal` alone.
 */
async function answeredWithin<T>(
  ms: number,
  signal: AbortSignal,
  send: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const unanswered = new AbortController();
  const timer = setTimeout(() => unanswered.abort(new TypeError("The server did not answer")), ms);
  try {
    return await send(AbortSignal.any([signal, unanswered.signal]));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks the server for the rest of the reply it holds under `streamId`
 * (`heldStream`). A sign-in that ran out while the tab was away is waited
 * for, so the reply is read on once the session is back; another user's
 * session ends it.
 */
async function reattach(
  streamId: string,
  offset: number,
  signal: AbortSignal,
): Promise<Reattached> {
  for (;;) {
    let response: Awaited<ReturnType<typeof api.chat.resume.$post>>;
    try {
      response = await answeredWithin(RESUME_ANSWER_MS, signal, (asking) =>
        api.chat.resume.$post({ json: { streamId, offset } }, { init: { signal: asking } }),
      );
    } catch (error) {
      if (error instanceof IdentityChanged) return "gone";
      if (!(error instanceof SignedOut)) throw error;
      // Refused for an older sign-in: asked again at once.
      if (!error.stale) await signedInAgain(signal);
      continue;
    }
    if (response.status === 204) return "complete";
    if (response.ok && response.body !== null) return response.body;
    // A proxy's error page says nothing about the reply: it is asked for again.
    if (response.status >= 500) throw new Error("unavailable");
    return "gone";
  }
}

/**
 * Streams one reply from the server. The request names its stream, so the
 * server holds the reply while the tab's connection is gone (a phone that
 * suspended its browser) and the tab reads on from where it stopped;
 * `onReconnecting` says when that takes more than one try. However the
 * stream ends here, the server is told to forget it.
 */
export async function* streamReply(
  request: GenerateRequest,
  signal: AbortSignal,
  onReconnecting?: (reconnecting: boolean) => void,
): AsyncGenerator<ReplyUpdate> {
  signal.throwIfAborted();
  const streamId = crypto.randomUUID();
  /** Whether the server may hold this reply: from the request's departure until the tab lets go. */
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    // `keepalive` lets it out while the page is being left.
    void api.chat.release
      .$post({ json: { streamId } }, { init: { keepalive: true } })
      .catch(() => {});
  };
  // Stop, Clear and leaving the page end the reply on the server now, not at its hold's end.
  signal.addEventListener("abort", release, { once: true });
  try {
    yield* readReply(request, streamId, signal, onReconnecting, () => {
      held = false;
    });
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

/**
 * Looks for the reply on the server when its request is still unanswered a
 * moment after the page came back into view: a phone can end that request's
 * connection in the background and say nothing. `found` settles with the
 * reply's stream once the server holds it; asked once per return, and while
 * the server holds nothing (the request may not have got there yet) the
 * request's own answer is waited for. `stop` ends the look and hands back a
 * stream it found, for the caller to read or cancel.
 */
function heldElsewhere(signal: AbortSignal, reconnect: HeldStreamDeps) {
  const { promise: found, resolve } = Promise.withResolvers<ReadableStream<Uint8Array>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Ends a look still under way. A stream it found answers to `signal` alone. */
  let looking: AbortController | undefined;
  let reply: ReadableStream<Uint8Array> | undefined;
  let stopped = false;
  const unsubscribe = pageReturn(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (looking !== undefined) return;
      const look = new AbortController();
      looking = look;
      void reattached(0, AbortSignal.any([signal, look.signal]), reconnect).then(
        (answer) => {
          looking = undefined;
          if (typeof answer === "string") return;
          if (stopped) void answer.cancel().catch(() => {});
          else {
            reply = answer;
            resolve(answer);
          }
        },
        () => {
          looking = undefined;
        },
      );
    }, SILENCE_MS.returned);
  });
  return {
    found,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
      looking?.abort();
      return reply;
    },
  };
}

/**
 * Sends the request and answers with the reply's first connection, and
 * whether the server holds the reply past it. `unheld` says the server holds
 * nothing of the request.
 */
async function opened(
  request: GenerateRequest,
  streamId: string,
  signal: AbortSignal,
  reconnect: HeldStreamDeps,
  unheld: () => void,
): Promise<{ body: ReadableStream<Uint8Array>; held: boolean }> {
  const away = hiddenSince();
  /** Drops the request once its reply is read over another connection. */
  const superseded = new AbortController();
  const elsewhere = heldElsewhere(signal, reconnect);
  let taken: ReadableStream<Uint8Array> | undefined;
  let response: Awaited<ReturnType<typeof api.chat.$post>>;
  try {
    const first = await Promise.race([
      api.chat.$post(
        { json: { ...request, streamId } },
        { init: { signal: AbortSignal.any([signal, superseded.signal]) } },
      ),
      elsewhere.found,
    ]);
    if (first instanceof ReadableStream) {
      taken = first;
      superseded.abort();
      return { body: first, held: true };
    }
    response = first;
  } catch (error) {
    elsewhere.stop();
    // The request never reached the server.
    if (error instanceof SignedOut || error instanceof IdentityChanged) unheld();
    // Refused before anything was generated: the store waits for the session.
    // A stale refusal also waits: signed in again, the store retries it at once.
    if (error instanceof SignedOut) throw new GenerationError("signed_out");
    // A phone that suspended its browser between the request and its answer
    // lost the answer, not the request: the server may hold the reply all the
    // same, so it is asked for from its first byte. With the page in view all
    // along, the network failed and the reply fails as it did.
    if (!(error instanceof TypeError) || signal.aborted || !away.seen()) throw error;
    const reply = await reattached(0, signal, reconnect);
    if (typeof reply === "string") throw error;
    return { body: reply, held: true };
  } finally {
    // Found in the moment the request was answered after all: one connection reads the reply.
    const found = elsewhere.stop();
    if (found !== taken) void found?.cancel().catch(() => {});
    away.stop();
  }
  if (!response.ok || response.body === null) {
    unheld();
    const code = response.body === null ? undefined : await refusal(response);
    throw code === undefined && !refusedBeforeCall(response.status)
      ? new GenerationError("http")
      : new GenerationError("refused", code);
  }
  return { body: response.body, held: response.headers.has(REPLY_HELD_HEADER) };
}

/** `streamReply` without its release; `unheld` says the server holds nothing of the request. */
async function* readReply(
  request: GenerateRequest,
  streamId: string,
  signal: AbortSignal,
  onReconnecting: ((reconnecting: boolean) => void) | undefined,
  unheld: () => void,
): AsyncGenerator<ReplyUpdate> {
  const reconnect: HeldStreamDeps = {
    attach: (offset, attachSignal) => reattach(streamId, offset, attachSignal),
    onReconnecting,
  };
  const { body, held } = await opened(request, streamId, signal, reconnect, unheld);
  const reader = parseJsonEventStream({
    // A reply that is not held ends with its connection, however silent that is.
    stream: heldStream(body, signal, held ? { ...reconnect, silence: SILENCE_MS } : reconnect),
    schema: uiMessageChunkSchema,
  }).getReader();
  try {
    // Give each attempt its own SDK parser, including text and reasoning part IDs.
    for (let attempt = 1; ; attempt++) {
      let reset = false;
      let retryAfterS: number | undefined;
      const seen = { finish: false, error: false, abort: false };
      /** The provider's own failure, when the stream's error named one. */
      let upstream: UpstreamFailure | undefined;
      const extra: Omit<ReplyUpdate, "text"> = {};
      const chunks = new ReadableStream<UIMessageChunk>({
        async pull(controller) {
          while (true) {
            const { done, value: parsed } = await reader.read();
            if (done) {
              controller.close();
              return;
            }
            if (!parsed.success) throw parsed.error;
            const chunk = parsed.value;
            if (chunk.type === CHAT_DATA_PARTS.reset) {
              z.object({ attempt: z.literal(attempt + 1) }).parse(chunk.data);
              reset = true;
              controller.close();
              return;
            }
            if (chunk.type === CHAT_DATA_PARTS.wait) {
              retryAfterS = z
                .object({ retryAfterS: z.number().int().nonnegative().max(MAX_RETRY_AFTER_S) })
                .parse(chunk.data).retryAfterS;
              continue;
            }
            // The prompt part is the inspector's, validated at this boundary; the message never holds it.
            if (chunk.type === CHAT_DATA_PARTS.prompt) {
              extra.prompt = inspectedPromptSchema.parse(chunk.data);
              continue;
            }
            if (chunk.type === CHAT_DATA_PARTS.usage) {
              extra.accounting = callAccountingSchema.parse(chunk.data);
              continue;
            }
            if (chunk.type === "finish") {
              if (chunk.finishReason === "length" || chunk.finishReason === "content-filter")
                extra.finishReason = chunk.finishReason;
              if (
                chunk.finishReason !== undefined &&
                chunk.finishReason !== "stop" &&
                extra.finishReason === undefined
              )
                seen.error = true;
              const usage = promptUsageSchema.safeParse(chunk.messageMetadata);
              if (usage.success) {
                extra.inputTokens = usage.data.inputTokens;
                if (usage.data.cachedTokens !== undefined)
                  extra.cachedTokens = usage.data.cachedTokens;
                if (usage.data.cacheWriteTokens !== undefined)
                  extra.cacheWriteTokens = usage.data.cacheWriteTokens;
                if (usage.data.outputTokens !== undefined)
                  extra.outputTokens = usage.data.outputTokens;
                if (usage.data.reasoningTokens !== undefined)
                  extra.reasoningTokens = usage.data.reasoningTokens;
              }
            }
            if (chunk.type === "finish" || chunk.type === "error" || chunk.type === "abort") {
              seen[chunk.type] = true;
            }
            // The error's text is a content-free code (core's streamFailureSchema).
            if (chunk.type === "error") {
              const failure = streamFailureSchema.safeParse(chunk.errorText).data;
              upstream = UPSTREAM_FAILURES.find((code) => code === failure);
            }
            controller.enqueue(chunk);
            return;
          }
        },
      });

      // readUIMessageStream ends quietly on stream errors, aborts included; record them instead.
      let failed = false;
      let unreadable = false;
      const messages = readUIMessageStream({
        stream: chunks,
        onError: (error) => {
          failed = true;
          unreadable ||= isUnreadable(error);
        },
      });
      let text = "";
      let reasoning = "";
      let promptShown = false;
      let yieldedAccounting: CallAccounting | undefined;
      let lastYielded:
        | {
            text: string;
            reasoning: string;
            prompt: InspectedPrompt | undefined;
            accounting: CallAccounting | undefined;
            finishReason: PartialReplyFinishReason | undefined;
            inputTokens: number | undefined;
          }
        | undefined;
      for await (const message of messages) {
        let nextText = "";
        let nextReasoning = "";
        for (const part of message.parts) {
          if (isTextUIPart(part)) nextText += part.text;
          else if (isReasoningUIPart(part)) nextReasoning += part.text;
        }
        text = nextText;
        reasoning = nextReasoning;
        promptShown ||= extra.prompt !== undefined;
        yieldedAccounting = extra.accounting;
        lastYielded = {
          text,
          reasoning,
          prompt: extra.prompt,
          accounting: extra.accounting,
          finishReason: extra.finishReason,
          inputTokens: extra.inputTokens,
        };
        yield { text, reasoning, ...extra };
      }
      if (reset && !failed && !seen.error && !seen.abort && !seen.finish) {
        yield { ...extra, reset: true, text: "", reasoning: "" };
        signal.throwIfAborted();
        continue;
      }
      // A request that failed before any output was still sent: the inspector shows it.
      if (
        (!promptShown && extra.prompt !== undefined) ||
        (extra.accounting !== undefined && extra.accounting !== yieldedAccounting)
      ) {
        yieldedAccounting = extra.accounting;
        lastYielded = {
          text,
          reasoning,
          prompt: extra.prompt,
          accounting: extra.accounting,
          finishReason: extra.finishReason,
          inputTokens: extra.inputTokens,
        };
        yield { text, reasoning, ...extra };
      }
      signal.throwIfAborted();
      // The server ended the generation, e.g. at its lifetime bound.
      if (seen.abort) throw new GenerationError("aborted");
      // A reply is complete only when the server said so; a cut stream is a failure.
      if (seen.error) throw new GenerationError("provider", undefined, upstream, retryAfterS);
      if (unreadable) throw new GenerationError("unreadable");
      if (failed || !seen.finish) throw new GenerationError("stream");
      if (
        lastYielded === undefined ||
        lastYielded.text !== text ||
        lastYielded.reasoning !== reasoning ||
        lastYielded.prompt !== extra.prompt ||
        lastYielded.accounting !== extra.accounting ||
        lastYielded.finishReason !== extra.finishReason ||
        lastYielded.inputTokens !== extra.inputTokens
      ) {
        yield { text, reasoning, ...extra };
      }
      return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export type PreviewResult =
  | { ok: true; prompt: InspectedPrompt }
  | { ok: false; error: RefusalCode | "unavailable" };

/** What sending now would send: assembled by the server, nothing sent upstream. */
export async function fetchPreview(
  request: PreviewRequest,
  signal: AbortSignal,
): Promise<PreviewResult> {
  const response = await api.chat.preview.$post({ json: request }, { init: { signal } });
  if (!response.ok) return { ok: false, error: (await refusal(response)) ?? "unavailable" };
  const parsed = previewResponseSchema.safeParse(await response.json().catch(() => undefined));
  return parsed.success
    ? { ok: true, prompt: parsed.data.prompt }
    : { ok: false, error: "unavailable" };
}
