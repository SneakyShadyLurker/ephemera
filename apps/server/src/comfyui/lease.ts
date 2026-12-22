import { CREATOR_ART } from "@ephemera/core";
import { z } from "zod";
import { readBounded, within } from "../lifetime.ts";
import { ComfyuiError } from "./failure.ts";
import { portraitShaped } from "./portrait-shape.ts";
import type { ComfyuiProgress } from "./progress.ts";
import { type CleanupTiming, type RecoveryTiming, STATUS_TIMEOUT_MS } from "./timing.ts";
import { answer, bodyOf, type ComfyHost, discard, ok, retried, sleep } from "./transport.ts";

/*
 * Atelier's private worker (PRINCIPLES.md 1): the handshake that tells it
 * from a plain ComfyUI, and one job's lease: its place in the worker's
 * waiting list, its reference image as an in-memory input, its status, its
 * pictures with the lease renewed while they are read, and the release that
 * removes the job with its inputs and outputs. Native history is never asked for.
 */

const OUTPUT_TIMEOUT_MS = 60_000;
/** Pictures of one batch read at once. */
const DOWNLOADS_AT_ONCE = 4;

const workerSchema = z.object({
  protocol: z.literal(2),
  ready: z.boolean(),
  capabilities: z.object({
    job_status: z.literal(true),
    image_outputs: z.literal(true),
    preview_control: z.literal(true),
    lease_renewal: z.literal(true),
    job_admission: z.literal(true),
    execution_budget: z.literal(true),
    residency_tracking: z.literal(true),
  }),
  worker_build: z.string().regex(/^[a-f0-9]{64}$/),
  allowed_nodes: z.array(z.string().min(1)),
  limits: z.object({
    max_jobs: z.int().positive(),
    max_payload_bytes: z.int().positive(),
    max_image_bytes: z.int().positive(),
    max_images: z.int().positive(),
    pre_submit_seconds: z.int().positive(),
    terminal_idle_seconds: z.int().positive(),
    terminal_max_seconds: z.int().positive(),
    max_execution_seconds: z.int().positive(),
  }),
});
export type PrivateWorker = z.infer<typeof workerSchema>;

const leaseSchema = z.object({ protocol: z.literal(2), ready: z.literal(true) });
const busySchema = z.strictObject({ error: z.literal("worker_busy") });
const renewedSchema = z.strictObject({ ok: z.literal(true) });
const statusSchema = z.strictObject({
  state: z.enum(["leased", "queued", "running", "completed", "failed", "released"]),
  outputs: z
    .array(
      z.strictObject({
        id: z.uuid(),
        bytes: z.int().min(1).max(CREATOR_ART.imageBytes),
        mediaType: z.literal("image/png"),
      }),
    )
    .max(CREATOR_ART.count),
});
type LeaseStatus = z.infer<typeof statusSchema>;

/** A lease the worker no longer has is a run it ended. */
const GONE = { 404: "execution" } as const;

/**
 * The private worker at an address, or undefined for a plain ComfyUI: only a
 * missing private endpoint selects native mode, and an invalid handshake or a
 * worker that would not run for `executionSeconds` fails closed. The worker
 * may still be starting (`ready`).
 */
export async function privateWorker(
  host: ComfyHost,
  executionSeconds: number,
  signal: AbortSignal,
): Promise<PrivateWorker | undefined> {
  const response = await host.call("/atelier/v1/privacy", signal);
  if (response.status === 404) {
    await discard(response);
    return undefined;
  }
  const worker = await answer(response, workerSchema, signal, { invalid: "not_ready" });
  if (!(executionSeconds > 0 && executionSeconds <= worker.limits.max_execution_seconds))
    throw new ComfyuiError("not_ready");
  return worker;
}

/** A busy worker's waiting-list place, 1 being next; anything but a positive safe integer is unknown. */
function queuePosition(header: string | null): number | undefined {
  const place = /^\d+$/.test(header?.trim() ?? "") ? Number(header) : 0;
  return Number.isSafeInteger(place) && place > 0 ? place : undefined;
}

/** A busy worker's Retry-After in milliseconds: numeric seconds only, else one; at most five. */
function busyWait(header: string | null): number {
  const seconds = /^\d+(\.\d+)?$/.test(header?.trim() ?? "") ? Number(header) : 1;
  return Math.min(5_000, seconds * 1_000);
}

