import { createHmac, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  type CallPurpose,
  type CallSettings,
  DEFAULT_PROMPT_REASONING,
  type EffectiveWindow,
  effectiveWindow,
  effortFor,
  isRecord,
  type ModelInfo,
  modelInfo,
  REQUEST_TIMEOUT,
  type ReasoningEffort,
  type Settings,
  type StreamFailure,
  UPSTREAM_BUSY,
  UPSTREAM_SIGNED_OUT,
  type UpstreamFailure,
} from "@ephemera/core";
import {
  APICallError,
  type FinishReason,
  type LanguageModel,
  type LanguageModelCallOptions,
  type LanguageModelMiddleware,
  type LogWarningsFunction,
  RetryError,
  wrapLanguageModel,
} from "ai";
import type { Catalog, UpstreamFetch } from "./catalog.ts";
import type { AppConfig } from "./config.ts";
import { readBounded } from "./lifetime.ts";
import { errorClass, type LogFields, type Logger } from "./log.ts";
import { startReasoningMiddleware } from "./reasoning.ts";
import { compatibility } from "./upstream-compat.ts";
import { failureKind, localTarget, parseBody, retryAfter } from "./upstream-policy.ts";
import type { CallRecorder } from "./usage.ts";

/*
 * Every model call goes through here (PRINCIPLES.md 1): the provider, a
 * call's settings with its effort, cache key and retries, and how a failed
 * call is logged and named. Prompts, answers and error messages are chat
 * content: only classes, statuses and fixed names are logged.
 */

/** The provider's name; its options travel under this key (`providerOptions.upstream`). */
const UPSTREAM_PROVIDER = "upstream";

/**
 * Retries of a call the provider answered with a retryable status (408, 409,
 * 429, 5xx) before any output: the AI SDK's backoff of 2 s then 4 s, or the
 * provider's `Retry-After` up to 60 s, each wait ended by the call's abort
 * signal, the request's deadline.
 */
const UPSTREAM_RETRIES = 2;

type SdkEffort = NonNullable<LanguageModelCallOptions["reasoning"]>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// Core's efforts are the SDK's `reasoning` levels exactly: a level either side adds fails the build.
true satisfies Same<ReasoningEffort, SdkEffort>;

/**
 * A call's settings as the AI SDK takes them; every effort goes as its
 * `reasoning` setting, which the OpenAI-compatible provider sends as
 * `reasoning_effort`. A cache key goes as body `prompt_cache_key` (the
 * provider spreads its unknown options into the body) and header
 * `x-session-affinity`; it lives as long as the call. Server calls go
 * through `Upstream.settings`, which honours `EPHEMERA_UPSTREAM_SESSION_CACHE`.
 */
export function upstreamSettings(
  settings: CallSettings,
  cacheKey: string | undefined,
  thinkingBudget?: number,
) {
  return {
    ...settings,
    ...(cacheKey === undefined && thinkingBudget === undefined
      ? {}
      : {
          providerOptions: {
            [UPSTREAM_PROVIDER]: {
              ...(cacheKey === undefined ? {} : { prompt_cache_key: cacheKey }),
              ...(thinkingBudget === undefined ? {} : { thinking_budget: thinkingBudget }),
            },
          },
        }),
    ...(cacheKey === undefined ? {} : { headers: { "x-session-affinity": cacheKey } }),
    maxRetries: UPSTREAM_RETRIES,
  };
}

/**
 * A chosen effort as call settings, narrowed to what the catalog says the
 * model offers (`effortFor`): one the model lacks goes as the nearest lower
 * one it offers, and none chosen, or nothing lower offered, sends the model
 * default.
 */
export function effortSettings(
  info: ModelInfo | undefined,
  chosen: ReasoningEffort | undefined,
): CallSettings {
  if (chosen === undefined) return {};
  const effort = effortFor(info, chosen);
  return effort === "provider-default" ? {} : { reasoning: effort };
}

/** A cache key for one request's calls, its retry included. */
export const requestCacheKey = (): string => crypto.randomUUID();

