import { describe, expect, it } from "vitest";
import type { SaveStatus } from "../sheet/autosave.ts";
import { rowSaving } from "./EventRow.tsx";
import { leaveGuardOf, type Removed, settleRemoval } from "./EventsSection.tsx";

describe("leaving with an event that is not saved", () => {
  /** An event's row that holds edits its autosave cannot save now. */
  const holding = (
    kind: Extract<SaveStatus["kind"], "unreachable" | "needs-name">,
    row: { creating: boolean; blank: boolean },
  ) =>
    leaveGuardOf([
      rowSaving(
        { status: { kind }, hasUnsaved: () => true, flush: async () => false },
        { ...row, failure: null },
      ),
    ]).hasUnsaved();

  it("asks, but not over a new event without an instruction", () => {
    expect(holding("unreachable", { creating: false, blank: false })).toBe(true);
    expect(holding("needs-name", { creating: false, blank: true })).toBe(true);
    expect(holding("needs-name", { creating: true, blank: true })).toBe(false);
  });
});

it("applies an Undo's outcome to its own removal, not to a later one", () => {
  const removal = (key: string): Removed => ({
    key,
    at: 0,
    text: "Fog.",
    fields: { text: "Fog.", chance: 5, cooldown: 1, enabled: true, scope: { kind: "all" } },
    restoreId: `${key}-restore`,
    restoring: true,
    failure: null,
  });
  expect(settleRemoval("a", null)(removal("a"))).toBeNull();
  const failed = { restoring: false, failure: "Not restored." };
  expect(settleRemoval("a", failed)(removal("a"))).toMatchObject(failed);
  const later = removal("b");
  expect(settleRemoval("a", null)(later)).toBe(later);
});
