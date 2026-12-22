import {
  type ArtSurface,
  CREATOR_ART,
  type NodeMetaMap,
  nodeMetaFrom,
  objectInfoSchema,
  renderSizeOf,
  utf8Bytes,
} from "@ephemera/core";
import { z } from "zod";
import type { UpstreamFetch } from "../catalog.ts";
import { joinWork, type SharedWork, timedOut, within } from "../lifetime.ts";
import type { Logger } from "../log.ts";
import {
  canDetectFace,
  detectionPortrait,
  faceMaskGraph,
  faceReference,
  MASK_OUTPUT,
} from "./face.ts";
import { ComfyuiError, type ComfyuiFailure } from "./failure.ts";
import { createLease, type Lease, type PrivateWorker, privateWorker } from "./lease.ts";
import { portraitShaped } from "./portrait-shape.ts";
import { type ComfyuiProgress, type ProgressTracker, trackProgress } from "./progress.ts";
import { createRetirement } from "./retirement.ts";
import {
  bunSocket,
  type ComfyLink,
  type ComfySocketFactory,
  framedPng,
  openLink,
} from "./socket.ts";
import {
  CLEANUP_TIMING,
  type CleanupTiming,
  RECOVERY_TIMING,
  type RecoveryTiming,
  STATUS_TIMEOUT_MS,
} from "./timing.ts";
import { answer, type ComfyHost, createTransport, isTransient, sleep } from "./transport.ts";
import {
  fillWorkflow,
  missing,
  privateGraph,
  type RunWorkflow,
  type Workflow,
  type WorkflowGraph,
} from "./workflow.ts";

/*
 * The ComfyUI client for card portraits (PRINCIPLES.md 1 and 2). It sends one
 * image prompt to the address in settings and takes the batch back through
 * leased memory outputs or the native WebSocket; nothing is written anywhere.
 * On a private worker a job lease scopes the run and its release removes it
 * (lease.ts); on a plain ComfyUI the client removes its own prompt after every
 * run (retirement.ts). A reference image goes only to the private worker, as
 * an in-memory input of the job that its release removes; a plain ComfyUI runs
 * the text graph and never receives it, because its upload route writes to
 * disk. Cleanup runs detached from the run, so a failure is reported at once;
 * `settled` waits for it. Failures carry a reason, never ComfyUI's text.
 */

/** Every node and model of the install; a large one is a few megabytes. */
const MAX_OBJECT_INFO_BYTES = 32 * 1024 * 1024;
/** Times a private run opens its socket again; the lease's status carries it without one. */
const RECONNECTS = 3;

interface ComfyuiDeps {
  /** The app's one outbound fetch (app.ts); tests pass a fake. */
  fetch: UpstreamFetch;
  /** Bun's native WebSocket unless a test passes a fake. */
  socket?: ComfySocketFactory | undefined;
  /** `COMFYUI_API_KEY`: sent as a bearer token on every request and the WebSocket. */
  apiKey: string | undefined;
  /** `COMFYUI_CA_FILE`'s PEM text: the CA the instance's certificate must chain to. */
  ca: string | undefined;
  /** `COMFYUI_ALLOWED_ORIGINS`: the only origins any request or socket goes to. */
  allowedOrigins: readonly string[];
  sceneReference?: "classic" | "sam3";
  /** The art request's deadline, also bounding private worker execution. */
  executionTimeoutMs: number;
  /** Where a cleanup that stays unresolved is reported, by reason code only. */
  log?: Logger;
  /** The process is stopping (index.ts): follow-ups make their last check at once. */
  stopping?: AbortSignal | undefined;
  timing?: Partial<CleanupTiming>;
  recoveryTiming?: Partial<RecoveryTiming>;
}

interface Unreachable {
  reachable: false;
  reason: ComfyuiFailure;
}

/** Node classes a workflow needs and the instance does not have, and model files it does not list. */
interface Missing {
  missingNodes: string[];
  missingModels: string[];
}

export type ComfyuiStatus = Unreachable | ({ reachable: true } & Missing);

/**
 * What a live ComfyUI offers, read once: each class's meta and, against that
 * same answer, what a graph lacks. The raw `/object_info` never leaves the client.
 */
export type ComfyuiInspection =
  | Unreachable
  | {
      reachable: true;
      meta: NodeMetaMap;
      missing(workflow: Workflow, blocked?: readonly string[]): Missing;
    };