/** Per instance, random and in server memory only: never persisted or logged. */
const salts = new WeakMap<object, Buffer>();

/**
 * A cache key for one `scope` (a character's id) within an instance: the
 * same for every call of that scope while the instance lives, and no one's
 * id can be read from it or predicted.
 */
export function instanceCacheKey(instance: object, scope: string): string {
  let salt = salts.get(instance);
  if (salt === undefined) {
    salt = randomBytes(32);
    salts.set(instance, salt);
  }
  return createHmac("sha256", salt).update(scope).digest("base64url");
}

/** What the log and the caller learn of a failed call; nothing of its message. */
export interface CallFailure {
  /** The error's class: the last attempt's when the retries ran out. */
  errorClass: string;
  /** The provider's HTTP status, when it answered one. */
  status?: number;
  /**
   * The provider's own failure, as the code every surface names: it stayed
   * busy (429 or 503) through the retries, or it has no working sign-in for
   * the model (401, or its "no auth available" answer). Absent otherwise.
   */
  upstream?: UpstreamFailure;
  refused?: true;
  quota?: true;
  /** Seconds a busy provider asked to wait, when it said. */
  retryAfterS?: number;
}

/** Both HTTP failures and the SDK's error parts inside a successful SSE response. */
export function callFailure(error: unknown): CallFailure {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  const api = APICallError.isInstance(last) ? last : undefined;
  const status = api?.statusCode;
  const kind = failureKind(
    status,
    api === undefined ? last : api.responseBody ? parseBody(api.responseBody) : api.data,
  );
  const upstream =
    kind === "auth"
      ? UPSTREAM_SIGNED_OUT
      : kind === "refusal"
        ? "upstream_refused"
        : kind === "quota"
          ? "upstream_quota"
          : kind === "busy" || status === 429 || status === 503
            ? UPSTREAM_BUSY
            : undefined;
  const wait = upstream === UPSTREAM_BUSY ? retryAfter(api?.responseHeaders) : undefined;
  return {
    errorClass: errorClass(last),
    ...(status === undefined ? {} : { status }),
    ...(upstream === undefined ? {} : { upstream }),
    ...(kind === "refusal" ? { refused: true } : {}),
    ...(kind === "quota" ? { quota: true } : {}),
    ...(wait === undefined ? {} : { retryAfterS: wait }),
  };
}

/** The SDK decides whether to retry before callbacks run. A proxy already
 * owns transient HTTP retries. Never retry a long wait using a shorter
 * default backoff, or turn a terminal provider response into extra calls. */
function retryPolicy(proxy: boolean): LanguageModelMiddleware {
  // The SDK handles exponential backoff and Retry-After. Stagger the
  // fallback only when a retry actually starts, within this call's deadline.
  let stagger = false;
  async function beforeRetry(signal: AbortSignal | undefined) {
    stagger = false;
    await delay(Math.floor(Math.random() * 500), undefined, signal ? { signal } : {});
  }
  // Some compatible endpoints use their native stop reason verbatim.
  // Only an explicit provider signal can turn an unknown finish into a refusal.
  function normalize<T extends { finishReason: { unified: string; raw?: string | undefined } }>(
    result: T,
  ): T {
    const reason = result.finishReason;
    if (reason.unified !== "other" || failureKind(undefined, { code: reason.raw }) !== "refusal")
      return result;
    return { ...result, finishReason: { ...reason, unified: "content-filter" } };
  }
  function check(error: unknown): never {
    if (!APICallError.isInstance(error) || !error.isRetryable) throw error;
    const body = error.responseBody ? parseBody(error.responseBody) : error.data;
    const kind = failureKind(error.statusCode, body);
    const detail = isRecord(body) && isRecord(body.error) ? body.error : body;
    const terminal =
      (isRecord(detail) && detail.retryable === false) ||
      (kind !== undefined && (kind !== "busy" || error.statusCode === 502));
    const wait = retryAfter(error.responseHeaders);
    if (!proxy && !terminal && (wait ?? 0) < 60) {
      stagger = wait === undefined;
      throw error;
    }
    throw new APICallError({ ...error, message: error.message, isRetryable: false });
  }
  return {
    wrapGenerate: async ({ doGenerate, params }) => {
      if (stagger) await beforeRetry(params.abortSignal);
      return Promise.resolve(doGenerate()).then(normalize).catch(check);
    },
    wrapStream: async ({ doStream, params }) => {
      if (stagger) await beforeRetry(params.abortSignal);
      const { stream, ...rest } = await Promise.resolve(doStream()).catch(check);
      return {
        ...rest,
        stream: stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              controller.enqueue(part.type === "finish" ? normalize(part) : part);
              // A provider can append a misleading finish after an error.
              if (part.type === "error") controller.terminate();
            },
          }),
        ),
      };
    },
  };
}

