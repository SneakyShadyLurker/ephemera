import { expect, it } from "vitest";
import { ruleSentence, scopeSummary } from "./rule.ts";

it.each([
  [5, 30, true, "5% per reply, then quiet for 30.", "About once in 50 replies."],
  [70, 0, true, "70% per reply.", "About once in 1.4 replies."],
  [100, 0, true, "100% per reply.", "Every reply."],
  [0, 15, true, "Never fires at 0%.", null],
  [1, 0, false, "Off. 1% per reply.", null],
])(
  "reads %d%% with %d quiet replies (on: %s) as %j",
  (chance, cooldown, enabled, lead, average) => {
    expect(ruleSentence({ chance, cooldown, enabled })).toEqual({ lead, average });
  },
);

it("names who an event applies to, leaving out a deleted character", () => {
  const names = new Map([["mira", "Mira"]]);
  const scope = (characters: string[], tags: string[]) =>
    scopeSummary({ kind: "selected", characters, tags }, names);
  expect(scope(["mira", "gone"], ["sea"])).toBe('Mira and cards tagged "sea"');
  expect(scope(["mira"], ["a", "b", "c"])).toContain("2 more");
  expect(scope(["gone"], [])).toBe("Applies to no one yet.");
});
