import { describe, expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import { activate, char, loreEntry, user } from "../../test-fixtures/lorebook.ts";
import type { LorebookEntry } from "../card/schema.ts";
import { addKeywords, keyProblem, splitKeywords } from "./keys.ts";

describe("keywords as text", () => {
  it.each<[string, string[]]>([
    [",, alpha, beta,,", ["alpha", "beta"]],
    ["/ab{1,3}/i, harbour", ["/ab{1,3}/i", "harbour"]],
    ["/a\\/b/i,c", ["/a\\/b/i", "c"]],
    ["/, alpha, beta", ["/, alpha, beta"]],
  ])("splits %j on commas outside a pattern", (text, expected) => {
    expect(splitKeywords(text)).toEqual(expected);
  });

  it(
    "splits a long unfinished pattern in linear time",
    () => {
      const text = `/${",".repeat(100_000)}`;
      const { result, ms } = cpuMs(() => splitKeywords(text));
      expect(result).toEqual([text]);
      expect(ms).toBeLessThan(1_000);
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );

  it("adds each once within the card's limits", () => {
    expect(addKeywords(["bell"], ["bell", "Bell", " "])).toEqual(["bell", "Bell"]);
    const full = Array.from({ length: 100 }, (_, i) => `k${i}`);
    expect(addKeywords(full, ["one more"])).toEqual(full);
    expect(addKeywords([], ["x".repeat(300)])[0]).toHaveLength(200);
  });
});

describe("matching", () => {
  it.each<[string, string, string | null, Partial<LorebookEntry>?]>([
    ["KING", "Long live the king", "king"],
    ["KING", "Long live the king", null, { settings: { caseSensitive: true } }],
    ["king", "I am liking this", null],
    ["king", "I am liking this", "king", { settings: { wholeWords: false } }],
    ["maren", "I took Maren's sword", "Maren"],
    ["東京", "東京に行く", "東京"],
    ["iron crown", "the IRON CROWNS gleam", "IRON CROWN"],
    ["/r/rpg", "posted on /r/rpg today", "/r/rpg"],
    ["/bells? (?:toll|ring)s?/i", "The Bells Toll at dusk", "Bells Toll"],
    ["/bells/", "The Bells Toll", null],
    ["/\\u0041b/", "xAb", "Ab"],
    ["bel+s", "bells", "bells", { useRegex: true }],
  ])("%s in %j finds %j", (key, text, matched, overrides = {}) => {
    const { report } = activate([loreEntry({ keys: [key], ...overrides })], {
      turns: [user(text)],
    });
    const reason = report.entries[0]?.reason;
    expect(reason?.kind === "key" ? reason.matched : null).toBe(matched);
  });

  it("never spans two messages", () => {
    const turns = [user("long live the"), char("king of all")];
    expect(activate([loreEntry({ keys: ["the king"] })], { turns }).statuses).toEqual([
      "notMatched",
    ]);
  });

  it("runs a hostile pattern in linear time", () => {
    const { result, ms } = cpuMs(() =>
      activate([loreEntry({ keys: ["/(a+)+$/"] })], { turns: [user(`${"a".repeat(50_000)}!`)] }),
    );
    expect(result.statuses).toEqual(["notMatched"]);
    expect(ms).toBeLessThan(1_000);
  });
});

it.each([
  ["tide", null],
  ["/usr/bin", null],
  ["/a{100}/", null],
  ["/[a/", "invalidPattern"],
  ["/(?<!x)y/", "unsupportedPattern"],
  ["/(a)\\1/", "unsupportedPattern"],
  ["/a{2,500}/", "repeatTooLarge"],
])("tells the editor what is wrong with %s: %s", (key, problem) => {
  expect(keyProblem(key, false)).toBe(problem);
});