/** A failed call's error event, by class and status only; its failure for the caller. */
export function logCallError(
  log: Logger,
  fields: Omit<LogFields, "errorClass" | "status">,
  error: unknown,
): CallFailure {
  const failure = callFailure(error);
  log.error({
    ...fields,
    errorClass: failure.errorClass,
    ...(failure.status === undefined ? {} : { status: failure.status }),
  });
  return failure;
}

/** A busy provider's wait, for an error answer or event: none when it did not say or was signed out. */
export const waitOf = ({ retryAfterS }: { retryAfterS?: number | undefined }) =>
  retryAfterS === undefined ? {} : { retryAfterS };

/**
 * A bounded model call's refusal as its route answers it: the deadline
 * (`aborted`) as `request_timeout`, a busy provider with its wait.
 */
export const refusalBody = <E extends string>(refused: {
  error: E;
  retryAfterS?: number | undefined;
}) => ({
  error: refused.error === "aborted" ? REQUEST_TIMEOUT : (refused.error as Exclude<E, "aborted">),
  ...waitOf(refused),
});

/** The chat stream's error text for a failed call. */
export const streamFailure = (error: unknown): StreamFailure =>
  callFailure(error).upstream ?? "generation_failed";

/** A route's log events for one call. */
export interface CallEvents {
  error: string;
  end: string;
  abort: string;
}

/**
 * A `streamText` call's callbacks, logging its end, abort or error with
 * operational fields only; they replace the default console.error(error),
 * since an error can carry the prompt. `failure` is the error the call
 * reported, once it did.
 */
export function streamLogging(
  log: Logger,
  events: CallEvents,
  fields: { model: string; attempt?: number },
) {
  const started = performance.now();
  const durationMs = () => Math.round(performance.now() - started);
  let failure: CallFailure | undefined;
  return {
    callbacks: {
      onError: ({ error }: { error: unknown }) => {
        failure ??= logCallError(log, { event: events.error, ...fields }, error);
      },
      onEnd: ({ finishReason }: { finishReason: FinishReason }) =>
        log.info({ event: events.end, ...fields, finishReason, durationMs: durationMs() }),
      onAbort: () => log.info({ event: events.abort, ...fields, durationMs: durationMs() }),
    },
    failure: () => failure,
  };
}

/**
 * The AI SDK's warnings (a setting a model does not support, a value
 * coerced, a deprecated option) as operational events: the model, the
 * warning's type and the feature or setting it names, never its message or
 * details. Process-wide, as the SDK reads it from `globalThis`.
 */
export function warningLogger(log: Logger): LogWarningsFunction {
  return ({ warnings, model }) => {
    for (const warning of warnings) {
      const name =
        warning.type === "unsupported" || warning.type === "compatibility"
          ? warning.feature
          : warning.type === "deprecated"
            ? warning.setting
            : undefined;
      log.warn({
        event: "ai.warning",
        ...(model === undefined ? {} : { model }),
        errorClass: name === undefined ? warning.type : `${warning.type}:${name.slice(0, 64)}`,
      });
    }
  };
}

/** A model's entry and window in the current catalog. */
interface ModelContext {
  /** Undefined when there is no catalog or it lists no such model. */
  info: ModelInfo | undefined;
  /** Null when neither the catalog nor the owner gives the model one. */
  window: EffectiveWindow | null;
}

