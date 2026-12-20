import {
  ART_KEEPALIVE,
  ART_STREAM_TYPE,
  type ArtStreamEvent,
  artBatchGuard,
  artLayout,
  artWorkflowPrompts,
  type CreatorArtComposition,
  type CreatorArtStatus,
  type CreatorErrorCode,
  type CreatorKind,
  encodeArtFrame,
  type ModelInfo,
  mossProfileHint,
  type PictureRequirements,
  REPAIR_ART,
  REWORK_LIMITS,
  type ReasoningEffort,
  randomSeed,
  type Settings,
  WORKFLOW_LIMITS,
} from "@ephemera/core";
import { generateText, type ModelMessage } from "ai";
import type { Catalog } from "./catalog.ts";
import { type RunWorkflow, runWorkflow, type WorkflowCatalog } from "./comfyui/catalog.ts";
import { type Comfyui, ComfyuiError, type ComfyuiStatus } from "./comfyui/client.ts";
import type { WorkflowId } from "./comfyui/workflow.ts";
import { creatorRoom } from "./creator-budget.ts";
import { toSceneReference, toVisionImage } from "./images.ts";
import { timedOut } from "./lifetime.ts";
import { errorClass, type Logger } from "./log.ts";
import { type StreamContext, streamedResponse, streamSignal } from "./streams.ts";
import {
  type CallFailure,
  effortSettings,
  logCallError,
  requestCacheKey,
  resolveModel,
  type Upstream,
  waitOf,
} from "./upstream.ts";
import { callRecorder } from "./usage.ts";

/*
 * Shared AI image-prompt + ComfyUI art pipeline used by card creation
 * (`creator.ts`), scene pictures (`scene.ts`) and workflow readiness
 * (`workflows.ts`). All inputs and outputs stay in request memory only
 * (PRINCIPLES.md 1).
 */

/** Largest accepted creator/scene request body: a description or an art source, JSON-escaped. */
export const MAX_CREATOR_BODY_BYTES = 1024 * 1024;
/** The art request's own lifetime: an image prompt, then a ComfyUI batch of four. */
export const ART_TIMEOUT_MS = 10 * 60_000;

export interface ArtDeps {
  log: Logger;
  catalog: Pick<Catalog, "current">;
  upstream: Upstream;
  comfyui: Comfyui;
}

/** Whether a failed/aborted operation ended due to the server deadline or an upstream error. */
export const abortedCode = (signal: AbortSignal): "timeout" | "upstream" =>
  timedOut(signal) ? "timeout" : "upstream";

/** A failed call's code: a busy or signed-out provider, the deadline, or any other failure. */
export const failedCode = (failure: CallFailure | undefined, signal: AbortSignal) =>
  failure?.upstream === undefined
    ? { code: abortedCode(signal) }
    : { code: failure.upstream, ...waitOf(failure) };

/**
 * A user turn of `text`, after the image when one goes: AI SDK 7's user file
 * part, which @ai-sdk/openai-compatible 3.0.71 sends as `{ type: "image_url",
 * image_url: { url: "data:image/jpeg;base64,..." } }`.
 */
export const userTurn = (text: string, image?: Uint8Array): ModelMessage => ({
  role: "user",
  content:
    image === undefined
      ? text
      : [
          { type: "file", data: image, mediaType: "image/jpeg" },
          { type: "text", text },
        ],
});

/** The art stream: control events and raw PNG frames, with keepalives between them. */
export function artEventStream(
  c: StreamContext,
  stopping: AbortSignal | undefined,
  failure: { log: Logger; event: string },
  run: (send: (event: ArtStreamEvent) => void, signal: AbortSignal) => Promise<void>,
): Response {
  const { cancelled, signal } = streamSignal(c, stopping);
  const guard = artBatchGuard();
  return streamedResponse(
    c,
    {
      contentType: ART_STREAM_TYPE,
      cancelled,
      failure: { ...failure, code: "invalid_event" },
      keepalive: ART_KEEPALIVE,
    },
    (write) =>
      run((event) => {
        guard(event);
        write(encodeArtFrame(event));
      }, signal),
  );
}

