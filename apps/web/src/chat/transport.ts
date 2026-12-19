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
import { SignedOut } from "../signin/signin.ts";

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

/** Streams one reply from the server. */
export async function* streamReply(
  request: GenerateRequest,
  signal: AbortSignal,
): AsyncGenerator<ReplyUpdate> {
  let response: Awaited<ReturnType<typeof api.chat.$post>>;
  try {
    response = await api.chat.$post({ json: request }, { init: { signal } });
  } catch (error) {
    // Refused before anything was generated: the store waits for the session.
    // A stale refusal also waits: signed in again, the store retries it at once.
    if (error instanceof SignedOut) throw new GenerationError("signed_out");
    throw error;
  }
  if (!response.ok || response.body === null) {
    const code = response.body === null ? undefined : await refusal(response);
    throw code === undefined && !refusedBeforeCall(response.status)
      ? new GenerationError("http")
      : new GenerationError("refused", code);
  }

  const reader = parseJsonEventStream({
    stream: response.body,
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
