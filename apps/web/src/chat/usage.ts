import {
  type CallAccounting,
  type CallPurpose,
  type CallRecord,
  type InspectedPrompt,
  UPSTREAM_FAILURES,
} from "@ephemera/core";
import { cacheBreak } from "./cache-break.ts";

export const LEDGER_LIMIT = 512;
export interface UsageRequest {
  id: string;
  generation: string | null;
  purpose: CallPurpose;
  model: string;
  order?: number;
}
export interface LedgerCall extends UsageRequest {
  record: CallRecord;
  /** The browser has no server receipt. A later receipt replaces this row. */
  unknown?: true;
}
export interface UsageLedger {
  calls: LedgerCall[];
  running: UsageRequest[];
  truncated: boolean;
  cacheBreaks?: Partial<Record<BreakSource, number>>;
}

type Prompt = Pick<InspectedPrompt, "model" | "messages">;
type BreakSource = Prompt["messages"][number]["source"]["kind"] | "shorter";
export const BREAK_LABELS: Record<BreakSource, string> = {
  block: "Preset block",
  custom: "Custom block",
  history: "Chat history",
  authorsNote: "Author's note",
  characterNote: "Character note",
  castState: "Cast",
  lorebook: "Lorebook",
  instruction: "Instruction",
  event: "Event",
  placeholder: "Placeholder",
  memory: "Memory",
  shorter: "Shorter prompt",
};

/** Only fixed source categories survive a comparison. No message content, names or IDs. */
export function countCacheBreak(
  ledger: UsageLedger,
  previous: Prompt | undefined,
  next: Prompt,
): UsageLedger {
  const at = previous && cacheBreak(previous, next)?.at;
  if (at == null) return ledger;
  const source = next.messages[at]?.source.kind ?? "shorter";
  return {
    ...ledger,
    cacheBreaks: { ...ledger.cacheBreaks, [source]: (ledger.cacheBreaks?.[source] ?? 0) + 1 },
  };
}
export const emptyUsage = (): UsageLedger => ({ calls: [], running: [], truncated: false });
export interface UsageHandle {
  receive: (accounting: CallAccounting) => void;
  finish: (unreportedStatus?: "completed" | "failed" | "aborted") => void;
}
/**
 * How a bounded model call ended when no receipt of it arrived, for
 * `UsageHandle.finish`: nothing once a receipt came, and nothing for a
 * refusal before the model was asked, since no call was made. `failed` is
 * the route's own code for a call that ran and gave nothing usable; the
 * request's and the provider's failures are every route's.
 */
export function unknownEnd(
  outcome: { ok: true } | { ok: false; reason: string },
  call: { received: boolean; aborted: boolean; failed: string },
): "completed" | "failed" | "aborted" | undefined {
  if (call.received) return undefined;
  if (outcome.ok) return "completed";
  if (call.aborted) return "aborted";
  const ran: readonly string[] = ["unreachable", "timeout", call.failed, ...UPSTREAM_FAILURES];
  return ran.includes(outcome.reason) ? "failed" : undefined;
}

/**
 * Tracks receipts and fallback end status for a bounded model call without
 * adding an extra Promise hop around the caller's `await`.
 */
export function boundedTracker(
  accounting: UsageHandle | undefined,
  signal: AbortSignal,
  failed: string,
) {
  let received = false;
  return {
    onReceipt: (receipt: CallAccounting) => {
      received = true;
      accounting?.receive(receipt);
    },
    finish: (outcome: { ok: true } | { ok: false; reason: string }, skipUnknown = false) => {
      accounting?.finish(
        skipUnknown
          ? undefined
          : unknownEnd(outcome, { received, aborted: signal.aborted, failed }),
      );
    },
  };
}

export function startUsage(ledger: UsageLedger, request: UsageRequest): UsageLedger {
  if (ledger.running.some((item) => item.id === request.id)) return ledger;
  if (ledger.running.length >= 64) return { ...ledger, truncated: true };
  return { ...ledger, running: [...ledger.running, request] };
}
export function receiveUsage(
  ledger: UsageLedger,
  request: UsageRequest,
  accounting: CallAccounting,
): UsageLedger {
  const calls = ledger.calls.filter((call) => !(call.id === request.id && call.unknown));
  const known = new Set(calls.map((call) => call.record.id));
  let truncated = ledger.truncated || accounting.truncated;
  for (const record of accounting.calls) {
    if (known.has(record.id)) continue;
    if (calls.length >= LEDGER_LIMIT) {
      truncated = true;
      continue;
    }
    calls.push({ ...request, purpose: record.purpose, model: record.model, record });
    known.add(record.id);
  }
  calls.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return {
    ...ledger,
    calls,
    running: ledger.running.filter((item) => item.id !== request.id),
    truncated,
  };
}
export function finishUsage(
  ledger: UsageLedger,
  request: UsageRequest,
  unreportedStatus?: "completed" | "failed" | "aborted",
): UsageLedger {
  const finished = { ...ledger, running: ledger.running.filter((item) => item.id !== request.id) };
  if (unreportedStatus === undefined || ledger.calls.some((call) => call.id === request.id))
    return finished;
  if (finished.calls.length >= LEDGER_LIMIT) return { ...finished, truncated: true };
  const calls: LedgerCall[] = [
    ...finished.calls,
    {
      ...request,
      unknown: true,
      record: {
        id: request.id,
        purpose: request.purpose,
        model: request.model,
        status: unreportedStatus,
        usage: {},
      },
    },
  ];
  calls.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return { ...finished, calls };
}

export function sumUsage(calls: readonly LedgerCall[]) {
  const counted = calls.filter(({ record }) => Object.keys(record.usage).length > 0);
  const sum = (field: "inputTokens" | "cachedTokens" | "outputTokens") => {
    const reporting = counted.filter(({ record }) => record.usage[field] !== undefined);
    return {
      value: reporting.reduce((n, { record }) => n + (record.usage[field] ?? 0), 0),
      reports: reporting.length,
      complete: reporting.length === counted.length && counted.length > 0,
    };
  };
  return {
    counted: counted.length,
    input: sum("inputTokens"),
    cached: sum("cachedTokens"),
    output: sum("outputTokens"),
  };
}
