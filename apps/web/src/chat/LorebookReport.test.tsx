import { LOREBOOK_STATUSES, type LorebookReport as Report } from "@ephemera/core";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { LorebookReport } from "./LorebookReport.tsx";

it("the inspector's lorebook report says what went in, why, and how much did not fit", () => {
  const entry = { placement: "before" as const, status: "sent" as const, tokens: 3 };
  const counts = Object.fromEntries(LOREBOOK_STATUSES.map((status) => [status, 0]));
  const report: Report = {
    scanDepth: 2,
    scannedTurns: 2,
    passes: 3,
    budget: 1_000,
    used: 6,
    entries: [
      { ...entry, index: 0, title: "The ferry", reason: { kind: "constant", chance: 10 } },
      {
        ...entry,
        index: 1,
        title: "The anchor",
        pass: 1,
        reason: { kind: "recursed", key: "ferry", matched: "ferry", from: 0 },
      },
    ],
    counts: { ...(counts as Report["counts"]), sent: 2, afterCutoff: 4_000 },
    sources: [{ id: null, name: "", count: 200 }],
    keyProblems: [],
  };
  const text = renderToStaticMarkup(
    <LorebookReport report={report} name="Maren" draft={false} />,
  ).replace(/<[^>]+>/g, "");
  expect(text).toContain("2 entries went in, 4,000 over the budget");
  expect(text).toContain("passed the 10% chance");
  expect(text).toContain("brought in by The ferry, matched ferry");
});
