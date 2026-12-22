import {
  CHAT_DATA_PARTS,
  generateRequestSchema,
  MAX_CHAT_BODY_BYTES,
  modelIdSchema,
  type modelsResponseSchema,
  type PromptUsage,
  previewRequestSchema,
  type previewResponseSchema,
  type RefusalCode,
  releaseRequestSchema,
  resumeRequestSchema,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
} from "ai";
import { Hono } from "hono";
import type { ApplyGlobalResponse } from "hono/client";
import { z } from "zod";
import { ART_TIMEOUT_MS } from "./art.ts";
import { createCastApi } from "./cast.ts";
import { createCatalog, type UpstreamFetch } from "./catalog.ts";
import { createCharactersApi } from "./characters.ts";
import type { NodeAllowlist } from "./comfyui/allowlist.ts";
import { type CatalogFor, createWorkflowCatalog } from "./comfyui/catalog.ts";
import { createComfyui } from "./comfyui/client.ts";
import type { ComfySocketFactory } from "./comfyui/socket.ts";
import type { CleanupTiming, RecoveryTiming } from "./comfyui/timing.ts";
import type { WorkflowCatalog } from "./comfyui/workflow.ts";
import type { AppConfig } from "./config.ts";
import { createCreatorApi } from "./creator.ts";
import { createEventsApi } from "./events.ts";
import { calibrate, createGeneration, type EntryDigest } from "./generation.ts";
import { createHeldReplies } from "./held.ts";
import { DEADLINE_GRACE_MS, KEEPALIVE_INTERVAL_MS, withKeepalive } from "./keepalive.ts";
import { boundedBody, requestLifetime } from "./lifetime.ts";
import type { Logger } from "./log.ts";
import { createLorebooksApi } from "./lorebooks.ts";
import { createMemoryApi } from "./memory.ts";
import { createPalettesApi } from "./palettes.ts";
import { MOUNTS } from "./paths.ts";
import { createPersonasApi } from "./personas.ts";
import { createPresetsApi } from "./presets.ts";
import {
  COMMON_REFUSAL_STATUSES,
  invalid,
  invalidRequest,
  type RefusalStatuses,
  refusedBeforeCall,
} from "./routes.ts";
import { createSceneApi } from "./scene.ts";
import { createSettingsApi } from "./settings.ts";
import { markStreaming } from "./streams.ts";
import { createUpstream, streamFailure, streamLogging } from "./upstream.ts";
import { callRecorder, reportedUsage } from "./usage.ts";
import type { UserEnv } from "./user.ts";
import { createWorkflowsApi } from "./workflows.ts";

export type { PortraitSize } from "./persistence/store.ts";
export type { PortraitKind } from "./routes.ts";

/** The status of each reason a prompt could not be built. */
const PROMPT_REFUSAL_STATUSES = {
  context_window_unknown: COMMON_REFUSAL_STATUSES.context_window_unknown,
  prompt_too_long: COMMON_REFUSAL_STATUSES.prompt_too_long,
} as const satisfies RefusalStatuses<RefusalCode>;

/** The process's orderly stop (index.ts). */
interface Shutdown {
  /** Aborted on SIGTERM or SIGINT: creator runs end and their ComfyUI cleanup starts. */
  signal: AbortSignal;
  /** Registers cleanup the process waits for, on a deadline, before it exits. */
  drain: (settled: () => Promise<void>) => void;
}

export interface ApiDeps {
  log: Logger;
  fetch: UpstreamFetch;
  /** Lifts the runtime's idle timeout for a long-lived stream (Bun: `server.timeout(req, 0)`). */
  onStreamingRequest?: (request: Request) => void;
  /** Uniform in [0, 1) for `{{random}}` and `{{roll}}`; the platform CSPRNG unless a test pins it. */
  random?: () => number;
  /** A lorebook entry's digest for its timed state (app.ts supplies Bun's native hash). */
  digest: EntryDigest;
  /** ComfyUI's WebSocket; Bun's native one unless a test passes a fake. */
  comfyuiSocket?: ComfySocketFactory;
  /** ComfyUI's cleanup and recovery waits; the client's own unless a test shortens them. */
  comfyuiTiming?: { timing?: Partial<CleanupTiming>; recoveryTiming?: Partial<RecoveryTiming> };
  /** The workflows the server runs, built once at startup (index.ts). */
  workflows: WorkflowCatalog;
  /** The server's node policy (index.ts): a user's stored graph outside it is listed, never run. */
  allowlist: NodeAllowlist;
  shutdown?: Shutdown;
}

