import type { CallPurpose } from "@ephemera/core";
import { useId, useState } from "react";
import { DisclosureChevron, SUMMARY_LINE, Unfold } from "@/components/ui/disclosure";
import { ROW_CONTENT, rowLayout } from "@/components/ui/row-layout";
import { cn } from "@/lib/cn";
import { countOf, formatCount } from "@/lib/text";
import { FIELD_LABEL } from "@/sheet/fields.ts";
import {
  BREAK_LABELS,
  type LedgerCall,
  sumUsage,
  type UsageLedger,
  type UsageRequest,
} from "./usage.ts";

const PURPOSE: Record<CallPurpose, string> = {
  narration: "Narration",
  "scene.prompt": "Scene prompt",
  "creator.card": "Card",
  "creator.classify": "Idea classification",
  "creator.brainstorm": "Brainstorm",
  "creator.imageCard": "Card from image",
  "creator.art": "Portrait prompt",
  rework: "Rework",
  "cast.update": "Cast keeper",
  "cast.sheet": "Cast sheet",
  "figure.extract": "Figure anatomy",
  "memory.remember": "Memory",
  "memory.chapter": "Chapter",
  "memory.opening": "Opening",
};
const missing = (
  <>
    <span aria-hidden="true">–</span>
    <span className="sr-only">not reported</span>
  </>
);
const count = (value: number | undefined) => (value === undefined ? missing : formatCount(value));

export function usageSummary(calls: readonly LedgerCall[], running: number): string {
  const sums = sumUsage(calls);
  const total = calls.length + running;
  const clauses = [countOf(total, "call")];
  if (sums.counted === 0) clauses.push("no counts reported");
  else if (sums.counted < total) clauses.push(`${sums.counted} counted`);
  if (running > 0) clauses.push(`${running} running`);
  const read = sums.input.complete ? `read ${formatCount(sums.input.value)}` : "";
  const cached = sums.cached.complete ? `${formatCount(sums.cached.value)} cached` : "";
  const wrote = sums.output.complete ? `wrote ${formatCount(sums.output.value)}` : "";
  const figures = [read, cached, wrote].filter(Boolean).join(", ");
  return `${clauses.join(", ")}${figures ? `: ${figures}` : ""}`;
}

const callStatus = ({ record, unknown }: LedgerCall): string => {
  if (unknown) return `${record.status}; no receipt`;
  if (Object.keys(record.usage).length === 0) {
    if (record.status === "failed") return "Failed before counting";
    if (record.status === "aborted") return "Stopped before counting";
    return "No counts reported";
  }
  return record.status === "completed" ? "" : record.status;
};