/** One job's lease on `worker`, under an id of the caller's choosing. */
export function createLease(
  host: ComfyHost,
  id: string,
  worker: PrivateWorker,
  deps: {
    executionSeconds: number;
    recovery: RecoveryTiming;
    cleanup: CleanupTiming;
  },
) {
  const { recovery } = deps;
  const { limits } = worker;
  const path = `/atelier/v1/jobs/${id}`;
  /** The largest picture the worker and Ephemera both take. */
  const maxImageBytes = Math.min(CREATOR_ART.imageBytes, limits.max_image_bytes);
  let mayExist = false;

  /** Asks for the lease, waiting its turn while the worker is busy; each new place is said once. */
  async function* admit(signal: AbortSignal): AsyncGenerator<ComfyuiProgress, void, undefined> {
    const admission = within(signal, recovery.admissionMs);
    /** The POST without an answer yet; none while a busy worker's wait runs. */
    let attempt: AbortSignal | undefined;
    let said: { position: number | undefined } | undefined;
    try {
      for (;;) {
        admission.throwIfAborted();
        attempt = within(admission, recovery.acknowledgementMs);
        // An unanswered POST might have created a lease. Only definite busy permits another POST.
        mayExist = true;
        const response = await host.call(path, attempt, {
          method: "POST",
          body: JSON.stringify({
            previews: false,
            imageOutputs: true,
            executionTimeoutSeconds: deps.executionSeconds,
          }),
        });
        if (response.status === 409) mayExist = false;
        if (response.status !== 429) {
          await answer(response, leaseSchema, attempt, { invalid: "not_ready" });
          return;
        }
        await bodyOf(response, busySchema, attempt, { invalid: "not_ready" });
        mayExist = false;
        attempt = undefined;
        const position = queuePosition(response.headers.get("Atelier-Queue-Position"));
        if (said === undefined || said.position !== position)
          yield {
            type: "progress",
            phase: "busy",
            value: 0,
            max: 1,
            ...(position === undefined ? {} : { position }),
          };
        said = { position };
        const wait = busyWait(response.headers.get("Retry-After"));
        await sleep(Math.max(recovery.admissionRetryMinMs, wait), admission);
      }
    } catch (error) {
      // A previous busy reply says nothing about a new POST whose answer never arrived.
      if (!signal.aborted && (admission.aborted || attempt?.aborted))
        throw new ComfyuiError("not_ready", said && !attempt ? "comfyui_busy" : "timeout");
      throw error;
    }
  }

  /** Puts the image into the job as an in-memory input, under a fresh asset id; answers its name in the graph. */
  async function upload(image: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string> {
    const asset = crypto.randomUUID();
    try {
      await host.send(`${path}/inputs/${asset}`, signal, { method: "PUT", body: image });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ComfyuiError("upload");
    }
    return `${id}:${asset}`;
  }

  /** The job's state, the only word on its completion; a job that ended without pictures throws. */
  async function status(count: number, signal: AbortSignal): Promise<LeaseStatus> {
    const bounded = within(signal, STATUS_TIMEOUT_MS);
    const { state, outputs } = await answer(await host.call(path, bounded), statusSchema, bounded, {
      failures: GONE,
    });
    if (state === "failed" || state === "released") throw new ComfyuiError("execution");
    if (
      state === "completed" &&
      (outputs.length !== count ||
        new Set(outputs.map((image) => image.id)).size !== count ||
        outputs.some((image) => image.bytes > maxImageBytes) ||
        outputs.reduce((total, image) => total + image.bytes, 0) > CREATOR_ART.batchBytes)
    )
      throw new ComfyuiError("invalid_output");
    return { state, outputs };
  }

  const retry = { timeoutMs: OUTPUT_TIMEOUT_MS, pauseMs: deps.cleanup.retryMs };

  const download = (output: LeaseStatus["outputs"][number], signal: AbortSignal) =>
    retried(
      async (attempt) => {
        const response = await ok(await host.call(`${path}/outputs/${output.id}`, attempt), GONE);
        const type = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
        if (type !== "image/png" || response.body === null) {
          await discard(response);
          throw new ComfyuiError("invalid_output");
        }
        const png = await readBounded(response.body, output.bytes, attempt);
        attempt.throwIfAborted();
        if (png === undefined) throw new ComfyuiError("oversized");
        if (png.byteLength !== output.bytes || !(await portraitShaped(png)))
          throw new ComfyuiError("invalid_output");
        return png;
      },
      { ...retry, signal },
    );

  /** Renewal never creates a lease. A missing lease is terminal, not a reason to retry. */
  const renew = (signal: AbortSignal) =>
    retried(
      async (attempt) => {
        const response = await host.call(`${path}/renew`, attempt, { method: "POST" });
        await answer(response, renewedSchema, attempt, { failures: GONE });
      },
      { ...retry, timeoutMs: recovery.renewalTimeoutMs, signal },
    );

  /**
   * A completed job's pictures in batch order. `unfinishedAt` is when the job
   * was last known to run, so its age is never taken as less than it is: a
   * renewal goes out whenever the lease was left alone for `renewalMs` or half
   * the worker's idle grace, and reading ends at the terminal bound. Owns all
   * of this work until every request has stopped.
   */
  async function retrieve(
    outputs: LeaseStatus["outputs"],
    unfinishedAt: number,
    signal: AbortSignal,
  ): Promise<Uint8Array[]> {
    const age = performance.now() - unfinishedAt;
    const budget = Math.min(recovery.terminalLimitMs, limits.terminal_max_seconds * 1_000) - age;
    if (budget <= 0) throw new ComfyuiError("execution");
    const owned = new AbortController();
    const reading = AbortSignal.any([within(signal, Math.ceil(budget)), owned.signal]);
    const interval = Math.min(recovery.renewalMs, limits.terminal_idle_seconds * 500);
    const renewal = (async () => {
      for (let due = Math.max(0, interval - age); ; due = interval) {
        await sleep(due, reading);
        await renew(reading);
      }
    })().catch((error: unknown) => owned.abort(error));
    const pngs: Uint8Array[] = new Array(outputs.length);
    const queue = outputs.entries();
    const readNext = async () => {
      for (const [index, output] of queue) pngs[index] = await download(output, reading);
    };
    try {
      // The first failure, a renewal's included, ends its siblings.
      await Promise.all(
        Array.from({ length: DOWNLOADS_AT_ONCE }, () =>
          readNext().catch((error: unknown) => owned.abort(error)),
        ),
      );
      reading.throwIfAborted();
      return pngs;
    } finally {
      owned.abort();
      await renewal;
    }
  }

  return {
    maxImageBytes,
    /** Whether the worker may hold the lease, so it must be released. */
    get mayExist() {
      return mayExist;
    },
    admit,
    upload,
    status,
    retrieve,
    /** Removes or interrupts the job at once; an unconfirmed release is tried again, then reported. */
    release: (signal: AbortSignal) => host.send(path, signal, { method: "DELETE" }),
  };
}
export type Lease = ReturnType<typeof createLease>;