export function createApi(config: AppConfig, deps: ApiDeps) {
  const { log, workflows, allowlist } = deps;
  // Built for each request from the requester's own rows; nothing keeps a user's graph past it.
  const catalogFor: CatalogFor = (c) =>
    createWorkflowCatalog(workflows, c.var.user.stores.workflows, allowlist);
  const catalog = createCatalog(config, deps.fetch, log);
  const generation = createGeneration(catalog, deps.digest, deps.random);
  const upstream = createUpstream(config, deps.fetch, log);
  const comfyui = createComfyui({
    fetch: deps.fetch,
    ...(deps.comfyuiSocket ? { socket: deps.comfyuiSocket } : {}),
    apiKey: config.comfyuiApiKey,
    ca: config.comfyuiCa,
    allowedOrigins: config.comfyuiAllowedOrigins,
    sceneReference: config.sceneReference,
    executionTimeoutMs: ART_TIMEOUT_MS,
    log,
    ...(deps.shutdown ? { stopping: deps.shutdown.signal } : {}),
    ...deps.comfyuiTiming,
  });
  deps.shutdown?.drain(comfyui.settled);
  // A reply's request bound and closing grace, then its hold: nothing of it is kept longer.
  const held = createHeldReplies({
    holdMs: config.replyHoldMs,
    lifetimeMs: config.requestTimeoutMs + DEADLINE_GRACE_MS + config.replyHoldMs,
    ...(deps.shutdown ? { stopping: deps.shutdown.signal } : {}),
  });

  // Every route reads the requester's own stores (user.ts).
  return new Hono<UserEnv>()
    .route(
      MOUNTS.characters,
      createCharactersApi((c) => c.var.user.stores.characters, log),
    )
    .route(
      MOUNTS.personas,
      createPersonasApi((c) => c.var.user.stores.personas, log),
    )
    .route(
      MOUNTS.lorebooks,
      createLorebooksApi((c) => c.var.user.stores.lorebooks, log),
    )
    .route(
      "/events",
      createEventsApi((c) => c.var.user.stores.events),
    )
    .route(
      "/memory",
      createMemoryApi({
        log,
        catalog,
        upstream,
        requestTimeoutMs: config.requestTimeoutMs,
        ...(deps.onStreamingRequest ? { onStreamingRequest: deps.onStreamingRequest } : {}),
      }),
    )
    .route(
      "/cast",
      createCastApi({
        log,
        catalog,
        upstream,
        requestTimeoutMs: config.requestTimeoutMs,
        ...(deps.onStreamingRequest ? { onStreamingRequest: deps.onStreamingRequest } : {}),
      }),
    )
    .route(
      "/presets",
      createPresetsApi((c) => c.var.user.stores.presets, {
        log,
        modelIds: async (signal) => (await catalog.current(signal))?.map((model) => model.id),
      }),
    )
    .route(
      "/settings",
      createSettingsApi((c) => c.var.user.stores.settings, {
        log,
        comfyuiAllows: comfyui.allows,
        catalogFor,
      }),
    )
    .route(
      "/",
      createPalettesApi(
        (c) => c.var.user.stores.palettes,
        (c) => c.var.user.stores.settings,
        catalogFor,
      ),
    )
    .route(
      MOUNTS.workflows,
      createWorkflowsApi((c) => c.var.user.stores.workflows, {
        log,
        allowlist,
        comfyui,
        catalogFor,
        requestTimeoutMs: config.requestTimeoutMs,
      }),
    )
    .route(
      MOUNTS.creator,
      createCreatorApi({
        log,
        catalog,
        upstream,
        comfyui,
        catalogFor,
        requestTimeoutMs: config.requestTimeoutMs,
        ...(deps.onStreamingRequest ? { onStreamingRequest: deps.onStreamingRequest } : {}),
        ...(deps.shutdown ? { stopping: deps.shutdown.signal } : {}),
      }),
    )
    .route(
      "/scene",
      createSceneApi({
        log,
        catalog,
        upstream,
        comfyui,
        catalogFor,
        ...(deps.onStreamingRequest ? { onStreamingRequest: deps.onStreamingRequest } : {}),
        ...(deps.shutdown ? { stopping: deps.shutdown.signal } : {}),
      }),
    )
    .get("/models", async (c) => {
      const result = await catalog.load(c.req.raw.signal);
      if (!result.ok) return c.json({ error: result.error }, 502);
      const models = result.models;
      const warmModel = models.find((entry) => entry.id === config.warmModel)?.id;
      return c.json({ models, warmModel } satisfies z.input<typeof modelsResponseSchema>, 200);
    })
    .post(
      "/models/warm",
      requestLifetime(Math.min(60_000, config.requestTimeoutMs), deps.onStreamingRequest),
      boundedBody(2048),
      zValidator("json", z.strictObject({ model: modelIdSchema }), invalid),
      async (c) => {
        const deadline = c.get("deadline");
        const signal = deps.shutdown ? AbortSignal.any([deadline, deps.shutdown.signal]) : deadline;
        await upstream.warm(c.req.valid("json").model, signal);
        return c.body(null, 204);
      },
    )
    .post(
      "/chat/preview",
      requestLifetime(config.requestTimeoutMs),
      boundedBody(MAX_CHAT_BODY_BYTES),
      zValidator("json", previewRequestSchema, invalid),
      async (c) => {
        const request = c.req.valid("json");
        const prepared = await generation.prepare(
          request,
          c.get("deadline"),
          c.var.user,
          "preview",
        );
        if (!prepared.ok)
          return refusedBeforeCall(
            c,
            log,
            "generation.refused",
            request.model,
            prepared.error,
            PROMPT_REFUSAL_STATUSES,
          );
        return c.json(
          { prompt: prepared.prompt } satisfies z.input<typeof previewResponseSchema>,
          200,
        );
      },
    )
    .post(
      "/chat",
      requestLifetime(config.requestTimeoutMs, deps.onStreamingRequest),
      boundedBody(MAX_CHAT_BODY_BYTES),
      zValidator("json", generateRequestSchema, invalid),
      async (c) => {
        const request = c.req.valid("json");
        const { model, streamId } = request;
        // The stream's callbacks calibrate the requester's estimates, after the handler returned.
        const { user } = c.var;
        const prepared = await generation.prepare(request, c.get("deadline"), user, "send");
        if (!prepared.ok)
          return refusedBeforeCall(
            c,
            log,
            "generation.refused",
            model,
            prepared.error,
            PROMPT_REFUSAL_STATUSES,
          );
        // A stream id names one reply: a request repeating one held now is not a second reply.
        if (streamId !== undefined && held.has(user, streamId)) return invalidRequest(c);
        const { prompt, uncalibrated, reasoning } = prepared;
        // From here the reply answers to its hold, not to this connection (held.ts): the
        // request's lifetime from arrival, and the hold's end, stop the model call.
        const stop = new AbortController();
        const deadline = AbortSignal.any([c.get("requestTimeout"), stop.signal]);
        // A higher effort narrowed to low by the catalog is still an explicit choice.
        const effort = prompt.reasoningNotOffered ?? prompt.settings.reasoning;
        const thinkingBudget =
          model === config.warmModel && (effort === undefined || effort === "low")
            ? config.warmModelChatBudget
            : undefined;
        const recorder = callRecorder();

        const retryRefusal = upstream.refusalBudget(model);
        const stream = createUIMessageStream({
          execute: async ({ writer }) => {
            writer.write({ type: "start" });
            // First, the exact prompt sent, for the inspector (ARCHITECTURE.md § Generation flow).
            writer.write({ type: CHAT_DATA_PARTS.prompt, data: prompt, transient: true });
            // Only explicit refusals may replay. Never replay a dropped partial stream.
            for (let attempt = 1; !deadline.aborted; attempt++) {
              const call = new AbortController();
              const logging = streamLogging(
                log,
                { error: "generation.error", end: "generation.end", abort: "generation.abort" },
                { model },
              );
              const result = streamText({
                // Auto-Parse: reasoning a model writes inside its reply, in the preset's tag, is read out.
                model: upstream.model(model, reasoning.autoParse ? reasoning.tag : null, {
                  recorder,
                  purpose: "narration",
                }),
                messages: prompt.messages.map(({ role, content }) => ({ role, content })),
                // Native block order puts system blocks between turns; chat turns themselves can
                // only be user or assistant (generateRequestSchema), so every system message is
                // one the owner's preset, character or persona produced.
                allowSystemInMessages: true,
                ...upstream.settings(prompt.settings, request.cacheKey, thinkingBudget),
                // Ends upstream work, retries' waits included, when the reply's hold ends or the
                // lifetime bound passes.
                abortSignal: AbortSignal.any([deadline, call.signal]),
                ...logging.callbacks,
              });
              const reply = toUIMessageStream({
                stream: result.stream,
                sendStart: false,
                // Reasoning is chat content for the reply's disclosure; stated, not left to the default.
                sendReasoning: true,
                // A provider still busy after the retries, or signed out, is told apart (upstream.ts).
                onError: streamFailure,
                // The model's own count calibrates later estimates and reaches the inspector,
                // with the share the provider's prompt cache served (unknown when omitted) and
                // what the model wrote, when the provider says.
                messageMetadata: ({ part }): PromptUsage | undefined => {
                  if (part.type !== "finish") return undefined;
                  const { inputTokens, ...rest } = reportedUsage(part.totalUsage);
                  calibrate(user.calibration, model, uncalibrated, inputTokens);
                  return inputTokens === undefined ? undefined : { inputTokens, ...rest };
                },
              });
              let retry = false;
              for await (const part of reply) {
                const refused =
                  (part.type === "finish" && part.finishReason === "content-filter") ||
                  (part.type === "error" && part.errorText === "upstream_refused");
                if (refused && !deadline.aborted && retryRefusal()) {
                  // A provider can leave its stream open after an error. Cancel only this attempt.
                  call.abort();
                  retry = true;
                  break;
                }
                if (part.type === "error") {
                  call.abort();
                  const retryAfterS = logging.failure()?.retryAfterS;
                  if (retryAfterS !== undefined)
                    writer.write({
                      type: CHAT_DATA_PARTS.wait,
                      data: { retryAfterS },
                      transient: true,
                    });
                  writer.write(part);
                  break;
                }
                writer.write(part);
              }
              if (!retry || deadline.aborted) break;
              writer.write({
                type: CHAT_DATA_PARTS.reset,
                data: { attempt: attempt + 1 },
                transient: true,
              });
            }
            // One settlement covers every attempt, including discarded streams.
            writer.write({
              type: CHAT_DATA_PARTS.usage,
              data: recorder.snapshot(),
              transient: true,
            });
          },
          onError: streamFailure,
        });
        // The instance stays in use until the stream ends (user.ts).
        markStreaming(c);
        // The AI SDK's comment frames keep a silent stream open through Cloudflare; the
        // deadline still ends it (keepalive.ts). The hold reads it whoever is connected.
        return held.hold(
          user,
          streamId,
          withKeepalive(
            createUIMessageStreamResponse({ stream, keepAliveMs: KEEPALIVE_INTERVAL_MS }),
            deadline,
            null,
          ),
          () => stop.abort(),
          c.get("disconnected"),
        );
      },
    )
    .post(
      "/chat/resume",
      requestLifetime(config.requestTimeoutMs, deps.onStreamingRequest),
      boundedBody(1024),
      zValidator("json", resumeRequestSchema, invalid),
      (c) => {
        const { streamId, offset } = c.req.valid("json");
        const attached = held.attach(c.var.user, streamId, offset, c.get("disconnected"));
        if (attached === "gone") return c.json({ error: "not_found" }, 404);
        if (attached === "complete") return c.body(null, 204);
        markStreaming(c);
        return attached;
      },
    )
    .post(
      "/chat/release",
      requestLifetime(config.requestTimeoutMs),
      boundedBody(1024),
      zValidator("json", releaseRequestSchema, invalid),
      (c) => {
        held.release(c.var.user, c.req.valid("json").streamId);
        return c.body(null, 204);
      },
    );
}

type ErrorBody<Code extends string> = { json: { error: Code } };

/** The RPC type, including the responses every route can get from the boundary and error handlers. */
export type ApiType = ApplyGlobalResponse<
  ReturnType<typeof createApi>,
  {
    403: ErrorBody<"forbidden">;
    405: ErrorBody<"method_not_allowed">;
    412: ErrorBody<"identity_mismatch">;
    413: ErrorBody<"payload_too_large">;
    415: ErrorBody<"unsupported_media_type">;
    500: ErrorBody<"internal">;
    503: ErrorBody<"unavailable">;
  }
>;
