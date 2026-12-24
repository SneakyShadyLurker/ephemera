import {
  CAST_ANCHOR_FIELDS,
  type CastAnchorField,
  type CastSheetEntry,
  STRANGER_KNOWS,
} from "@ephemera/core";
import { useMemo, useState } from "react";
import { DisclosureChevron, SUMMARY_LINE } from "@/components/ui/disclosure";
import { GROUP_HEADING, HELP } from "../sheet/fields.ts";
import { CAST_FIELD_LABELS } from "./labels.ts";

// Hints for a human comparison only. A mention may describe another person,
// a disguise or a negation. Never use it to populate a record or to retry.
const mentions: Record<CastAnchorField, RegExp> = {
  age: /\baged?\b|\b\d{1,3}[ -]years?[ -]old\b/gi,
  ethnicity: /\b(?:ethnicity|ancestry|species)\b/gi,
  skin: /\b(?:skin|complexion)\b/gi,
  face: /\b(?:face|nose|lips)\b/gi,
  experience: /\bsexual experience\b/gi,
  relationship: /\b(?:relationship|married|divorced|widowed)\b/gi,
  height: /\bheight\b|\b\d{2,3}\s{0,3}cm\b|\b\d{1,2} *(?:['’′]|ft\.?|feet) *\d{1,2}\b/gi,
  weight: /\bweight\b|\b\d{2,3}\s{0,3}(?:kg|lbs?|pounds?)\b/gi,
  build: /\b(?:build|physique|body type)\b/gi,
  hair: /\bhair\b/gi,
  eyes: /\beyes?\b/gi,
  breasts: /\b(?:breasts?|nipples?|\d{2,3} ?[A-K]{1,3}(?= |-)cup)\b/gi,
  genitals: /\b(?:genitals|pussy|labia|cock|penis)\b/gi,
  ass: /\b(?:ass|butt|buttocks)\b/gi,
  personality: /\b(?:personality|temperament)\b/gi,
  fetishes: /\b(?:fetish(?:es)?|kinks?)\b/gi,
  taboos: /\btaboos?\b/gi,
};

const MAX_EXCERPTS = 8;

function sourceHints(description: string, entries: CastSheetEntry[]) {
  const hints = new Map<CastAnchorField, string[]>();
  for (const field of CAST_ANCHOR_FIELDS) {
    if (entries.length && entries.every((entry) => entry.anchor[field])) continue;
    // Keep separate mentions across subjects. Even identical measurements
    // can belong to different people, so a saved value cannot rule one out.
    const quotes = new Set<string>();
    let end = 0;
    for (const match of description.matchAll(mentions[field])) {
      const after = match.index + match[0].length;
      // A label and its nearby measurement usually share one excerpt.
      if (after + 16 <= end) continue;
      const start = Math.max(0, match.index - 36);
      end = after + 46;
      quotes.add(
        (start ? "…" : "") +
          description.slice(start, end).trim() +
          (end < description.length ? "…" : ""),
      );
      if (quotes.size > MAX_EXCERPTS) break;
    }
    if (quotes.size) hints.set(field, [...quotes]);
  }
  return hints;
}

function Inspection({ entries, description }: { entries: CastSheetEntry[]; description: string }) {
  const hints = useMemo(() => sourceHints(description, entries), [description, entries]);
  return (
    <div className="@container grid min-w-0 gap-4 pt-2">
      {entries.length === 0 && (
        <p className={HELP}>
          Check whether the description gives enough detail to identify anyone.
        </p>
      )}
      {hints.size > 0 && (
        <div className="grid gap-1">
          <h3 className={GROUP_HEADING}>Check against the description</h3>
          <p className={HELP}>
            Compare these excerpts with the gaps below. Some may describe another person or a detail
            already saved.
          </p>
          {[...hints].map(([field, quotes]) => (
            <div key={field} className="grid min-w-0 gap-1 wrap-break-word text-note">
              <p>{CAST_FIELD_LABELS[field]}</p>
              {quotes.slice(0, MAX_EXCERPTS).map((quote) => (
                <p key={quote} className="text-reed">
                  “{quote}”
                </p>
              ))}
              {quotes.length > MAX_EXCERPTS && (
                <p className={HELP}>More mentions in the description.</p>
              )}
            </div>
          ))}
        </div>
      )}
      {entries.map(({ id, anchor, role, met, known }) => {
        const expected = met
          ? ([...STRANGER_KNOWS, "personality", "relationship"] as const)
          : STRANGER_KNOWS;
        const gaps = expected.filter((field) => anchor[field] && !known?.[field]);
        const recorded = CAST_ANCHOR_FIELDS.filter((field) => anchor[field] || known?.[field]);
        const missing = CAST_ANCHOR_FIELDS.filter((field) => !anchor[field]);
        return (
          <section key={id} className="grid min-w-0 gap-2 border-rush border-t pt-3">
            <h3 className="wrap-break-word font-semibold text-ink text-ui">{anchor.name}</h3>
            <p className={HELP}>
              {anchor.gender} · {role} · {met ? "Known at the start" : "Stranger"}.{" "}
              {met
                ? "You start with the marked details."
                : "Marked details appear once you see them."}
            </p>
            {recorded.length > 0 && (
              <dl className="grid gap-y-2 @[20rem]:grid-cols-[6rem_minmax(0,1fr)] @[20rem]:gap-x-3">
                {recorded.map((field) => {
                  const visible = known?.[field];
                  return (
                    <div
                      className="col-span-full grid grid-cols-subgrid items-baseline"
                      key={field}
                    >
                      <dt className="text-meta text-reed">{CAST_FIELD_LABELS[field]}</dt>
                      <dd className="min-w-0 wrap-break-word font-story text-ui">
                        {anchor[field] || "Not recorded"}
                        {visible && (
                          <span className="block font-sans text-meta text-reed">
                            {visible === anchor[field] ? "Known" : `Known as “${visible}”`}
                          </span>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
            {missing.length > 0 && (
              <p className={HELP}>
                No fixed value for{" "}
                {missing.map((field) => CAST_FIELD_LABELS[field].toLowerCase()).join(", ")}.
              </p>
            )}
            {gaps.length > 0 && (
              <p className={HELP}>
                Check what the player knows. The reading leaves out{" "}
                {gaps.map((field) => CAST_FIELD_LABELS[field].toLowerCase()).join(", ")}. This may
                be intentional.
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Only scan the description on inspection. Never request another reading here. */
export function SheetDetails({
  entries,
  description,
}: {
  entries: CastSheetEntry[];
  description: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="disclosure min-w-0" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={SUMMARY_LINE}>
        Inspect saved details
        <DisclosureChevron />
      </summary>
      {open && <Inspection entries={entries} description={description} />}
    </details>
  );
}
