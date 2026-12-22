import { z } from "zod";
import type { Logger } from "../log.ts";
import type { CleanupTiming } from "./timing.ts";
import { answer, type ComfyHost, retried, sleep } from "./transport.ts";

/*
 * What a run leaves behind, removed (PRINCIPLES.md 1). The private worker's
 * release removes everything at once. On a plain ComfyUI the client removes
 * its own prompt from the queue and the history and asks the instance to drop
 * its executor cache, with a follow-up for a prompt it could not see leave.
 * Every call runs on its own deadline, never on the request's signal, and
 * holds ids and flags only.
 */

/** The deadline of each cleanup call. */
const CLEANUP_TIMEOUT_MS = 4_000;
/** Every queued graph, other clients' included. */
const MAX_QUEUE_BYTES = 16 * 1024 * 1024;
const queueSchema = z.object({
  queue_running: z.array(z.array(z.unknown())),
  queue_pending: z.array(z.array(z.unknown())),
});
const historySchema = z.record(z.string(), z.unknown()).catch({});

/** Why a cleanup ended unresolved; the log line's only detail. */
type Unresolved =
  | "lease_release"
  | "queue_delete"
  | "history_delete"
  | "cache_release"
  | "still_queued"
  | "queue_unreadable";

export function createRetirement({
  timing,
  stopping,
  log,
}: {
  timing: CleanupTiming;
  /** The process is stopping: follow-ups make their last check at once. */
  stopping: AbortSignal;
  log: Logger | undefined;
}) {
  const unresolved = (reason: Unresolved) =>
    log?.warn({ event: "comfyui.cleanup.unresolved", errorClass: reason });

  const never = new AbortController().signal;
  /** One cleanup request with its tries, whatever fails it; false, and reported, when all failed. */
  const settled = (reason: Unresolved, request: (signal: AbortSignal) => Promise<void>) =>
    retried(request, {
      signal: never,
      timeoutMs: CLEANUP_TIMEOUT_MS,
      pauseMs: timing.retryMs,
      again: () => true,
    }).then(
      () => true,
      () => {
        unresolved(reason);
        return false;
      },
    );
  const deadline = () => AbortSignal.timeout(CLEANUP_TIMEOUT_MS);

  /**
   * Plain ComfyUI: validated success first gets a bounded wait for native
   * task_done. Failed or aborted runs repeat atomic cancellation of their
   * own id while the job remains pending or running. Cleanup prefers observed
   * retirement before deleting history and dropping the cache, but an unreadable
   * queue cannot suppress those attempts past the bounded wait. ComfyUI moves a
   * finished prompt from the queue to its history in one step, so a prompt
   * in neither stays out. A submit without an answer (`answered`) may still be
   * admitted later, and a queue that cannot be read says nothing; both, and a
   * prompt still running when the poll's deadline passes, are left to a follow-up.
   */
  async function retire(
    host: ComfyHost,
    id: string,
    { answered, completed }: { answered: boolean; completed: boolean },
  ): Promise<void> {
    /** Where the prompt stands in the queue. */
    const placed = async (signal: AbortSignal) => {
      const queue = await answer(await host.call("/queue", signal), queueSchema, signal, {
        max: MAX_QUEUE_BYTES,
      });
      const has = (items: unknown[][]) => items.some((item) => item[1] === id);
      if (has(queue.queue_pending)) return "pending";
      return has(queue.queue_running) ? "running" : "out";
    };
    /** Whether the history holds the prompt, the proof it left the queue; its entry is never read further. */
    const inHistory = async (signal: AbortSignal) => {
      try {
        const response = await host.call(`/history/${encodeURIComponent(id)}`, signal);
        const entries = await answer(response, historySchema, signal, { max: MAX_QUEUE_BYTES });
        return Object.hasOwn(entries, id);
      } catch {
        return false;
      }
    };
    /** Atomic own-job cancellation never falls back to a global interrupt. */
    const cancel = (signal: AbortSignal) =>
      host.send(`/api/jobs/${encodeURIComponent(id)}/cancel`, signal, { method: "POST" });

    /** Whether the executor cache was dropped, and whether that was after the prompt left. */
    let freed: "no" | "early" | "retired" = "no";
    /** Scoped history deletion may repeat; instance-wide eviction needs failure or fresh retirement evidence. */
    const forget = async (retired: boolean) => {
      await settled("history_delete", (signal) =>
        host.send("/history", signal, { method: "POST", body: JSON.stringify({ delete: [id] }) }),
      );
      if (freed === "retired" || (freed === "early" && !retired)) return;
      const body = JSON.stringify({ unload_models: false, free_memory: true });
      const dropped = await settled("cache_release", (signal) =>
        host.send("/free", signal, { method: "POST", body }),
      );
      if (dropped) freed = retired ? "retired" : "early";
    };

    const poll = AbortSignal.timeout(timing.pollTimeoutMs);
    /** Seen in the queue, and whether it ran when last seen. */
    let seen = false;
    let running = false;
    let retired = false;
    try {
      for (;;) {
        retired = await inHistory(poll);
        if (retired) break;
        // A successful run's unreadable queue is asked again: nothing of it is cancelled.
        const where = await placed(poll).catch((error: unknown) => {
          if (completed && !poll.aborted) return "unknown";
          throw error;
        });
        if (where === "out") {
          retired = answered || seen;
          break;
        }
        if (where !== "unknown") {
          seen = true;
          running = where === "running";
          if (!completed) await cancel(poll);
        }
        await sleep(timing.pollMs, poll);
      }
    } catch {
      // The queue could not be read or the poll gave up: the prompt is cancelled by its id.
      if (!completed) await settled("queue_delete", cancel);
    }
    // A stalled queue must not suppress retention cleanup. History may already prove native retirement.
    retired ||= await inHistory(deadline());
    await forget(retired);
    if (retired) return;

    /*
     * The follow-up, tied to no request, for a prompt cleanup could not
     * settle: one still running when the poll gave up (such as a batch that
     * finishes its current node before it stops), one whose submit got no
     * answer, which ComfyUI may still admit, or one behind a queue that could
     * not be read. It repeats scoped cancellation while the id is pending or
     * running; once it has left, its history entry and the cache go. A prompt
     * that may arrive late counts as gone only once it was seen. It stops at
     * its limit, or after one last check when the process stops, and logs a
     * prompt it could not see leave.
     */
    const limitMs = running && answered ? timing.runningLimitMs : timing.uncertainLimitMs;
    const limit = AbortSignal.any([AbortSignal.timeout(limitMs), stopping]);
    seen ||= answered;
    for (let last = false; ; ) {
      await sleep(timing.followUpPollMs, limit).catch(() => {
        last = true;
      });
      // Own history is inserted atomically with retirement; a global queue read need not work.
      if (await inHistory(deadline())) return forget(true);
      const signal = deadline();
      const where = await placed(signal).catch(() => "unknown");
      if (where === "out") {
        if (seen || (await inHistory(signal))) return forget(true);
      } else if (where === "unknown") {
        // Retirement may have happened during a failed or stalled queue read.
        const left = await inHistory(deadline());
        if (!left && !completed) await cancel(deadline()).catch(() => {});
        await forget(left);
        if (left) return;
      } else {
        seen = true;
        // A successful cancel can miss native execution's handoff. Only leaving the queue settles it.
        await cancel(signal).catch(() => {});
      }
      if (last) {
        if (where !== "out") unresolved(where === "unknown" ? "queue_unreadable" : "still_queued");
        return;
      }
    }
  }

  return {
    retire,
    release: (request: (signal: AbortSignal) => Promise<void>) => settled("lease_release", request),
  };
}
