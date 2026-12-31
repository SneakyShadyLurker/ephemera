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
  own,
  PHOTO_FALLBACK,
  type PictureRequirements,
  REPAIR_ART,
  REPAIR_PROSE,
  REWORK_LIMITS,
  type ReasoningEffort,
  randomSeed,
  type Settings,
  WORKFLOW_LIMITS,
  withoutUndefined,
} from "@ephemera/core";
import { generateText, type ModelMessage } from "ai";
import type { Comfyui, ComfyuiStatus } from "./comfyui/client.ts";
import { ComfyuiError, type ComfyuiFailure } from "./comfyui/failure.ts";
import {
  originOf,
  type RunWorkflow,
  type WorkflowCatalog,
  type WorkflowId,
} from "./comfyui/workflow.ts";
import { creatorRoom } from "./creator-budget.ts";
import { toSceneReference, toVisionImage } from "./images.ts";
import { timedOut } from "./lifetime.ts";
import { errorClass, type Logger } from "./log.ts";
import { type StreamContext, streamedResponse, streamSignal } from "./streams.ts";
import {
  type CallFailure,
  effortSettings,
  logCallError,
  type ModelRouteDeps,
  requestCacheKey,
  resolveModel,
  waitOf,
} from "./upstream.ts";
import { type CallRecorder, callRecorder } from "./usage.ts";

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

export interface ArtDeps extends Pick<ModelRouteDeps, "log" | "catalog" | "upstream"> {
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
function shownNames(names: readonly string[]): string[] {
  const shown = names.map((name) =>
    name.length === 0 ? NO_FILE : name.slice(0, WORKFLOW_LIMITS.missingNameLength),
  );
  return [...new Set(shown)].slice(0, WORKFLOW_LIMITS.missingNames);
}

/** Why an instance is not ready, as far as the status answer tells it; any other reason is `unreachable`. */
const STATUS_REASONS = {
  not_allowed: "not_allowed",
  unauthorized: "unauthorized",
  not_ready: "not_ready",
  insecure: "insecure",
  invalid_response: "invalid_response",
  oversized: "invalid_response",
} as const satisfies Partial<Record<ComfyuiFailure, string>>;

/** The client's status as the route reports it; node and model names are configuration. */
export function artStatus(status: ComfyuiStatus): CreatorArtStatus {
  if (!status.reachable)
    return { state: "unavailable", reason: own(STATUS_REASONS, status.reason) ?? "unreachable" };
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
  const workflow = catalog.get(id);
  return workflow.blocked.length > 0 ? undefined : workflow;
}

/** What an art run paints from: the route's own source for the image prompt. */
interface ArtSource extends ArtWriting {
  /** The stored portrait (PNG) that goes to a model reading images, read where its failure answers `reference`. */
  portrait?: () => Promise<Uint8Array | undefined>;
  /** The stored kind on scenes, the requested kind on covers. */
  kind: CreatorKind;
  /** A Subject cover's framing, which decides the answer the prompt's writer gives; scenes have none. */
  composition?: CreatorArtComposition;
  /** Only a photo may ask for the current moment instead. Keep the same source and portrait. */
  moment?: () => ArtWriting;
}

interface ArtWriting {
  requirements?: PictureRequirements;
  instructions: string;
  /** Same answer format, for a moment whose full instructions would crowd out the reply. */
  compactInstructions?: () => string;
  /** The user text, told whether the portrait goes with it. */
  text: (portrait: boolean) => string;
}

/** An art run's end as its stream says it, once it was logged. */
class ArtFailure extends Error {
  override name = "ArtFailure";
  readonly answer: { code: CreatorErrorCode; retryAfterS?: number };
  constructor(answer: ArtFailure["answer"]) {
    super(answer.code);
    this.answer = answer;
  }
}

/**
 * One art run, the art route's and the scene's: the model writes an image
 * prompt from the route's source, the vision copy of a portrait before the
 * text, then ComfyUI paints `count` pictures from that one prompt. A
 * one-picture workflow hands them over one run at a time, so the image
 * events count across the runs from 0. A scene renders at its family's
 * scene size and a reference graph runs the source's reference prompt when it
 * has one. A scene's picture is kept (`keep`) between its image and `done`,
 * so an album read after `done` has it. Every failure is sent as an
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
    /**
     * Keeps the finished picture before the run says `done`. It never throws, and an owner who
     * left once the picture was sent does not end it.
     */
    keep?: (png: Uint8Array) => Promise<void>;
    send: (event: ArtStreamEvent) => void;
    signal: AbortSignal;
  },
): Promise<void> {
  const { log, comfyui } = deps;
  const { event, model, settings, workflow, count, signal } = options;
  const recorder = callRecorder();
  let reported = false;
  // Report the prompt once, at its end or on an earlier failure.
  const send = (event: ArtStreamEvent) => {
    const settled =
      event.type === "error" ||
      (event.type === "progress" && event.phase === "prompt" && event.value === event.max);
    const receipt = settled && !reported ? { accounting: recorder.snapshot() } : {};
    reported ||= settled;
    options.send({ ...event, ...receipt });
  };
  const started = performance.now();
  const elapsed = () => ({ durationMs: Math.round(performance.now() - started) });
  /** The owner stopped the picture or left: an ended run, not a failure. */
  const left = () => signal.aborted && !timedOut(signal);
  /** Whether a vision copy of the stored portrait went to the model. */
  let reference = false;
  /**
   * Under way once a picture was sent whole, beside ComfyUI's cleanup: from there on it is the
   * owner's, however the run or the connection ends.
   */
  let keeping: Promise<void> | undefined;
  try {
    const baseUrl = settings.comfyuiBaseUrl;
    if (baseUrl === "") throw new ArtFailure({ code: "not_configured" });
    // An address saved before the server stopped allowing its origin: nothing is sent anywhere.
    if (!comfyui.allows(baseUrl)) throw new ComfyuiError("not_allowed", "not_allowed");
    const written = await writePrompts(deps, { ...options, send }, recorder, () => {
      reference = true;
    });
    send({ type: "progress", phase: "prompt", value: 1, max: 1 });

    const surface = surfaceOf(event);
    const run = comfyui.generate({
      baseUrl,
      workflow,
      ...written,
      seed: randomSeed(),
      count,
      surface,
      signal,
    });
    let referenceGraph = false;
    /** The next image's place in the batch, across a one-picture workflow's runs. */
    let index = 0;
    for await (const painted of run) {
      if (painted.type === "progress") {
        send(painted);
        continue;
      }
      referenceGraph = painted.referenceGraph;
      if (event === "creator.art" && index === 0)
        send({ type: "origin", origin: originOf(workflow) });
      for (const png of painted.pngs) {
        send({ type: "image", index: index++, png: new Uint8Array(png) });
        keeping = options.keep?.(png);
      }
    }
    log.info({ event: `${event}.end`, model, reference, referenceGraph, ...elapsed() });
    await keeping;
    send({ type: "done" });
  } catch (error) {
    await keeping;
    if (left()) return log.info({ event: `${event}.abort`, model, reference, ...elapsed() });
    if (error instanceof ArtFailure) return send({ type: "error", ...error.answer });
    const { reason, code } =
      error instanceof ComfyuiError
        ? error
        : { reason: errorClass(error), code: "comfyui" as const };
    log.error({ event: `${event}.comfyui`, model, errorClass: reason, ...elapsed() });
    send({ type: "error", code });
  }
}

