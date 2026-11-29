import { describe, expect, it } from "vitest";
import { leavesOnItsOwn } from "./leave.ts";

describe("leavesOnItsOwn", () => {
  it("lets a navigation a write pass held go on once the pass ends", () => {
    expect(leavesOnItsOwn({ blocked: true, by: "write", saving: true, open: false })).toBe(false);
    expect(leavesOnItsOwn({ blocked: true, by: "write", saving: false, open: false })).toBe(true);
  });

  it("keeps a discard confirmation until the owner answers, even when the run ends with nothing to review", () => {
    expect(leavesOnItsOwn({ blocked: true, by: "run", saving: false, open: true })).toBe(false);
    expect(leavesOnItsOwn({ blocked: true, by: "run", saving: false, open: false })).toBe(false);
  });

  it("does nothing while nothing is blocked", () => {
    expect(leavesOnItsOwn({ blocked: false, by: null, saving: false, open: false })).toBe(false);
  });
});
