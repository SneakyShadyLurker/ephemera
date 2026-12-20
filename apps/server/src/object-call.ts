import {
  answerRoom,
  type CallSettings,
  creatorOutputTokens,
  MEMORY_LIMITS,
  type ReasoningEffort,
  repairObject,
  type UpstreamFailure,
} from "@ephemera/core";
import { generateText, type LanguageModelUsage, type ModelMessage } from "ai";
import type { z } from "zod";
import type { Catalog } from "./catalog.ts";
import { calibrate } from "./generation.ts";
import type { Logger } from "./log.ts";
import { type ObjectCallEvent, objectFormat } from "./object-format.ts";
import type { UserInstance } from "./persistence/store.ts";
import { countMessage, PRIMING } from "./tokens.ts";
import {
  effortSettings,
  instanceCacheKey,
  logCallError,
  resolveModel,
  type Upstream,
  waitOf,
} from "./upstream.ts";
import { type CallRecorder, reportedUsage } from "./usage.ts";

/*
 * One bounded model call for a JSON object, shared by memory and the cast
 * keeper and sheet (PRINCIPLES.md 1): the prompt and the answer live in the
 * call's memory only; logs carry operational fields only.
 */

/** A model call's target: the model, its window and output, the calibration and the cache key. */
export interface ObjectCallTarget {
  model: string;
  structuredOutput?: "schema" | "json" | "text";
  window: number;
  /** The most an answer may ask for: the model's output limit, when lower (`creatorOutputTokens`). */
  maxOutput: number;
  /** Minimum space a keeper batch needs, also on a repair attempt. */
  keeperReserve?: number;
  ratio: number;
  /**
   * The chosen effort as the model offers it (`effortSettings`): one it lacks
   * goes as the nearest lower one it offers, else its default.
   */
  settings: CallSettings;
  /** The scope's cache key in this instance, the same for each of its calls. */
  cacheKey: string;
  calibration?: Map<string, number>;
}

/** The user's call target for `model` with its effort, or why there is none; `scope` keys its cache. */
export async function objectCallTarget(
  catalog: Pick<Catalog, "current">,
  user: UserInstance,
  request: { model: string; reasoning?: ReasoningEffort | undefined },
  scope: string,
  signal: AbortSignal,
): Promise<
  { ok: true; call: ObjectCallTarget } | { ok: false; error: "aborted" | "context_window_unknown" }
> {
  const { model } = request;
  const resolved = await resolveModel(catalog, model, user.stores.settings.get(), signal);
  if (resolved === null) return { ok: false, error: "aborted" };
  if (resolved.window === null) return { ok: false, error: "context_window_unknown" };
  return {
    ok: true,
    call: {
      model,
      window: resolved.window.tokens,
      ...(resolved.info?.structuredOutput === undefined
        ? {}
        : { structuredOutput: resolved.info.structuredOutput }),
      maxOutput: creatorOutputTokens(resolved.info),
      ratio: user.calibration.get(model) ?? 1,
      // An effort the model does not offer goes as the nearest lower one it offers, else its default.
      settings: effortSettings(resolved.info, request.reasoning),
      cacheKey: instanceCacheKey(user, scope),
      calibration: user.calibration,
    },
  };
}

/** Why a call gave no object: the request ended, the provider stayed busy or signed out, or the caller's failure. */
type ObjectCallRefused<F extends string> = {
  ok: false;
  error: "aborted" | F | UpstreamFailure;
  retryAfterS?: number;
};

/** The tokens `texts` take as an object call's messages, before calibration. */
export const helperInputTokens = (texts: readonly string[]): number =>
  PRIMING +
  texts.reduce(
    (sum, content, index) =>
      sum +
      countMessage({
        role: index === 0 ? "system" : index % 2 === 1 ? "user" : "assistant",
        content,
      }),
    0,
  );

// A short opening, a chapter and a sheet need less room than a full notebook.
// Include the schema on every attempt, including the correction conversation.
const budgets = {
  "memory.opening": { reserve: MEMORY_LIMITS.openingReserve, cap: 4096 },
  "memory.chapter": { reserve: MEMORY_LIMITS.chapterReserve, cap: 16384 },
  "cast.sheet": { reserve: MEMORY_LIMITS.sheetReserve, cap: 32768 },
};
export function roomFor(
  call: ObjectCallTarget,
  texts: readonly string[],
  event: ObjectCallEvent = "memory.remember",
): number | null {
  const budget =
    event === "cast.update"
      ? { reserve: Math.min(call.keeperReserve ?? 2048, call.maxOutput), cap: call.maxOutput }
      : event === "memory.remember"
        ? { reserve: MEMORY_LIMITS.replyReserve, cap: call.maxOutput }
        : budgets[event];
  const estimate = (helperInputTokens(texts) + objectFormat(call, event).tokens) * call.ratio;
  const room = answerRoom(call.window, estimate, budget.reserve);
  return room === null ? null : Math.min(room, call.maxOutput, budget.cap);
}

/**
 * An object call over the configured upstream, logging to `log`.
 *
 * One bounded model call for a JSON object, read from the answer's text:
 * the wire format helps on capable endpoints, and local validation always
 * decides what can be stored. The answer is repaired once (stray
 * text, a draft before it, past a bound: `repairObject`, `clamp`); one
 * that still does not parse or validate, or that the answer's room cut
 * short, is asked for once more. A valid first answer that `correct` finds
 * past a bound is asked for once more with that correction, when the
 * window holds it, and kept should the second answer be unusable or its
 * call fail. Only explicit refusals may replay here, with one endpoint
 * budget shared by the first call and any correction. The caller
 * fitted the input to the window, and the answer gets `room`. A call that
 * gives no object answers the caller's `failure`. The value comes with the
 * AI SDK's usage of the call that gave it.
 */
