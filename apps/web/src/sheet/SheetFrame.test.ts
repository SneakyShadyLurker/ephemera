import { describe, expect, it } from "vitest";
import type { SaveStatus } from "./autosave.ts";
import { combineGuardedSaving, screenSaving } from "./SheetFrame.tsx";

const part = (kind: "saved" | "saving" | "signed-out" | "unreachable") => ({
  status: { kind } satisfies SaveStatus,
  hasUnsaved: () => kind !== "saved",
  flush: async () => kind === "saving",
  creating: false,
  noun: kind,
});

describe("a screen over several autosaves", () => {
  it("asks before leaving while any part cannot be saved, naming that part", async () => {
    const stuck = part("signed-out");
    const screen = combineGuardedSaving([part("saved"), stuck]);
    expect(screen.stuck).toBe(stuck);
    expect(screen.guard.hasUnsaved()).toBe(true);
    expect(await screen.guard.flush()).toBe(false);
    expect(await combineGuardedSaving([part("saved"), part("saving")]).guard.flush()).toBe(true);
  });

  it("shows what is not saved before Saving, and Saving before Saved", () => {
    const shown = (...kinds: Parameters<typeof part>[0][]) =>
      screenSaving(kinds.map(part))?.status.kind;
    expect(shown("saved", "saving", "signed-out", "unreachable")).toBe("unreachable");
    expect(shown("saving", "signed-out")).toBe("signed-out");
    expect(shown("saved", "saving")).toBe("saving");
  });
});
