import { entryActivation, entrySettings, type LorebookEntry } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import {
  activationChange,
  bookSettings,
  entriesToFix,
  findEntries,
  withRestored,
  withSettings,
} from "./book.ts";

type Settings = NonNullable<LorebookEntry["settings"]>;
const entry = (
  comment: string,
  settings: Settings = {},
  overrides: Partial<LorebookEntry> = {},
): LorebookEntry => ({
  comment,
  keys: [],
  content: "",
  settings,
  enabled: true,
  insertionOrder: 100,
  useRegex: false,
  ...overrides,
});

describe("editing the book", () => {
  it("changes one entry's settings, keeping its others and every other entry", () => {
    const book = { entries: [entry("A", { sticky: 2 }), entry("B")] };
    const changed = withSettings(book, 0, { placement: "depth" });
    expect(changed.entries[0]?.settings).toEqual({ sticky: 2, placement: "depth" });
    expect(changed.entries[1]).toBe(book.entries[1]);
  });

  it("restores a removed entry at its place", () => {
    const { entries } = withRestored(
      { entries: [entry("A"), entry("C")] },
      { entry: entry("B"), index: 1 },
    );
    expect(entries.map(({ comment }) => comment)).toEqual(["A", "B", "C"]);
  });

  it("shows the book settings a chat uses, not a card's unusable ones", () => {
    expect(bookSettings({ entries: [], scanDepth: -3, tokenBudget: 0 })).toEqual({
      depth: null,
      effectiveDepth: 2,
      budget: null,
      chaining: false,
    });
  });
});

describe("the list", () => {
  const entries = [
    entry("Shallow", { placement: "depth", depth: 1 }),
    entry("Deep", { placement: "depth", depth: 6 }),
    entry("Deep user", { placement: "depth", depth: 6, role: "user" }),
    entry("Below note", { placement: "anBottom" }),
    entry("Above note", { placement: "anTop" }, { insertionOrder: 900 }),
    entry("Example", { placement: "examplesTop" }),
    entry("After", { placement: "after" }, { keys: ["/(?<=a)b/"] }),
    entry("Late", {}, { content: "A storm." }),
    entry("Early", {}, { insertionOrder: 1, secondaryKeys: ["Squall"] }),
  ];
  const shown = (query: string, toFix = false) =>
    findEntries(entries, query, toFix)
      .filter(({ indexes }) => indexes.length > 0)
      .map(({ group, indexes }) => [group, ...indexes.map((index) => entries[index]?.comment)]);

  it("groups entries in the order the prompt sends them", () => {
    expect(shown("")).toEqual([
      ["before", "Early", "Late"],
      ["after", "After"],
      ["examples", "Example"],
      ["authorsNote", "Above note", "Below note"],
      ["chat", "Deep user", "Deep", "Shallow"],
    ]);
  });

  it("finds by title, text and either keywords, or only the entries to fix", () => {
    expect(["EARLY", "storm", "squall"].map((query) => shown(query))).toEqual([
      [["before", "Early"]],
      [["before", "Late"]],
      [["before", "Early"]],
    ]);
    expect(shown("", true)).toEqual([["after", "After"]]);
    expect(entriesToFix(entries)).toBe(1);
  });
});

describe("how an entry goes in", () => {
  it.each<["always" | "keywords" | "chance", Settings, Settings]>([
    ["chance", {}, { useProbability: true, probability: 10 }],
    ["chance", { probability: 40 }, { useProbability: true, probability: 40 }],
    [
      "always",
      { useProbability: true, probability: 40 },
      { useProbability: false, probability: 40 },
    ],
    [
      "keywords",
      { useProbability: true, probability: 40 },
      { useProbability: true, probability: 40 },
    ],
  ])("becomes %s from %o with the chance %o", (next, settings, expected) => {
    const from = entry("A", settings);
    const changed = { ...from, ...activationChange(from, next) };
    expect(entryActivation(changed)).toBe(next);
    expect(entrySettings(changed)).toMatchObject(expected);
  });
});