const surfaceOf = (event: "creator.art" | "scene") => (event === "scene" ? "scene" : "cover");

/**
 * What ComfyUI paints from: the image prompts the model wrote from the
 * route's source, and for a scene the portrait its reference graph loads.
 * `seen` hears that the model gets a portrait. Throws an `ArtFailure`, logged.
 */
async function writePrompts(
  deps: ArtDeps,
  options: Parameters<typeof paint>[1],
  recorder: CallRecorder,
  seen: () => void,
) {
  const { log, catalog, upstream } = deps;
  const { event, model, settings, workflow, send, signal } = options;
  const { family } = workflow;
  /** The deadline ends the run as a timeout. */
  const running = () => {
    if (timedOut(signal)) throw new ArtFailure({ code: "timeout" });
    signal.throwIfAborted();
  };
  /** Ends the run, logged by class unless the failed call was; never for an owner who left. */
  const failed = (code: CreatorErrorCode, errorClass?: string): never => {
    running();
    if (errorClass !== undefined) log.warn({ event: `${event}.error`, model, errorClass });
    throw new ArtFailure({ code });
  };

  // What the model offers: the effort it is sent at and whether it reads a reference.
  const resolved = await resolveModel(catalog, model, settings, signal);
  running();
  if (resolved === null) throw signal.reason;
  const source = options.source(resolved.info);
  if (source === "not_found") return failed("not_found", "CharacterNotFound");
  /** The vision copy of the stored portrait (images.ts), when one goes to the model. */
  let portrait: Uint8Array | undefined;
  /** The face reference the private worker's reference graph loads. */
  let reference: Uint8Array<ArrayBuffer> | undefined;
  let subjectPortrait: Uint8Array | undefined;
  try {
    const stored = await source.portrait?.();
    if (stored !== undefined && resolved.info?.images !== false) {
      portrait = await toVisionImage(stored);
      seen();
    }
    if (
      stored !== undefined &&
      event === "scene" &&
      source.kind !== "scenario" &&
      workflow.reference !== undefined &&
      (family !== "moss" || source.kind === "subject")
    ) {
      // A portrait fits 1024 x 1536. At 256 px per edge its top third
      // also fits Ideogram's 6:1 limit. MOSS resizes to multiples of 16.
      // Smaller crops use text alone.
      const minEdge = family === "ideogram" ? 256 : family === "moss" ? 16 : 1;
      reference = await toSceneReference(stored, minEdge);
      if (reference && source.kind === "subject") subjectPortrait = stored;
    }
  } catch (error) {
    if (signal.aborted && !timedOut(signal)) throw error;
    log.error({ event: `${event}.error`, model, errorClass: errorClass(error) });
    throw new ArtFailure({ code: "reference" });
  }

  const surface = surfaceOf(event);
  const profile = workflow.mossProfile ? `${mossProfileHint(workflow.mossProfile)}\n\n` : "";
  let writing: ArtWriting = source;
  let moment = source.moment;
  let compact = false;
  /** What the one rebuild of an unusable answer is told; empty until then. */
  let repair = "";
  const retryRefusal = upstream.refusalBudget(model);
  const callSettings = upstream.settings(
    effortSettings(resolved.info, options.reasoning),
    options.cacheKey ?? requestCacheKey(),
  );
  const portraitTokens = portrait === undefined ? 0 : REWORK_LIMITS.portraitTokens;
  let begun = false;
  for (;;) {
    const text = writing.text(portrait !== undefined);
    const base =
      compact && writing.compactInstructions ? writing.compactInstructions() : writing.instructions;
    const instructions = profile + base + repair;
    const room = creatorRoom("art", resolved, options.ratio, [instructions, text], portraitTokens);
    if (room === null) {
      if (compact || !writing.compactInstructions) return failed("too_large");
      compact = true;
      continue;
    }
    if (!begun) send({ type: "progress", phase: "prompt", value: 0, max: 1 });
    begun = true;
    running();
    let result: Awaited<ReturnType<typeof generateText>>;
    try {
      result = await generateText({
        model: upstream.model(model, undefined, {
          recorder,
          purpose: event === "scene" ? "scene.prompt" : "creator.art",
        }),
        instructions,
        messages: [userTurn(text, portrait)],
        maxOutputTokens: room,
        ...callSettings,
        abortSignal: signal,
      });
    } catch (error) {
      if (signal.aborted && !timedOut(signal)) throw error;
      const failure = logCallError(log, { event: `${event}.error`, model }, error);
      if (!signal.aborted && failure.upstream === "upstream_refused" && retryRefusal()) continue;
      throw new ArtFailure(failedCode(failure, signal));
    }
    running();
    if (result.finishReason === "content-filter") {
      if (retryRefusal()) continue;
      return failed("upstream_refused");
    }
    // A parseable prefix is still incomplete. Never submit it to ComfyUI.
    if (result.finishReason !== "stop") return failed("upstream");
    const prompt = result.text.trim();
    if (prompt === "") return failed("upstream", "EmptyImagePrompt");
    if (event === "scene" && prompt === PHOTO_FALLBACK) {
      // Only a photo can switch, once. The marker must never be painted.
      if (!moment) return failed("upstream", "InvalidImagePrompt");
      writing = moment();
      moment = undefined;
      repair = "";
      compact = false;
      continue;
    }
    const prompts = artWorkflowPrompts(
      family,
      source.kind,
      surface,
      prompt,
      reference !== undefined,
      source.composition,
      workflow,
      writing.requirements,
    );
    // A view with nobody in sight must not load a face or invoke the detector.
    if (prompts)
      return prompts.referencePrompt === undefined
        ? prompts
        : { ...prompts, ...withoutUndefined({ reference, subjectPortrait }) };
    const structured =
      family === "ideogram" ||
      artLayout(workflow, source.kind, surface, {
        composition: source.composition,
        pov: writing.requirements?.pov ?? false,
      }) !== null;
    if (repair !== "") return failed("upstream", "InvalidImagePrompt");
    // Rewrite from the original source only. Never echo the failed answer or resubmit a partial completion.
    repair = `\n\n${structured ? REPAIR_ART : REPAIR_PROSE}`;
  }
}