/**
 * The current catalog's view of a model (`effectiveWindow` with the owner's
 * settings); null when `signal` aborted while the catalog loaded, so the
 * caller does nothing more.
 */
export async function resolveModel(
  catalog: Pick<Catalog, "current">,
  id: string,
  settings: Pick<Settings, "contextWindows" | "contextLimits">,
  signal: AbortSignal,
): Promise<ModelContext | null> {
  const models = await catalog.current(signal);
  if (signal.aborted) return null;
  return { info: modelInfo(models, id), window: effectiveWindow(id, models, settings) };
}

export function createUpstream(
  config: Pick<AppConfig, "upstreamBaseUrl" | "upstreamApiKey" | "upstreamSessionCache"> &
    Partial<Pick<AppConfig, "warmModel" | "localModels" | "localHosts">>,
  fetch: UpstreamFetch,
  log: Logger,
) {
  const url = new URL(config.upstreamBaseUrl);
  let nextWarmAt = 0;
  /** The configured upstream and nothing else: a redirect comes back as the 3xx it is (PRINCIPLES.md 2). */
  const ask = (input: string | URL | Request, init?: RequestInit) =>
    fetch(input, { ...init, redirect: "manual" });
  const provider = createOpenAICompatible({
    name: UPSTREAM_PROVIDER,
    baseURL: config.upstreamBaseUrl,
    // None sends no Authorization header, for a local server that needs no key.
    ...(config.upstreamApiKey === undefined ? {} : { apiKey: config.upstreamApiKey }),
    includeUsage: true,
    ...compatibility(ask, log),
  });
  return {
    /** Spend only after explicit refusal. Share across repairs of the same
     * request, never between unrelated members of a batch. */
    refusalBudget(model: string) {
      let left = localTarget(url, model, config.localModels, config.localHosts) ? 5 : 0;
      return () => left-- > 0;
    },
    /** One synthetic completion per upstream every two minutes. No retries or chat settings. */
    async warm(model: string, signal: AbortSignal) {
      if (model !== config.warmModel || signal.aborted || Date.now() < nextWarmAt) return;
      nextWarmAt = Date.now() + 120_000;
      try {
        const response = await ask(`${config.upstreamBaseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(config.upstreamApiKey === undefined
              ? {}
              : { Authorization: `Bearer ${config.upstreamApiKey}` }),
          },
          body: JSON.stringify({
            model: config.warmModel,
            messages: [{ role: "user", content: "." }],
            max_tokens: 1,
            stream: false,
          }),
          signal,
        });
        if (response.body) await readBounded(response.body, 16_384, signal);
      } catch {
        // A failed hint must not affect the next real call or reveal upstream errors.
      }
    },
    /** A call's settings (`upstreamSettings`), its cache key left out while the session cache is off. */
    settings(settings: CallSettings, cacheKey: string | undefined, thinkingBudget?: number) {
      return upstreamSettings(
        settings,
        config.upstreamSessionCache ? cacheKey : undefined,
        thinkingBudget,
      );
    },
    /**
     * The chat model for an id. Reasoning a model writes inside its answer,
     * in a leading block of `tag` (the creator's and memory's `think`, or a
     * chat preset's Auto-Parse tag), is read out as reasoning (reasoning.ts),
     * so no parser sees it; a null tag reads none.
     */
    model(
      id: string,
      tag: string | null = DEFAULT_PROMPT_REASONING.tag,
      recording?: { recorder: CallRecorder; purpose: CallPurpose },
    ): Exclude<LanguageModel, string> {
      const model = wrapLanguageModel({
        model: provider.chatModel(id),
        middleware: retryPolicy(url.port === "8317"),
      });
      const reasoned =
        tag === null
          ? model
          : wrapLanguageModel({ model, middleware: startReasoningMiddleware(tag) });
      return recording === undefined
        ? reasoned
        : wrapLanguageModel({
            model: reasoned,
            middleware: recording.recorder.middleware(recording.purpose, id),
          });
    },
  };
}

export type Upstream = ReturnType<typeof createUpstream>;