export type ComfyuiEvent =
  | ComfyuiProgress
  /**
   * The last event: exactly the run's `count` of PNGs of the expected size, in
   * batch order, and whether the reference graph painted them. A one-picture
   * workflow's batch sends one such event per picture instead, each with one PNG.
   */
  | { type: "images"; pngs: Uint8Array[]; referenceGraph: boolean };

export interface GenerateInput {
  baseUrl: string;
  /** The workflow as the route resolved it when it admitted the request (catalog.ts). */
  workflow: RunWorkflow;
  /** The image prompt; a creation draft (PRINCIPLES.md 1). */
  prompt: string;
  seed: number;
  /** How many images the batch paints, at most `CREATOR_ART.count`. */
  count: number;
  /** What the batch is for; it picks the render size of a scaled template. */
  surface: ArtSurface;
  /**
   * A PNG the workflow's reference graph loads as its image input; a creation
   * draft or character data, held in memory only. Used only on Atelier's
   * private worker, and only when the workflow has a reference graph whose
   * nodes the worker has; otherwise the text graph runs without it.
   */
  reference?: Uint8Array<ArrayBuffer>;
  /** Stored Subject portrait, only for the optional private face detection pass. */
  subjectPortrait?: Uint8Array;
  /**
   * The prompt the reference graph runs when it differs from the one the text
   * graph runs; a creation draft like `prompt`, held in memory only.
   */
  referencePrompt?: string;
  /** Ends the run; cleanup still runs, on its own deadline. */
  signal: AbortSignal;
}

/** What one `generate` call's jobs share, one after another. */
interface Turn {
  signal: AbortSignal;
  /** The last job's lease release: the worker holds one job at a time, so the next lease waits for it. */
  released?: Promise<void>;
  /** The instance's node meta, read at most once. */
  meta?: Promise<NodeMetaMap>;
}

/** The graph one job runs, and the image input it is filled with once the worker has it. */
interface Painting {
  graph: (image: string) => WorkflowGraph;
  /** The save node. */
  output: string;
  image?: Uint8Array<ArrayBuffer>;
}

const submitSchema = z.object({
  prompt_id: z.string().min(1).max(128),
  node_errors: z.record(z.string(), z.unknown()).optional(),
});

/** The content-free error for anything that ended a run or a status check. */
function failure(error: unknown, signal: AbortSignal): ComfyuiError {
  if (signal.aborted) {
    return new ComfyuiError("aborted", timedOut(signal) ? "timeout" : "comfyui");
  }
  return error instanceof ComfyuiError ? error : new ComfyuiError("unreachable");
}

/**
 * The size a graph renders at: its family's render size for the surface and
 * the factor back to the portrait size when it scales its result down, else
 * the portrait size.
 */
function sized(workflow: Workflow, surface: ArtSurface) {
  if (!workflow.scaled) return { width: CREATOR_ART.width, height: CREATOR_ART.height };
  const render = renderSizeOf(workflow.family, surface);
  return { ...render, scale: CREATOR_ART.width / render.width };
}

/** The workflow as the instance runs it: on the private worker, its private graph. */
const asRun = <T extends Workflow>(workflow: T, worker: PrivateWorker | undefined): T =>
  worker ? { ...workflow, graph: privateGraph(workflow.graph, "readiness") } : workflow;

/** A plain ComfyUI's pictures, from the save node's binary frames; without the socket they are lost. */
async function* nativePictures(
  link: ComfyLink,
  progress: ProgressTracker,
  run: { promptId: string; output: string; count: number },
): AsyncGenerator<ComfyuiProgress, Uint8Array[], undefined> {
  const pngs: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const frame = await link.next();
    if (typeof frame === "string") {
      const { events, end } = progress.read(frame);
      yield* events;
      if (end === "failed") throw new ComfyuiError("execution");
      if (end === undefined) continue;
      if (pngs.length !== run.count) throw new ComfyuiError("invalid_output");
      return pngs;
    }
    if (!frame) throw new ComfyuiError("socket");
    const png = progress.saving() ? framedPng(frame, run.promptId, run.output) : undefined;
    if (png === undefined) continue;
    size += png.byteLength;
    if (png.byteLength > CREATOR_ART.imageBytes || size > CREATOR_ART.batchBytes)
      throw new ComfyuiError("oversized");
    if (pngs.length === run.count || !(await portraitShaped(png)))
      throw new ComfyuiError("invalid_output");
    pngs.push(png);
  }
}

