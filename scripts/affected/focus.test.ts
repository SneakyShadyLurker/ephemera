import { expect, it } from "vitest";
import { retentionRowPolicy } from "../../e2e/retention-matrix.ts";
import { parseFocusedSpecs } from "../../e2e/support/env.ts";

it("takes the whole browser suite when no spec is named, and refuses an unknown one", () => {
  expect(parseFocusedSpecs("")).toBeUndefined();
  expect(parseFocusedSpecs("events.spec.ts,csp.spec.ts")).toEqual([
    "events.spec.ts",
    "csp.spec.ts",
  ]);
  expect(() => parseFocusedSpecs("events.spec.ts,typo.spec.ts")).toThrow("typo.spec.ts");
});

it("skips a retention row only when a focused run left out the spec that produces it", () => {
  expect(retentionRowPolicy("rst", [], ["chat.spec.ts"])).toBe("skip");
  expect(retentionRowPolicy("rst", ["rst"], ["chat.spec.ts"])).toBe("scan");
  expect(() => retentionRowPolicy("rst", [], ["restart.spec.ts"])).toThrow("row did not run");
  expect(() => retentionRowPolicy("rst", [], undefined)).toThrow("row did not run");
});