/** How a missing list names a loader input left without a file. */
const NO_FILE = "(no file chosen)";

/**
 * A missing list as the status answer carries it: distinct names, each cut to
 * the length cap, at most the count cap, an empty one shown as no file
 * chosen. An imported graph can name more, or longer, files than the answer
 * holds.
 */
export function shownNames(names: readonly string[]): string[] {
  const shown = names.map((name) =>
    name.length === 0 ? NO_FILE : name.slice(0, WORKFLOW_LIMITS.missingNameLength),
  );
  return [...new Set(shown)].slice(0, WORKFLOW_LIMITS.missingNames);
}

/** The client's status as the route reports it; node and model names are configuration. */
export function artStatus(status: ComfyuiStatus): CreatorArtStatus {
  if (!status.reachable) {
    const { reason } = status;
    if (
      reason === "not_allowed" ||
      reason === "unauthorized" ||
      reason === "not_ready" ||
      reason === "insecure"
    )
      return { state: "unavailable", reason };
    if (reason === "invalid_response" || reason === "oversized") {
      return { state: "unavailable", reason: "invalid_response" };
    }
    return { state: "unavailable", reason: "unreachable" };
  }
  const nodes = shownNames(status.missingNodes);
  const models = shownNames(status.missingModels);
  return nodes.length === 0 && models.length === 0
    ? { state: "ready" }
    : { state: "missing", nodes, models };
}

/** Pre-flight ComfyUI address gate shared by `/art/status` and `/workflows/inspect`. */
export function comfyuiBaseStatus(
  baseUrl: string,
  comfyui: Pick<Comfyui, "allows">,
): CreatorArtStatus | undefined {
  if (baseUrl === "") return { state: "off" };
  if (!comfyui.allows(baseUrl)) return { state: "unavailable", reason: "not_allowed" };
  return undefined;
}

/**
 * The workflow an art or scene run takes, resolved before any stream opens:
 * the one the request names or else the saved one. Undefined, for an unknown
 * id or one with classes the allowlist no longer admits, refuses the request.
 */
export function admittedWorkflow(
  catalog: WorkflowCatalog,
  named: WorkflowId | undefined,
  saved: WorkflowId,
): RunWorkflow | undefined {
  const id = catalog.requested(named, saved);
  if (id === undefined) return undefined;
  const workflow = runWorkflow(catalog, id);
  return workflow.blocked.length > 0 ? undefined : workflow;
}

/** What an art run paints from: the route's own source for the image prompt. */
export interface ArtSource {
  /** The stored portrait (PNG) that goes to a model reading images, read where its failure answers `reference`. */
  portrait?: () => Promise<Uint8Array | undefined>;
  /** The stored kind on scenes, the requested kind on covers. */
  kind: CreatorKind;
  /** A Subject cover's framing, which decides the answer the prompt's writer gives; scenes have none. */
  composition?: CreatorArtComposition;
  requirements?: PictureRequirements;
  instructions: string;
  /** The user text, told whether the portrait goes with it. */
  text: (portrait: boolean) => string;
}

/**
 * One art run, the art route's and the scene's: the model writes an image
 * prompt from the route's source, the vision copy of a portrait before the
 * text, then ComfyUI paints `count` pictures from that one prompt. A
 * one-picture workflow hands them over one run at a time, so the image
 * events count across the runs from 0. A scene renders at its family's
 * scene size and a reference graph runs the source's reference prompt when it
 * has one. Every failure is sent as an
 * error event and logged under `${event}.error` or `${event}.comfyui`, by
 * class only; an owner who stopped or left ends the run with an abort log.
 */
