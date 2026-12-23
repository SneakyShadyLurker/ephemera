import { AsyncLocalStorage } from "node:async_hooks";
import {
  type CallAccounting,
  type CallPurpose,
  type CallRecord,
  type CallUsage,
  callRecordSchema,
  isRecord,
  MAX_CALL_RECORDS,
  withoutUndefined,
} from "@ephemera/core";
import type { LanguageModelMiddleware, LanguageModelUsage } from "ai";
import { mapStream } from "./map-stream.ts";

/** Shared empty call accounting for paths that return without making any model calls. */
export const emptyAccounting = (): CallAccounting => ({ calls: [], truncated: false });

/** A token count or limit as given, undefined for anything else. */
const counted = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const object = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** Compatible providers normalize absent fields to zero. Only raw numeric presence is evidence. */
export function reportedUsage(usage: Pick<LanguageModelUsage, "raw">): CallUsage {
  const raw = object(usage.raw);
  const detail = object(raw.prompt_tokens_details);
  return withoutUndefined({
    inputTokens: counted(raw.prompt_tokens),
    cachedTokens: counted(detail.cached_tokens ?? raw.cache_read_input_tokens),
    cacheWriteTokens: counted(
      detail.cache_write_tokens ?? detail.cached_creation_tokens ?? raw.cache_creation_input_tokens,
    ),
    outputTokens: counted(raw.completion_tokens),
    reasoningTokens: counted(object(raw.completion_tokens_details).reasoning_tokens),
  });
}

// Only a number crosses the SDK's async boundary. A concurrently running
// call to the same model cannot receive this call's compatibility retries.
interface TransportMetrics {
  attempts: number;
  sentMaxTokens?: number;
}
const transport = new AsyncLocalStorage<TransportMetrics>();
export function sentLimit(limit: unknown) {
  const metrics = transport.getStore();
  const sent = counted(limit);
  if (metrics && sent !== undefined) metrics.sentMaxTokens = sent;
}
export function countHttpAttempt() {
  const metrics = transport.getStore();
  if (metrics) metrics.attempts++;
}

/** One request/job's bounded numeric outcome. Never shared globally or written to an entity. */
export function callRecorder() {
  const calls: CallRecord[] = [];
  let truncated = false;

  /** Records one provider call; the first word on how it ended stands. */
  function record(
    purpose: CallPurpose,
    model: string,
    params: { maxOutputTokens?: number | undefined; abortSignal?: AbortSignal | undefined },
  ) {
    const http: TransportMetrics = { attempts: 0 };
    const started = performance.now();
    const elapsed = () => Math.max(0, Math.round(performance.now() - started));
    const call = { id: crypto.randomUUID(), purpose, model };
    let firstTextMs: number | undefined;
    // Reserve in causal order, even when completion order differs.
    const at = calls.length;
    if (at < MAX_CALL_RECORDS) calls.push({ ...call, status: "aborted", usage: {} });
    else truncated = true;
    let ended = at >= MAX_CALL_RECORDS;
    const end = (status: CallRecord["status"], usage: CallUsage = {}, finishReason?: string) => {
      if (ended) return;
      ended = true;
      calls[at] = callRecordSchema.parse(
        withoutUndefined({
          ...call,
          status,
          usage,
          durationMs: elapsed(),
          firstTextMs,
          requestedMaxTokens: counted(params.maxOutputTokens),
          sentMaxTokens: http.sentMaxTokens,
          httpAttempts: http.attempts || undefined,
          finishReason,
        }),
      );
    };
    return {
      run: <T>(call: () => PromiseLike<T>) => transport.run(http, call),
      end,
      failed: () => end(params.abortSignal?.aborted ? "aborted" : "failed"),
      finished: (result: {
        finishReason: { unified: string };
        usage: Pick<LanguageModelUsage, "raw">;
      }) => {
        const { unified } = result.finishReason;
        end(unified === "error" ? "failed" : "completed", reportedUsage(result.usage), unified);
      },
      firstText: () => {
        firstTextMs ??= elapsed();
      },
    };
  }

  const snapshot = (): CallAccounting => ({ calls: [...calls], truncated });
  return {
    snapshot,
    /** What `work` came to, or `fault` made of an unexpected error, with the receipt of its calls. */
    async settle<T extends object>(work: () => Promise<T>, fault: (error: unknown) => T) {
      const outcome = await work().catch(fault);
      return { ...outcome, accounting: snapshot() };
    },
    middleware: (purpose: CallPurpose, model: string): LanguageModelMiddleware => ({
      wrapGenerate: async ({ doGenerate, params }) => {
        const call = record(purpose, model, params);
        try {
          const result = await call.run(doGenerate);
          call.finished(result);
          return result;
        } catch (error) {
          call.failed();
          throw error;
        }
      },
      wrapStream: async ({ doStream, params }) => {
        const call = record(purpose, model, params);
        // The request's own end is heard at once, whether or not anyone still reads.
        const aborted = () => call.end("aborted");
        try {
          const { stream, ...rest } = await call.run(doStream);
          params.abortSignal?.addEventListener("abort", aborted, { once: true });
          return {
            ...rest,
            stream: mapStream(stream, {
              chunk(part) {
                if (part.type === "text-delta" && part.delta !== "") call.firstText();
                else if (part.type === "finish") call.finished(part);
                // Settle before forwarding the terminal error. The consumer may
                // immediately abort its reader to release the provider connection.
                else if (part.type === "error") call.end("failed", {}, "error");
                return [part];
              },
              settled(how) {
                params.abortSignal?.removeEventListener("abort", aborted);
                if (how === "cancelled") aborted();
                else call.failed();
              },
            }),
          };
        } catch (error) {
          call.failed();
          throw error;
        }
      },
    }),
  };
}
export type CallRecorder = ReturnType<typeof callRecorder>;
