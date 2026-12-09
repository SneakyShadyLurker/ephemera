import type { ImportReport } from "@ephemera/core";
import { useState } from "react";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, SUMMARY_LINE, Unfold } from "@/components/ui/disclosure";
import { cn } from "@/lib/cn";
import { EXPLANATION } from "@/sheet/fields.ts";

/*
 * An imported file's report: what became of it and, on request, what was
 * kept, changed and left out. Names and codes only, never the file's text.
 */

/** Quiet arrival tag shown on list rows imported in the current visit. */
export function ImportedBadge() {
  return (
    <span className="shrink-0 rounded-sm bg-surface-selected px-1.5 text-ink text-meta change-arrive">
      Imported
    </span>
  );
}

/** One file's line: why it was not imported, or `summary` and the report behind Show details. */
export function ImportReportLine({
  outcome,
  summary,
  onDismiss,
}: {
  outcome: { ok: false; file: string; reason: string } | { ok: true; report: ImportReport };
  /** What was imported, as a sentence: "Imported Harbour." */
  summary: string;
  onDismiss: () => void;
}) {
  const [details, setDetails] = useState(false);
  if (!outcome.ok) {
    return (
      <InlineStatus
        as="div"
        role="status"
        className="grid justify-items-start gap-1 text-ui arrive"
      >
        <p className="text-pretty text-ember">
          {outcome.file} was not imported: {outcome.reason}.
        </p>
        <Button size="text" className="-ml-2" onClick={onDismiss}>
          Dismiss
        </Button>
      </InlineStatus>
    );
  }
  const { report } = outcome;
  const quiet = report.changed.length === 0 && report.skipped.length === 0;
  return (
    <InlineStatus as="div" role="status" className="grid max-w-column gap-2 arrive">
      <p className="text-pretty text-reed text-ui">
        {summary}
        {!quiet && <span className="text-reed"> Some settings changed or were left out.</span>}
      </p>
      <div className="-ml-2 flex flex-wrap gap-1">
        {hasReport(report) && (
          <Button size="text" aria-expanded={details} onClick={() => setDetails(!details)}>
            {details ? "Hide details" : "Show details"}
          </Button>
        )}
        <Button size="text" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
      <Unfold show={details}>
        <div className="grid gap-3 border-rush border-l pl-4 text-ui fade-quick">
          <ReportGroups report={report} />
        </div>
      </Unfold>
    </InlineStatus>
  );
}

/** Whether a report has anything to show behind Show details. */
export const hasReport = (report: ImportReport): boolean =>
  report.kept.length + report.changed.length + report.skipped.length > 0;

/** What was kept, changed and left out, each group only when it has lines. */
export function ReportGroups({ report }: { report: ImportReport }) {
  return (
    <>
      <ReportGroup title="Kept" items={report.kept} />
      <ReportGroup title="Changed" items={report.changed} />
      {report.skipped.length > 0 && (
        <details className="disclosure">
          <summary className={SUMMARY_LINE}>
            <DisclosureChevron />
            {report.skipped.length} unsupported or omitted{" "}
            {report.skipped.length === 1 ? "setting" : "settings"}
          </summary>
          <ReportGroup title="Left out" items={report.skipped} />
        </details>
      )}
    </>
  );
}

/** One group of report lines under its title, a level below the surrounding heading; nothing when it has none. */
export function ReportGroup({
  title,
  items,
  heading: Heading = "h3",
}: {
  title: string;
  items: string[];
  heading?: "h3" | "h4";
}) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-1">
      <Heading className="font-medium text-ink">{title}</Heading>
      <ul className={cn("grid gap-1", EXPLANATION, "text-turn")}>
        {items.map((item, index) => (
          // Lines can repeat (two prompts with one name); their order is fixed.
          // biome-ignore lint/suspicious/noArrayIndexKey: a static list rendered once per report.
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