export function createComfyui(deps: ComfyuiDeps) {
  const cleanup = { ...CLEANUP_TIMING, ...deps.timing };
  const recovery = { ...RECOVERY_TIMING, ...deps.recoveryTiming };
  const executionSeconds = Math.ceil(deps.executionTimeoutMs / 1_000);
  const stopping = deps.stopping ?? new AbortController().signal;
  const { allows, host: hostAt } = createTransport({ ...deps, socket: deps.socket ?? bunSocket });
  const { retire, release } = createRetirement({ timing: cleanup, stopping, log: deps.log });
  /** Runs in progress, and cleanup still running after its run ended. */
  const pending = new Set<Promise<void>>();
  /** `/object_info` reads in progress, by address: only simultaneous ones share work. */
  const inventories = new Map<string, SharedWork<NodeMetaMap>>();

  async function inventory(host: ComfyHost, signal: AbortSignal): Promise<NodeMetaMap> {
    signal.throwIfAborted();
    const read = async (left: AbortSignal) => {
      const bounded = within(AbortSignal.any([left, stopping]), STATUS_TIMEOUT_MS);
      const response = await host.call("/object_info", bounded);
      const max = MAX_OBJECT_INFO_BYTES;
      return nodeMetaFrom(await answer(response, objectInfoSchema, bounded, { max }));
    };
    const meta = await joinWork(inventories, host.href, read, signal);
    if (meta === undefined) throw signal.reason;
    return meta;
  }

  /**
   * The instance's node meta and a `missing` that answers any graph against
   * that one `/object_info` answer, within the status deadline. The server's
   * allowlist is the caller's to apply.
   */
  async function inspect(input: {
    baseUrl: string;
    signal: AbortSignal;
  }): Promise<ComfyuiInspection> {
    const signal = within(input.signal, STATUS_TIMEOUT_MS);
    try {
      const host = hostAt(input.baseUrl);
      const worker = await privateWorker(host, executionSeconds, signal);
      if (worker?.ready === false) throw new ComfyuiError("not_ready");
      const meta = await inventory(host, signal);
      return {
        reachable: true,
        meta,
        missing: (workflow, blocked) =>
          missing(asRun(workflow, worker), meta, worker?.allowed_nodes, blocked),
      };
    } catch (error) {
      return { reachable: false, reason: failure(error, signal).reason };
    }
  }

  /** The workflow's readiness; classes the allowlist no longer admits count as missing nodes. */
  async function status(input: {
    baseUrl: string;
    workflow: RunWorkflow;
    signal: AbortSignal;
  }): Promise<ComfyuiStatus> {
    const result = await inspect(input);
    if (!result.reachable) return result;
    return { reachable: true, ...result.missing(input.workflow, input.workflow.blocked) };
  }

  /** Runs work apart from the run that needs it, failures included, until `settled`. */
  function detach(work: Promise<unknown>): Promise<void> {
    const running: Promise<void> = work
      .then(
        () => {},
        () => {},
      )
      .finally(() => pending.delete(running));
    pending.add(running);
    return running;
  }

  /** Every run and every cleanup started so far has ended, follow-ups included. */
  async function settled() {
    while (pending.size > 0) await Promise.all(pending);
  }

  /**
   * A run's handshake. While the worker starts, answering not ready or not
   * answering at all, it is asked again each status poll for up to
   * `startingMs`, said once as `starting`; after that the last failure stands.
   */
  async function* startedWorker(
    host: ComfyHost,
    signal: AbortSignal,
  ): AsyncGenerator<ComfyuiProgress, PrivateWorker | undefined, undefined> {
    const starting = within(signal, recovery.startingMs);
    for (let announced = false; ; announced = true) {
      let last = new ComfyuiError("not_ready");
      try {
        // Each attempt ends with the start-up wait or its own deadline, so a stalled one cannot outlast either.
        const attempt = within(starting, STATUS_TIMEOUT_MS);
        const worker = await privateWorker(host, executionSeconds, attempt);
        if (worker?.ready !== false) return worker;
      } catch (error) {
        // Only a request that got no answer, in time or at all, is retried; every answered failure stands.
        if (signal.aborted || error instanceof ComfyuiError) throw error;
        last = new ComfyuiError("unreachable");
      }
      if (!announced && !starting.aborted)
        yield { type: "progress", phase: "starting", value: 0, max: 1 };
      await sleep(recovery.statusPollMs, starting).catch((error: unknown) => {
        throw signal.aborted ? error : last;
      });
    }
  }

  /**
   * What a job runs on this instance. The reference graph needs the private
   * worker, an image and every node class and model it names, read from one
   * `/object_info` answer and the submission allowlist; otherwise the text
   * graph runs, and what the worker lacks is logged by reason only.
   */
  async function paintingFor(
    host: ComfyHost,
    worker: PrivateWorker | undefined,
    input: GenerateInput,
    turn: Turn,
    detecting: boolean,
  ): Promise<Painting> {
    const { workflow, reference: image, surface } = input;
    const { prompt, seed, count } = input;
    const text: Painting = {
      output: workflow.output,
      graph: () =>
        fillWorkflow(workflow.graph, { prompt, seed, count, ...sized(workflow, surface) }),
    };
    const { reference } = workflow;
    if (worker === undefined || image === undefined || reference === undefined) return text;
    turn.meta ??= inventory(host, turn.signal);
    const lacks = missing(asRun(reference, worker), await turn.meta, worker.allowed_nodes);
    if (lacks.missingNodes.length > 0 || lacks.missingModels.length > 0) {
      const errorClass = lacks.missingNodes.length > 0 ? "missing_nodes" : "missing_models";
      // Only the render pass falls back to text; a detection that stops before it says nothing.
      if (!detecting)
        deps.log?.warn({ event: "comfyui.reference", referenceGraph: false, errorClass });
      return text;
    }
    return {
      output: reference.output,
      image,
      graph: (referenceImage) =>
        fillWorkflow(reference.graph, {
          prompt: input.referencePrompt ?? prompt,
          seed,
          count,
          ...sized(reference, surface),
          referenceImage,
        }),
    };
  }

  /**
   * A leased job's pictures. The lease's own status is the only word on its
   * completion: it is read each status poll, and at once when the socket is
   * lost or says the prompt ended. That word comes twice, before the worker
   * marks the job done and after, so each one asks. The socket only adds
   * progress; without it the lease's state still moves it on.
   */
  async function* leasedPictures(
    lease: Lease,
    connect: () => Promise<ComfyLink>,
    first: ComfyLink | undefined,
    progress: ProgressTracker,
    run: { count: number; submittedAt: number; ambiguous: boolean; signal: AbortSignal },
  ): AsyncGenerator<ComfyuiProgress, Uint8Array[], undefined> {
    const { count, signal } = run;
    let link = first;
    let reconnects = RECONNECTS;
    /** When the job was last known unfinished: completion may precede a lost acknowledgement. */
    let unfinishedAt = run.submittedAt;
    let answeredAt = performance.now();
    let pollAt = run.ambiguous ? 0 : answeredAt + recovery.statusPollMs;
    for (;;) {
      const now = performance.now();
      if (now >= pollAt) {
        pollAt = now + recovery.statusPollMs;
        const read = await lease.status(count, signal).catch((error: unknown) => {
          // This bounded outage wait stays below the worker's ownership-silence window.
          const outage = performance.now() - answeredAt >= recovery.statusOutageMs;
          const answered = error instanceof ComfyuiError && error.reason !== "unreachable";
          if (signal.aborted || answered || outage) throw error;
        });
        if (read) {
          answeredAt = performance.now();
          if (read.state === "completed") {
            yield* progress.sending();
            return await lease.retrieve(read.outputs, unfinishedAt, signal);
          }
          unfinishedAt = now;
          if (read.state === "running") yield* progress.started();
          if (link === undefined && reconnects-- > 0) link = await connect().catch(() => undefined);
        }
      }
      if (link === undefined) {
        await sleep(recovery.statusPollMs, signal);
        continue;
      }
      const frame = await link.next(recovery.statusPollMs);
      if (frame === null) {
        link.close();
        link = undefined;
        progress.disconnected();
        pollAt = 0;
      } else if (typeof frame === "string") {
        const { events, end } = progress.read(frame);
        yield* events;
        if (end !== undefined) pollAt = 0;
      }
    }
  }

  /**
   * One job: progress while ComfyUI works, then exactly `count` PNGs, or a
   * ComfyuiError. The WebSocket opens before the prompt is submitted under a
   * client-chosen id (the lease id on a private worker), so cleanup never
   * depends on the submit answer; it opens while the lease is taken and the
   * image uploaded. With `face`, a portrait padded to the batch's size, the
   * private worker paints that face's mask instead; a worker that cannot ends
   * the job without pictures.
   */
  async function* job(
    input: GenerateInput,
    turn: Turn,
    face?: Uint8Array<ArrayBuffer>,
  ): AsyncGenerator<ComfyuiEvent, void, undefined> {
    const { count, workflow } = input;
    const { signal } = turn;
    // The routes refuse a blocked workflow already; the run boundary holds the rule too.
    if (workflow.blocked.length > 0) throw new ComfyuiError("blocked");
    const promptId = crypto.randomUUID();
    /** Ends every socket of this job with it. */
    const over = new AbortController();
    let lease: Lease | undefined;
    /** What a plain instance may hold: prompt ids, one of another name included, and whether the submit answered. */
    let submitted: { host: ComfyHost; ids: string[]; answered: boolean } | undefined;
    let completed = false;
    // A run counts as pending until its cleanup is detached, so a stop waits for that cleanup too.
    const ran = Promise.withResolvers<void>();
    void detach(ran.promise);
    try {
      const host = hostAt(input.baseUrl);
      const worker = yield* startedWorker(host, signal);
      if (count > Math.min(CREATOR_ART.count, worker?.limits.max_images ?? CREATOR_ART.count))
        throw new ComfyuiError("not_ready");
      let painting = await paintingFor(host, worker, input, turn, face !== undefined);
      if (worker) {
        lease = createLease(host, promptId, worker, { executionSeconds, recovery, cleanup });
        const allowed = new Set(worker.allowed_nodes);
        const graph = privateGraph(painting.graph("readiness"), promptId);
        if (Object.values(graph).some((node) => !allowed.has(node.class_type)))
          throw new ComfyuiError("not_ready");
      }
      const referenceGraph = painting.image !== undefined;
      if (face) {
        // Detection has no plain or text mode; without its dependencies it is skipped before
        // admission. The worker charges uploads to the shared max_payload_bytes budget.
        if (!worker || !turn.meta || !referenceGraph) return;
        if (!canDetectFace(await turn.meta, worker.allowed_nodes)) return;
        if (face.byteLength > worker.limits.max_payload_bytes) return;
        const graph = (image: string) => faceMaskGraph(image, promptId);
        painting = { graph, output: MASK_OUTPUT, image: face };
      }
      if (lease && (painting.image?.byteLength ?? 0) > lease.maxImageBytes) {
        if (face) return;
        throw new ComfyuiError("oversized");
      }

      const clientId = crypto.randomUUID();
      const connected = AbortSignal.any([signal, over.signal]);
      const connect = () => openLink(() => host.socket(clientId), connected, lease === undefined);
      const linked = connect().then(
        (link) => ({ link }),
        (error: unknown) => ({ link: undefined, error }),
      );
      let image = "";
      if (lease) {
        await turn.released;
        yield* lease.admit(signal);
        if (painting.image) image = await lease.upload(painting.image, signal);
      }
      const graph = lease ? privateGraph(painting.graph(image), promptId) : painting.graph(image);
      const body = JSON.stringify({ prompt: graph, client_id: clientId, prompt_id: promptId });
      if (worker && utf8Bytes(body) > worker.limits.max_payload_bytes)
        throw new ComfyuiError("oversized");
      const opened = await linked;
      signal.throwIfAborted();
      if (!lease && !opened.link) throw opened.error;

      submitted = { host, ids: [promptId], answered: false };
      const submittedAt = performance.now();
      const bounded = lease ? within(signal, recovery.acknowledgementMs) : signal;
      let ambiguous = false;
      try {
        const response = await host.call("/prompt", bounded, { method: "POST", body });
        // The status settles it: a body lost after it does not unsay that the prompt was taken.
        submitted.answered = !isTransient(response.status);
        const acknowledged = await answer(response, submitSchema, bounded, {
          failures: { 400: "rejected" },
        });
        if (acknowledged.prompt_id !== promptId) {
          submitted.ids.push(acknowledged.prompt_id);
          throw new ComfyuiError("invalid_response");
        }
        if (Object.keys(acknowledged.node_errors ?? {}).length > 0)
          throw new ComfyuiError("rejected");
      } catch (error) {
        const definitive = error instanceof ComfyuiError && !error.transient;
        if (!lease || signal.aborted || definitive) throw error;
        // The original POST may still be admitted. Its existing lease is read, never POSTed again.
        ambiguous = true;
      }

      const progress = trackProgress({ promptId, graph, output: painting.output, count });
      yield progress.queued;
      let pngs: Uint8Array[];
      if (lease) {
        const run = { count, submittedAt, signal, ambiguous };
        pngs = yield* leasedPictures(lease, connect, opened.link, progress, run);
      } else {
        const run = { promptId, output: painting.output, count };
        pngs = yield* nativePictures(opened.link as ComfyLink, progress, run);
      }
      signal.throwIfAborted();
      completed = true;
      yield { type: "images", pngs, referenceGraph };
    } catch (error) {
      completed = false;
      throw failure(error, signal);
    } finally {
      over.abort();
      // Cleanup holds ids and flags only, never the prompt or the batch.
      if (lease?.mayExist) {
        turn.released = detach(release(lease.release));
      } else if (submitted) {
        const { host, ids, answered } = submitted;
        const ended = { answered, completed: completed && !signal.aborted };
        // No later job waits for a plain instance's cleanup, which can take long.
        void detach(
          (async () => {
            for (const id of ids) await retire(host, id, ended);
          })(),
        );
      }
      ran.resolve();
    }
  }

  /**
   * The Subject's face cropped from the stored portrait, when scene detection
   * is on and the private worker finds one; undefined keeps the classic crop.
   * Only waits say so: detection's picture and progress never enter the scene stream.
   */
  async function* detectedFace(
    input: GenerateInput,
    turn: Turn,
  ): AsyncGenerator<ComfyuiEvent, Uint8Array<ArrayBuffer> | undefined, undefined> {
    const { workflow, subjectPortrait: portrait } = input;
    if (
      deps.sceneReference !== "sam3" ||
      input.surface !== "scene" ||
      input.count !== 1 ||
      portrait === undefined ||
      input.reference === undefined ||
      workflow.reference === undefined ||
      workflow.family !== "h3"
    )
      return undefined;
    if (turn.signal.aborted) throw failure(turn.signal.reason, turn.signal);
    const frame = await detectionPortrait(portrait);
    if (frame === undefined) return undefined;
    let mask: Uint8Array | undefined;
    for await (const event of job(input, turn, frame.png)) {
      if (event.type === "images") mask = event.pngs[0];
      else if (["starting", "busy", "loading"].includes(event.phase)) yield event;
    }
    return mask && faceReference(portrait, frame, mask);
  }

  /**
   * One batch: progress while ComfyUI works, then exactly `count` PNGs, or a
   * ComfyuiError. A workflow whose text graph paints one picture per run
   * paints a batch above one as that many jobs in turn, each with its own
   * seed: run i takes the chosen seed plus i, its progress names its picture,
   * and its one PNG is passed on as soon as it is in. On a private worker the
   * next job asks for its lease only once the last one's release has ended,
   * since the worker holds one job at a time and would call the batch's own
   * next picture busy. A stop between two runs submits no further job.
   */
  async function* generate(input: GenerateInput): AsyncGenerator<ComfyuiEvent, void, undefined> {
    const signal = AbortSignal.any([input.signal, stopping]);
    const turn: Turn = { signal };
    const face = yield* detectedFace(input, turn);
    const batch = face === undefined ? input : { ...input, reference: face };
    if (!input.workflow.single || input.count === 1) return yield* job(batch, turn);
    let size = 0;
    for (let index = 0; index < input.count; index++) {
      if (signal.aborted) throw failure(signal.reason, signal);
      const picture = { number: index + 1, of: input.count };
      const seed = (input.seed + index) % 2 ** 32;
      for await (const event of job({ ...batch, count: 1, seed }, turn)) {
        if (event.type === "images") for (const png of event.pngs) size += png.byteLength;
        if (size > CREATOR_ART.batchBytes) throw new ComfyuiError("oversized");
        yield event.type === "progress" ? { ...event, picture } : event;
      }
    }
  }

  return { allows, status, inspect, generate, settled };
}

export type Comfyui = ReturnType<typeof createComfyui>;