/** Fixed columns stay readable on narrow screens. Expand the per-attempt figures below them. */
export function Attempts({ calls }: { calls: LedgerCall[] }) {
  if (calls.length === 0) return null;
  return (
    <details className="disclosure min-w-0">
      <summary className={cn(SUMMARY_LINE, "py-2 text-ink")}>
        Attempt details
        <DisclosureChevron className="text-reed" />
      </summary>
      <ol className="grid gap-2 wrap-anywhere">
        {calls.map(({ record, unknown }, index) => (
          <li key={record.id}>
            <p className="text-ink">
              {index + 1}. {PURPOSE[record.purpose]} · {record.model}
            </p>
            <p>
              {record.status}
              {record.finishReason ? ` (${record.finishReason})` : ""}
              {unknown ? ", no receipt" : ""}
            </p>
            {!unknown && (
              <>
                <p>
                  HTTP attempts {count(record.httpAttempts)} · First text{" "}
                  {count(record.firstTextMs)} ms · Total {count(record.durationMs)} ms
                </p>
                <p>
                  Output limit requested {count(record.requestedMaxTokens)} · Sent{" "}
                  {count(record.sentMaxTokens)}
                </p>
                <p>
                  Read {count(record.usage.inputTokens)} · Cache read{" "}
                  {count(record.usage.cachedTokens)} · Cache write{" "}
                  {count(record.usage.cacheWriteTokens)} · Wrote {count(record.usage.outputTokens)}{" "}
                  · Reasoning {count(record.usage.reasoningTokens)}
                </p>
              </>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function UsageSection({
  ledger,
  generation,
  preview,
}: {
  ledger: UsageLedger;
  generation: string | null;
  preview: boolean;
}) {
  if (ledger.calls.length === 0 && ledger.running.length === 0 && !ledger.truncated) return null;
  return (
    <section aria-label="Usage" className="grid gap-1 border-rush border-t px-5 py-4">
      <h3 className={cn(FIELD_LABEL, "pb-1")}>Usage</h3>
      {!preview && (
        <UsageDisclosure
          label="This request"
          calls={ledger.calls.filter(
            (call) => generation !== null && call.generation === generation,
          )}
          running={ledger.running.filter(
            (call) => generation !== null && call.generation === generation,
          )}
          truncated={ledger.truncated}
        />
      )}
      <UsageDisclosure
        label="This session"
        calls={ledger.calls}
        running={ledger.running}
        truncated={ledger.truncated}
        session
      />
      {ledger.cacheBreaks && (
        <details className="disclosure text-meta text-reed">
          <summary className={cn(SUMMARY_LINE, "py-2 text-meta")}>
            Prompt changes by source
            <DisclosureChevron />
          </summary>
          <p>
            First difference between consecutive prompts sent to the same model. Actual cache hits
            depend on the provider.
          </p>
          <ul className="pt-1 tabular-nums">
            {(Object.keys(BREAK_LABELS) as (keyof typeof BREAK_LABELS)[]).map((source) => {
              const n = ledger.cacheBreaks?.[source];
              return n === undefined ? null : (
                <li key={source}>
                  {BREAK_LABELS[source]} · {formatCount(n)}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}

export function UsageDisclosure({
  label,
  calls,
  running,
  truncated,
  session = false,
}: {
  label: string;
  calls: LedgerCall[];
  running: UsageRequest[];
  truncated: boolean;
  session?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const cached = calls.some(({ record }) => record.usage.cachedTokens !== undefined);
  const sums = sumUsage(calls);
  const total = calls.length + running.length;
  const groups = session
    ? [...new Set([...calls, ...running].map((call) => call.purpose))].map((purpose) => ({
        purpose,
        calls: calls.filter((call) => call.purpose === purpose),
        running: running.filter((call) => call.purpose === purpose),
      }))
    : [];
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className={cn(rowLayout("diagnostic"), "w-full grid-cols-[minmax(0,1fr)_auto]")}
      >
        <span className={ROW_CONTENT}>
          <span className={FIELD_LABEL}>{label}</span>
          <span className="text-meta text-reed tabular-nums">
            {usageSummary(calls, running.length)}
          </span>
        </span>
        <DisclosureChevron className="text-reed" />
      </button>
      <Unfold show={open} id={panelId} keepMounted>
        <table
          aria-label={`${label} usage`}
          className="w-full table-fixed wrap-anywhere text-left text-meta tabular-nums"
        >
          <thead className="text-reed">
            <tr>
              <th className="w-[44%] py-2 font-normal">{session ? "Purpose" : "Call / Purpose"}</th>
              <th className="py-2 text-right font-normal">Read</th>
              {cached && <th className="py-2 text-right font-normal">Cached</th>}
              <th className="py-2 text-right font-normal">Wrote</th>
            </tr>
          </thead>
          <tbody className="align-top text-ink">
            {session
              ? groups.map(({ purpose, calls: group, running: active }) => {
                  const summary = sumUsage(group);
                  const groupTotal = group.length + active.length;
                  const models = [...new Set([...group, ...active].map((call) => call.model))];
                  const counted = group.filter(
                    ({ record }) => Object.keys(record.usage).length > 0,
                  );
                  const reasoning = counted.every(
                    ({ record }) => record.usage.reasoningTokens !== undefined,
                  )
                    ? counted.reduce(
                        (sum, { record }) => sum + (record.usage.reasoningTokens ?? 0),
                        0,
                      )
                    : 0;
                  const statuses = [...new Set(group.map(callStatus).filter(Boolean))];
                  return (
                    <tr key={purpose}>
                      <th scope="row" className="wrap-break-word py-2 pr-3 font-normal">
                        <span>
                          {PURPOSE[purpose]} <span className="text-reed">({groupTotal})</span>
                        </span>
                        <span className="block wrap-break-word text-reed">
                          {models.length === 1 ? models[0] : "Multiple models"}
                        </span>
                        {summary.counted < groupTotal && (
                          <span className="block text-reed">
                            {summary.counted} of {groupTotal} counted
                          </span>
                        )}
                        {active.length > 0 && (
                          <span className="block text-reed">{active.length} running</span>
                        )}
                        {statuses.map((status) => (
                          <span key={status} className="block text-reed">
                            {group.filter((call) => callStatus(call) === status).length}{" "}
                            {status.toLowerCase()}
                          </span>
                        ))}
                      </th>
                      <td className="py-2 text-right">
                        {summary.input.complete ? formatCount(summary.input.value) : missing}
                      </td>
                      {cached && (
                        <td className="py-2 text-right">
                          {summary.cached.complete ? formatCount(summary.cached.value) : missing}
                        </td>
                      )}
                      <td className="py-2 text-right">
                        {summary.output.complete ? formatCount(summary.output.value) : missing}
                        {reasoning > 0 && (
                          <span className="block text-reed">
                            {formatCount(reasoning)} reasoning
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              : calls.map((call, index) => {
                  const { record } = call;
                  const status = callStatus(call);
                  return (
                    <tr key={record.id}>
                      <th scope="row" className="wrap-break-word py-2 pr-3 font-normal">
                        <span>
                          {index + 1}. {PURPOSE[record.purpose]}
                        </span>
                        <span className="block wrap-break-word text-reed">{record.model}</span>
                        {status && <span className="block text-reed">{status}</span>}
                      </th>
                      <td className="py-2 text-right">{count(record.usage.inputTokens)}</td>
                      {cached && (
                        <td className="py-2 text-right">{count(record.usage.cachedTokens)}</td>
                      )}
                      <td className="py-2 text-right">
                        {count(record.usage.outputTokens)}
                        {(record.usage.reasoningTokens ?? 0) > 0 && (
                          <span className="block text-reed">
                            {formatCount(record.usage.reasoningTokens ?? 0)} reasoning
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
            {!session &&
              running.map((request) => (
                <tr key={request.id}>
                  <th scope="row" className="wrap-break-word py-2 pr-3 font-normal">
                    {PURPOSE[request.purpose]}
                    <span className="block wrap-break-word text-reed">{request.model}</span>
                    <span className="block text-reed">Running</span>
                  </th>
                  <td className="py-2 text-right">{missing}</td>
                  {cached && <td className="py-2 text-right">{missing}</td>}
                  <td className="py-2 text-right">{missing}</td>
                </tr>
              ))}
          </tbody>
          <tfoot className="border-rush border-t text-ink">
            <tr>
              <th scope="row" className="wrap-break-word py-2 pr-2 font-medium">
                {total > 0 && sums.counted === total
                  ? "Counted"
                  : `Counted ${sums.counted} of ${total} calls`}
              </th>
              <td className="py-2 text-right">
                {sums.input.complete ? formatCount(sums.input.value) : missing}
              </td>
              {cached && (
                <td className="py-2 text-right">
                  {sums.cached.complete ? formatCount(sums.cached.value) : missing}
                </td>
              )}
              <td className="py-2 text-right">
                {sums.output.complete ? formatCount(sums.output.value) : missing}
              </td>
            </tr>
          </tfoot>
        </table>
        <div className="grid gap-1 pt-1 pb-3 text-meta text-reed">
          {open && <Attempts calls={calls} />}
          {([sums.input, sums.cached, sums.output].some((field) => !field.complete) ||
            running.length > 0) && (
            <p>
              Unreported fields and running calls are unknown. Read, cached and wrote sums include
              counted calls only; each sum is unknown if any counted call omitted that field.
            </p>
          )}
          {calls.some(({ record }) => record.status !== "completed") && (
            <p>Failed or aborted attempts may have used tokens.</p>
          )}
          {calls.some(({ unknown }) => unknown) && (
            <p>Without a receipt, the number of provider attempts is unknown.</p>
          )}
          {truncated && (
            <p>
              Accounting truncated: the record limit was reached. Counts cover retained records
              only.
            </p>
          )}
          {session && (
            <>
              <p>Counted in this tab only; Clear or closing the tab drops them.</p>
              <p>Image generation is excluded.</p>
            </>
          )}
        </div>
      </Unfold>
    </div>
  );
}