export async function paint(
  deps: ArtDeps,
  options: {
    event: "creator.art" | "scene";
    model: string;
    reasoning: ReasoningEffort | undefined;
    settings: Settings;
    /** Resolved when the request was admitted, so a delete or replace since changes nothing. */
    workflow: RunWorkflow;
    count: number;
    /** The route's source once the model is known; `not_found` when its character is gone. */
    source: (info: ModelInfo | undefined) => ArtSource | "not_found";
    cacheKey: string | undefined;
    ratio: number;
    send: (event: ArtStreamEvent) => void;
    signal: AbortSignal;
  },
): Promise<void> {
  const { log, catalog, upstream, comfyui } = deps;
  const { event, model, settings, workflow, send: sendEvent, signal } = options;
  const recorder = callRecorder();
  let reported = false;
  // Report the prompt once, at its end or on an earlier failure.
  const send = (event: ArtStreamEvent) => {
    if (
      !reported &&
      (event.type === "error" ||
        (event.type === "progress" && event.phase === "prompt" && event.value === event.max))
    ) {
      reported = true;
      sendEvent({ ...event, accounting: recorder.snapshot() });
    } else sendEvent(event);
  };
  const baseUrl = settings.comfyuiBaseUrl;
  if (baseUrl === "") return send({ type: "error", code: "not_configured" });
  // An address saved before the server stopped allowing its origin: nothing is sent anywhere.
  if (!comfyui.allows(baseUrl)) {
    log.warn({ event: `${event}.comfyui`, model, errorClass: "not_allowed" });
    return send({ type: "error", code: "not_allowed" });
  }
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  /** The vision copy of the stored portrait (images.ts), when one goes to the model. */
  let portrait: Uint8Array | undefined;
  /** The owner stopped the picture or left: an ended run, not a failure. */
  const ended = () => {
    if (!signal.aborted || timedOut(signal)) return false;
    log.info({
      event: `${event}.abort`,
      model,
      reference: portrait !== undefined,
      durationMs: elapsed(),
    });
    return true;
  };
  // What the model offers: the effort it is sent at and whether it reads a reference.
  const resolved = await resolveModel(catalog, model, settings, signal);
  if (resolved === null) {
    if (!ended()) send({ type: "error", code: "timeout" });
    return;
  }
  const source = options.source(resolved.info);
  if (source === "not_found") {
    log.warn({ event: `${event}.error`, model, errorClass: "CharacterNotFound" });
    return send({ type: "error", code: "not_found" });
  }
  /** The face reference the private worker's reference graph loads. */
  let reference: Uint8Array<ArrayBuffer> | undefined;
  let subjectPortrait: Uint8Array | undefined;
  if (source.portrait !== undefined) {
    try {
      const stored = await source.portrait();
      if (stored !== undefined) {
        if (resolved.info?.images !== false) portrait = await toVisionImage(stored);
        if (
          event === "scene" &&
          source.kind !== "scenario" &&
          workflow.reference !== undefined &&
          (workflow.family !== "moss" || source.kind === "subject")
        ) {
          // A portrait fits 1024 x 1536. At 256 px per edge its top third
          // also fits Ideogram's 6:1 limit. MOSS resizes to multiples of 16.
          // Smaller crops use text alone.
          reference = await toSceneReference(
            stored,
            workflow.family === "ideogram" ? 256 : workflow.family === "moss" ? 16 : 1,
          );
          if (reference && source.kind === "subject") subjectPortrait = stored;
        }
        if (ended()) return;
      }
    } catch (error) {
      if (ended()) return;
      log.error({ event: `${event}.error`, model, errorClass: errorClass(error) });
      return send({ type: "error", code: "reference" });
    }
  }
  const text = source.text(portrait !== undefined);
  const surface = event === "scene" ? "scene" : "cover";
  const structured =
    workflow.family === "ideogram" ||
    artLayout(workflow, source.kind, surface, source.composition) !== null;
  let instructions = workflow.mossProfile
    ? `${mossProfileHint(workflow.mossProfile)}\n\n${source.instructions}`
    : source.instructions;
  let repairing = false;
  const retryRefusal = upstream.refusalBudget(model);
  const cacheKey = options.cacheKey ?? requestCacheKey();
  let prompts: ReturnType<typeof artWorkflowPrompts>;
  let startedWriting = false;
  for (;;) {
    const room = creatorRoom(
      "art",
      resolved,
      options.ratio,
      [instructions, text],
      portrait === undefined ? 0 : REWORK_LIMITS.portraitTokens,
    );
    if (room === null) return send({ type: "error", code: "too_large" });
    if (!startedWriting) {
      send({ type: "progress", phase: "prompt", value: 0, max: 1 });
      startedWriting = true;
    }
    if (signal.aborted) {
      if (!ended()) send({ type: "error", code: "timeout" });
      return;
    }
    try {
      const result = await generateText({
        model: upstream.model(model, undefined, {
          recorder,
          purpose: event === "scene" ? "scene.prompt" : "creator.art",
        }),
        instructions,
        messages: [userTurn(text, portrait)],
        maxOutputTokens: room,
        ...upstream.settings(effortSettings(resolved.info, options.reasoning), cacheKey),
        abortSignal: signal,
      });
      if (signal.aborted) {
        if (!ended()) send({ type: "error", code: "timeout" });
        return;
      }
      if (result.finishReason === "content-filter") {
        if (retryRefusal()) continue;
        return send({ type: "error", code: "upstream_refused" });
      }
      // A parseable prefix is still incomplete. Never submit it to ComfyUI.
      if (result.finishReason !== "stop") return send({ type: "error", code: "upstream" });
      const prompt = result.text.trim();
      if (prompt === "") {
        log.warn({ event: `${event}.error`, model, errorClass: "EmptyImagePrompt" });
        return send({ type: "error", code: "upstream" });
      }
      prompts = artWorkflowPrompts(
        workflow.family,
        source.kind,
        surface,
        prompt,
        reference !== undefined,
        source.composition,
        workflow,
        source.requirements,
      );
      if (prompts || !structured || repairing) break;
      // Rewrite from the original source only. Never echo the failed answer or resubmit a partial completion.
      repairing = true;
      instructions += `\n\n${REPAIR_ART}`;
    } catch (error) {
      if (ended()) return;
      const failure = logCallError(log, { event: `${event}.error`, model }, error);
      if (!signal.aborted && failure.refused && retryRefusal()) continue;
      return send({ type: "error", ...failedCode(failure, signal) });
    }
  }
  if (!prompts) {
    log.warn({ event: `${event}.error`, model, errorClass: "InvalidImagePrompt" });
    return send({ type: "error", code: "upstream" });
  }
  send({ type: "progress", phase: "prompt", value: 1, max: 1 });

  let referenceGraph = false;
  /** The next image's place in the batch, across a one-picture workflow's runs. */
  let index = 0;
  try {
    const run = comfyui.generate({
      baseUrl,
      workflow,
      ...prompts,
      seed: randomSeed(),
      count: options.count,
      surface,
      ...(reference === undefined ? {} : { reference }),
      ...(subjectPortrait === undefined ? {} : { subjectPortrait }),
      signal,
    });
    for await (const progress of run) {
      if (progress.type === "progress") {
        send(progress);
        continue;
      }
      referenceGraph = progress.referenceGraph;
      for (const png of progress.pngs) {
        send({ type: "image", index, png: new Uint8Array(png) });
        index++;
      }
    }
  } catch (error) {
    if (ended()) return;
    const code: CreatorErrorCode = error instanceof ComfyuiError ? error.code : "comfyui";
    log.error({
      event: `${event}.comfyui`,
      model,
      errorClass: error instanceof ComfyuiError ? error.reason : errorClass(error),
      durationMs: elapsed(),
    });
    return send({ type: "error", code });
  }
  log.info({
    event: `${event}.end`,
    model,
    reference: portrait !== undefined,
    referenceGraph,
    durationMs: elapsed(),
  });
  send({ type: "done" });
}