export function objectCaller({ log, upstream }: { log: Logger; upstream: Upstream }) {
  return async function objectCall<T, F extends string>(
    call: ObjectCallTarget,
    options: {
      event: ObjectCallEvent;
      instructions: string;
      message: string;
      room: number;
      schema: z.ZodType<T>;
      clamp: (value: unknown) => unknown;
      correct?: (value: T) => string | null;
      /** What a call that gives no object answers. */
      failure: F;
      signal: AbortSignal;
      recorder?: CallRecorder;
    },
  ): Promise<{ ok: true; value: T; usage: LanguageModelUsage } | ObjectCallRefused<F>> {
    const { event, signal, failure } = options;
    const { model } = call;
    let messages: ModelMessage[] = [{ role: "user", content: options.message }];
    let room = options.room;
    /** A valid first answer past a bound, while its correction is asked for. */
    let kept: { value: T; usage: LanguageModelUsage } | undefined;
    const retryRefusal = upstream.refusalBudget(model);
    const settings = upstream.settings(call.settings, call.cacheKey);
    const { format, tokens } = objectFormat(call, event);
    const providerOptions =
      format === undefined
        ? {}
        : {
            providerOptions: {
              ...settings.providerOptions,
              upstream: { ...settings.providerOptions?.upstream, response_format: format },
            },
          };
    let correctionSent = false;
    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) return { ok: false, error: "aborted" };
      const started = performance.now();
      const durationMs = () => Math.round(performance.now() - started);
      let result: Awaited<ReturnType<typeof generateText>>;
      try {
        result = await generateText({
          model: upstream.model(
            model,
            undefined,
            options.recorder === undefined
              ? undefined
              : { recorder: options.recorder, purpose: event },
          ),
          instructions: options.instructions,
          messages,
          maxOutputTokens: room,
          ...settings,
          ...providerOptions,
          // Ends the call, retries' waits included, when the request ends.
          abortSignal: signal,
        });
      } catch (error) {
        if (signal.aborted) {
          log.info({ event: `${event}.abort`, model, durationMs: durationMs(), attempt });
          return { ok: false, error: "aborted" };
        }
        const failed = logCallError(
          log,
          { event: `${event}.error`, model, durationMs: durationMs(), attempt },
          error,
        );
        if (failed.refused && retryRefusal()) continue;
        // A correction that failed leaves the first answer, as an unusable one does.
        if (kept !== undefined) return { ok: true, ...kept };
        return failed.upstream === undefined
          ? { ok: false, error: failure }
          : { ok: false, error: failed.upstream, ...waitOf(failed) };
      }
      if (signal.aborted) return { ok: false, error: "aborted" };
      const { finishReason, text, usage } = result;
      if (finishReason === "content-filter") {
        log.warn({
          event: `${event}.error`,
          model,
          durationMs: durationMs(),
          finishReason,
          attempt,
        });
        if (retryRefusal()) continue;
        return kept === undefined
          ? { ok: false, error: "upstream_refused" }
          : { ok: true, ...kept };
      }
      // An interrupted completion cannot certify an object, even if a draft parses.
      if (finishReason !== "stop" && finishReason !== "length") {
        log.error({
          event: `${event}.error`,
          model,
          durationMs: durationMs(),
          finishReason,
          attempt,
          errorClass: "IncompleteAnswer",
        });
        break;
      }
      const promptTexts = (...extra: string[]) => [
        options.instructions,
        ...messages.map((message) => (typeof message.content === "string" ? message.content : "")),
        ...extra,
      ];
      const retryWith = (correction: string): boolean => {
        const next = roomFor(call, promptTexts(text, correction), event);
        if (next === null) return false;
        room = next;
        correctionSent = true;
        messages = [
          ...messages,
          { role: "assistant", content: text },
          { role: "user", content: correction },
        ];
        return true;
      };
      if (call.calibration !== undefined) {
        calibrate(
          call.calibration,
          model,
          helperInputTokens(promptTexts()) + tokens,
          reportedUsage(usage).inputTokens,
        );
      }
      // An answer its room cut short is no answer, even where a draft before the cut parses.
      const truncated = finishReason === "length";
      const value = truncated ? undefined : repairObject(text, options.schema, options.clamp);
      if (value !== undefined) {
        const correction = !correctionSent ? (options.correct?.(value) ?? null) : null;
        if (correction === null || !retryWith(correction)) {
          log.info({ event, model, durationMs: durationMs(), finishReason, attempt });
          return { ok: true, value, usage };
        }
        log.warn({
          event: `${event}.error`,
          model,
          durationMs: durationMs(),
          errorClass: "AnswerPastBound",
          finishReason,
          attempt,
        });
        kept = { value, usage };
        continue;
      }
      log.error({
        event: `${event}.error`,
        model,
        durationMs: durationMs(),
        errorClass: truncated ? "TruncatedAnswer" : "UnusableAnswer",
        finishReason,
        attempt,
      });
      if (correctionSent) break;
      if (truncated || text.trim() === "") {
        // A cut draft can consume the whole answer reserve on replay.
        // Skip the correction if even a short reminder won't fit.
        const content = `${options.message}\n\nReturn only the complete valid JSON object, without surrounding prose.`;
        const next = roomFor(call, [options.instructions, content], event);
        if (next === null) break;
        messages = [{ role: "user", content }];
        room = next;
        correctionSent = true;
        continue;
      }
      const correction =
        "Return the complete valid JSON object requested above, without surrounding prose. The previous answer was unusable or cut short.";
      if (!retryWith(correction)) break;
    }
    return kept === undefined ? { ok: false, error: failure } : { ok: true, ...kept };
  };
}
