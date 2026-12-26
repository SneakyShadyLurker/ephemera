import {
  answerRoom,
  type CallSettings,
  creatorOutputTokens,
  MacroLimitError,
  MEMORY_LIMITS,
  type ReasoningEffort,
  repairObject,
  type UpstreamFailure,
  withoutUndefined,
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
      ...withoutUndefined({ structuredOutput: resolved.info?.structuredOutput }),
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

/**
 * What `build` makes of a prompt's parts, or undefined when none can be
 * built: names filled into them pass the macro bound, or their lorebooks
 * exhaust their work allowance.
 */
export function withinMacros<T>(build: () => T): T | undefined {
  try {
    return build();
  } catch (error) {
    if (error instanceof MacroLimitError) return undefined;
    throw error;
  }
}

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
  "figure.extract": { reserve: 2048, cap: 8192 },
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

const COMPLETE_OBJECT = "Return only the complete valid JSON object, without surrounding prose.";
const UNUSABLE_ANSWER =
  "Return the complete valid JSON object requested above, without surrounding prose. The previous answer was unusable or cut short.";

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
    const { event, signal, failure, instructions } = options;
    const { model } = call;
    const aborted = { ok: false, error: "aborted" } as const;
    let messages: ModelMessage[] = [{ role: "user", content: options.message }];
    let room = options.room;
    /** A valid first answer past a bound, while its correction is asked for. */
    let kept: { ok: true; value: T; usage: LanguageModelUsage } | undefined;
    const retryRefusal = upstream.refusalBudget(model);
    const settings = upstream.settings(call.settings, call.cacheKey);
    const { format, tokens } = objectFormat(call, event);
    const body = { ...settings.providerOptions?.upstream, response_format: format };
    const providerOptions = format === undefined ? {} : { providerOptions: { upstream: body } };
    const { recorder } = options;
    /** The conversation's texts, as counted for a prompt. */
    const texts = (turns: ModelMessage[]) => [
      instructions,
      ...turns.map(({ content }) => (typeof content === "string" ? content : "")),
    ];
    let correctionSent = false;
    /** Asks once more with these turns, when the window holds them. */
    const askAgain = (turns: ModelMessage[]): boolean => {
      const next = roomFor(call, texts(turns), event);
      if (next === null) return false;
      room = next;
      messages = turns;
      correctionSent = true;
      return true;
    };
    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) return aborted;
      const started = performance.now();
      const said = () => ({
        model,
        attempt,
        durationMs: Math.round(performance.now() - started),
      });
      let result: Awaited<ReturnType<typeof generateText>>;
      try {
        result = await generateText({
          model: upstream.model(model, undefined, recorder && { recorder, purpose: event }),
          instructions,
          messages,
          maxOutputTokens: room,
          ...settings,
          ...providerOptions,
          // Ends the call, retries' waits included, when the request ends.
          abortSignal: signal,
        });
      } catch (error) {
        if (signal.aborted) {
          log.info({ event: `${event}.abort`, ...said() });
          return aborted;
        }
        const failed = logCallError(log, { event: `${event}.error`, ...said() }, error);
        if (failed.upstream === "upstream_refused" && retryRefusal()) continue;
        // A correction that failed leaves the first answer, as an unusable one does.
        return kept ?? { ok: false, error: failed.upstream ?? failure, ...waitOf(failed) };
      }
      if (signal.aborted) return aborted;
      const { finishReason, text, usage } = result;
      if (finishReason === "content-filter") {
        log.warn({ event: `${event}.error`, ...said(), finishReason });
        if (retryRefusal()) continue;
        return kept ?? { ok: false, error: "upstream_refused" };
      }
      const unusable = (errorClass: string) =>
        log.error({ event: `${event}.error`, ...said(), finishReason, errorClass });
      // An interrupted completion cannot certify an object, even if a draft parses.
      if (finishReason !== "stop" && finishReason !== "length") {
        unusable("IncompleteAnswer");
        break;
      }
      if (call.calibration !== undefined) {
        const estimate = helperInputTokens(texts(messages)) + tokens;
        calibrate(call.calibration, model, estimate, reportedUsage(usage).inputTokens);
      }
      const corrected = (content: string): ModelMessage[] => [
        ...messages,
        { role: "assistant", content: text },
        { role: "user", content },
      ];
      // An answer its room cut short is no answer, even where a draft before the cut parses.
      const truncated = finishReason === "length";
      const value = truncated ? undefined : repairObject(text, options.schema, options.clamp);
      if (value !== undefined) {
        const answer = { ok: true as const, value, usage };
        const correction = correctionSent ? null : (options.correct?.(value) ?? null);
        if (correction === null || !askAgain(corrected(correction))) {
          log.info({ event, ...said(), finishReason });
          return answer;
        }
        log.warn({
          event: `${event}.error`,
          ...said(),
          finishReason,
          errorClass: "AnswerPastBound",
        });
        kept = answer;
        continue;
      }
      unusable(truncated ? "TruncatedAnswer" : "UnusableAnswer");
      // A cut draft can consume the whole answer reserve on replay, so only the reminder goes back.
      const again =
        truncated || text.trim() === ""
          ? [{ role: "user" as const, content: `${options.message}\n\n${COMPLETE_OBJECT}` }]
          : corrected(UNUSABLE_ANSWER);
      if (correctionSent || !askAgain(again)) break;
    }
    return kept ?? { ok: false, error: failure };
  };
}
