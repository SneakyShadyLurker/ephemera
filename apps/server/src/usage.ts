import { AsyncLocalStorage } from "node:async_hooks";
import {
  type CallAccounting,
  type CallPurpose,
  type CallRecord,
  type CallUsage,
  callRecordSchema,
  isRecord,
  MAX_CALL_RECORDS,
} from "@ephemera/core";
import type { LanguageModelMiddleware, LanguageModelUsage } from "ai";

/** Shared empty call accounting for paths that return without making any model calls. */
export const emptyAccounting = (): CallAccounting => ({ calls: [], truncated: false });

const numeric = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const object = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** Compatible providers normalize absent fields to zero. Only raw numeric presence is evidence. */
export function reportedUsage(usage: Pick<LanguageModelUsage, "raw">): CallUsage {
  const raw = object(usage.raw);
  const detail = object(raw.prompt_tokens_details);
  const cached = detail.cached_tokens ?? raw.cache_read_input_tokens;
  const writes =
    detail.cache_write_tokens ?? detail.cached_creation_tokens ?? raw.cache_creation_input_tokens;
  const reasoning = object(raw.completion_tokens_details).reasoning_tokens;
  return {
    ...(numeric(raw.prompt_tokens) ? { inputTokens: raw.prompt_tokens } : {}),
    ...(numeric(cached) ? { cachedTokens: cached } : {}),
    ...(numeric(writes) ? { cacheWriteTokens: writes } : {}),
    ...(numeric(raw.completion_tokens) ? { outputTokens: raw.completion_tokens } : {}),
    ...(numeric(reasoning) ? { reasoningTokens: reasoning } : {}),
  };
}

// Only a number crosses the SDK's async boundary. A concurrently running
// call to the same model cannot receive this call's compatibility retries.
interface TransportMetrics {
  attempts: number;
  firstTextMs?: number;
  started: number;
  requestedMaxTokens: number | undefined;
  sentMaxTokens?: number;
}
const transport = new AsyncLocalStorage<TransportMetrics>();
export function sentLimit(limit: unknown) {
  const counter = transport.getStore();
  if (counter && numeric(limit)) counter.sentMaxTokens = limit;
}
export function countHttpAttempt() {
  const counter = transport.getStore();
  if (counter) counter.attempts++;
}

/** One request/job's bounded numeric outcome. Never shared globally or written to an entity. */
export function callRecorder() {
  const calls: CallRecord[] = [];
  let truncated = false;
  return {
    snapshot: (): CallAccounting => ({ calls: [...calls], truncated }),
    middleware(purpose: CallPurpose, model: string): LanguageModelMiddleware {
      const begin = (http: TransportMetrics) => {
        const id = crypto.randomUUID();
        // Reserve in causal order, even when completion order differs.
        const at = calls.length;
        if (at < MAX_CALL_RECORDS) calls.push({ id, purpose, model, status: "aborted", usage: {} });
        else truncated = true;
        let ended = false;
        return (status: CallRecord["status"], usage: CallUsage = {}, finishReason?: string) => {
          if (ended) return;
          ended = true;
          if (at >= MAX_CALL_RECORDS) return;
          const parsed = callRecordSchema.parse({
            id,
            purpose,
            model,
            status,
            usage,
            durationMs: Math.max(0, Math.round(performance.now() - http.started)),
            ...(http.firstTextMs === undefined ? {} : { firstTextMs: http.firstTextMs }),
            ...(numeric(http.requestedMaxTokens)
              ? { requestedMaxTokens: http.requestedMaxTokens }
              : {}),
            ...(http.sentMaxTokens === undefined ? {} : { sentMaxTokens: http.sentMaxTokens }),
            ...(http.attempts === 0 ? {} : { httpAttempts: http.attempts }),
            ...(finishReason === undefined ? {} : { finishReason }),
          });
          calls[at] = parsed;
        };
      };
      return {
        wrapGenerate: async ({ doGenerate, params }) => {
          const http: TransportMetrics = {
            attempts: 0,
            started: performance.now(),
            requestedMaxTokens: params.maxOutputTokens,
          };
          const end = begin(http);
          try {
            const result = await transport.run(http, doGenerate);
            end(
              result.finishReason.unified === "error" ? "failed" : "completed",
              reportedUsage(result.usage),
              result.finishReason.unified,
            );
            return result;
          } catch (error) {
            end(params.abortSignal?.aborted ? "aborted" : "failed");
            throw error;
          }
        },
        wrapStream: async ({ doStream, params }) => {
          const http: TransportMetrics = {
            attempts: 0,
            started: performance.now(),
            requestedMaxTokens: params.maxOutputTokens,
          };
          const end = begin(http);
          try {
            const result = await transport.run(http, doStream);
            // Register on the request signal as downstream cancellation may skip flush.
            const aborted = () => end("aborted");
            params.abortSignal?.addEventListener("abort", aborted, { once: true });
            const reader = result.stream.getReader();
            const cleanup = () => params.abortSignal?.removeEventListener("abort", aborted);
            return {
              ...result,
              stream: new ReadableStream({
                async pull(controller) {
                  try {
                    const next = await reader.read();
                    if (next.done) {
                      cleanup();
                      end(params.abortSignal?.aborted ? "aborted" : "failed");
                      controller.close();
                      return;
                    }
                    const part = next.value;
                    if (
                      part.type === "text-delta" &&
                      part.delta !== "" &&
                      http.firstTextMs === undefined
                    )
                      http.firstTextMs = Math.max(0, Math.round(performance.now() - http.started));
                    if (part.type === "finish") {
                      end(
                        part.finishReason.unified === "error" ? "failed" : "completed",
                        reportedUsage(part.usage),
                        part.finishReason.unified,
                      );
                    }
                    // Settle before forwarding the terminal error. The consumer may
                    // immediately abort its reader to release the provider connection.
                    if (part.type === "error") end("failed", {}, "error");
                    controller.enqueue(part);
                  } catch (error) {
                    cleanup();
                    end(params.abortSignal?.aborted ? "aborted" : "failed");
                    controller.error(error);
                  }
                },
                async cancel(reason) {
                  cleanup();
                  end("aborted");
                  await reader.cancel(reason);
                },
              }),
            };
          } catch (error) {
            end(params.abortSignal?.aborted ? "aborted" : "failed");
            throw error;
          }
        },
      };
    },
  };
}
export type CallRecorder = ReturnType<typeof callRecorder>;
