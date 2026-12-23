/*
 * Every wait of the ComfyUI client, with the server's own values; tests
 * shorten them without changing what the worker retains.
 */

/** Below Bun's 10 s idle timeout, which would otherwise cut the status request first. */
export const STATUS_TIMEOUT_MS = 8_000;

/** The waits of one run, all inside its request's lifetime. */
export const RECOVERY_TIMING = {
  /** How long a run waits in a busy worker's waiting list for its lease. */
  admissionMs: 300_000,
  /** The least pause after a busy answer, whatever its Retry-After says. */
  admissionRetryMinMs: 100,
  /** How long a run waits for a worker that is starting up or briefly unreachable. */
  startingMs: 60_000,
  /** One lease or prompt submission, including the response body. */
  acknowledgementMs: 8_000,
  /** The pause between status reads, and between handshakes while the worker starts. */
  statusPollMs: 1_000,
  /** How long status reads may stay unreachable since the last answered one. */
  statusOutageMs: 30_000,
  /** The longest a finished lease is left without a renewal while its pictures are read. */
  renewalMs: 30_000,
  renewalTimeoutMs: 4_000,
  /** How long after its completion a lease's pictures may still be read. */
  terminalLimitMs: 600_000,
};
export type RecoveryTiming = typeof RECOVERY_TIMING;

/** The waits of cleanup, which outlives the run and its request. */
export const CLEANUP_TIMING = {
  /** How often plain cleanup asks whether a stopped prompt has left the queue. */
  pollMs: 1_000,
  /** How long it asks before it hands off to the follow-up. */
  pollTimeoutMs: 4_000,
  /** The pause before a failed request is tried again. */
  retryMs: 250,
  /** How often the follow-up checks the queue and the history. */
  followUpPollMs: 1_000,
  /** How long the follow-up waits for a prompt still running when the poll gave up. */
  runningLimitMs: 5 * 60_000,
  /** How long it watches after a submit without an answer, or behind a queue that could not be read. */
  uncertainLimitMs: 60_000,
};
export type CleanupTiming = typeof CLEANUP_TIMING;
