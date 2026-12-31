import { describe, expect, it } from "vitest";
import { activate, loreEntry as entry } from "../../test-fixtures/lorebook.ts";
import type { Lorebook, LorebookEntry } from "../card/schema.ts";
import { combineLorebooks, entryOrigin } from "./combine.ts";
import { LOREBOOK_LINKS, LOREBOOK_RULES } from "./rules.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const linked = (entries: LorebookEntry[], rest: Omit<Lorebook, "entries"> = {}, n = 1) => ({
  id: id(n),
  name: `Book ${n}`,
  book: { ...rest, entries },
});

describe("a character's books together", () => {
  it("interleaves their entries by insertion order and names each source", () => {
    const { before, report } = activate(
      [
        entry({ constant: true, content: "card 20", insertionOrder: 20 }),
        entry({ constant: true, content: "card 40", insertionOrder: 40 }),
      ],
      {
        book: { name: "Card" },
        linked: [linked([entry({ constant: true, content: "linked 30", insertionOrder: 30 })])],
      },
    );
    expect(before).toEqual([
      { index: 0, content: "card 20" },
      { index: 2, content: "linked 30" },
      { index: 1, content: "card 40" },
    ]);
    expect(report.sources).toEqual([
      { id: null, name: "Card", count: 2 },
      { id: id(1), name: "Book 1", count: 1 },
    ]);
  });

  it("reads each entry at its own book's scan depth", () => {
    const harbor = entry({ keys: ["harbor"] });
    const { statuses } = activate([harbor], { book: { scanDepth: 1 }, linked: [linked([harbor])] });
    expect(statuses).toEqual(["notMatched", "sent"]);
  });

  it("chains only between books that chain", () => {
    const run = (card: boolean, library: boolean) =>
      activate([entry({ keys: ["bells"], content: "The foghorn sounds." })], {
        book: { recursiveScanning: card },
        linked: [linked([entry({ keys: ["foghorn"] })], { recursiveScanning: library })],
      }).statuses[1];
    expect([run(true, true), run(true, false), run(false, true)]).toEqual([
      "sent",
      "notMatched",
      "notMatched",
    ]);
  });

  it("holds one pool of a name across them", () => {
    const rain = entry({ keys: ["bells"], settings: { poolNames: ["Weather"] } });
    expect(activate([rain], { linked: [linked([rain])], random: () => 0.9 }).statuses).toEqual([
      "poolLost",
      "sent",
    ]);
  });

  it("shares the largest allowance of any, at most a quarter of the window", () => {
    const budget = (...budgets: (number | undefined)[]) =>
      combineLorebooks(
        budgets.map((tokenBudget, n) =>
          linked([], tokenBudget === undefined ? {} : { tokenBudget }, n),
        ),
        4_000,
      ).budget;
    expect([budget(100, 300), budget(50, undefined), budget(50, 1_000_000)]).toEqual([
      300, 1_000, 1_000,
    ]);
  });

  it("leaves out a repeated book, those past the link limit and entries past the bound", () => {
    const many = Array.from({ length: LOREBOOK_LINKS + 2 }, (_, n) => linked([], {}, n));
    expect(combineLorebooks([many[0], ...many] as typeof many, 4_000).books.sources).toHaveLength(
      LOREBOOK_LINKS + 1,
    );
    const half = Array.from({ length: LOREBOOK_RULES.combinedEntries / 2 }, () =>
      entry({ enabled: false }),
    );
    const { counts } = activate(half, {
      linked: [linked(half), linked([entry({ constant: true })], {}, 2)],
    }).report;
    expect(counts).toMatchObject({ off: LOREBOOK_RULES.combinedEntries, unscanned: 1 });
  });

  it("finds the book and place a combined index names", () => {
    const sources = [{ count: 2 }, { count: 0 }, { count: 3 }];
    expect([1, 2, 5].map((index) => entryOrigin(sources, index))).toEqual([
      { source: 0, index: 1 },
      { source: 2, index: 0 },
      null,
    ]);
  });
});
