import { describe, expect, it } from "vitest";
import { upgradeLegacyLorebook } from "../card/import.ts";
import { CARD_LIMITS } from "../card/limits.ts";
import { POSITION_CODES } from "../imports/lorebook-settings.ts";
import { toLorebookFile } from "../native-files.ts";
import { importWorldInfo } from "./worldinfo.ts";

const foreign = {
  uid: 42,
  key: ["lamp"],
  keysecondary: ["moon"],
  content: "The lamp is lit.",
  order: 100,
  disable: false,
  position: 4,
  depth: "3",
  role: "1",
  selectiveLogic: "3",
  sticky: "2",
  group: "Night, Night",
  delayUntilRecursion: "3",
  scanDepth: null,
  probability: "25",
  useProbability: true,
};

function imported(json: unknown) {
  const result = importWorldInfo(json);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("a World Info file", () => {
  it("becomes a native book that exports and imports again unchanged", () => {
    const { book } = imported({
      name: "Night",
      scan_depth: 5,
      token_budget: 1000,
      recursive_scanning: true,
      entries: { "42": foreign },
    });
    expect(book).toEqual({
      name: "Night",
      scanDepth: 5,
      tokenBudget: 1000,
      recursiveScanning: true,
      entries: [
        expect.objectContaining({
          id: 42,
          keys: ["lamp"],
          secondaryKeys: ["moon"],
          content: "The lamp is lit.",
          enabled: true,
          insertionOrder: 100,
          settings: expect.objectContaining({
            placement: "depth",
            depth: 3,
            role: "user",
            logic: "andAll",
            sticky: 2,
            recursiveOnly: true,
            poolNames: ["Night"],
            probability: 25,
            useProbability: true,
          }),
        }),
      ],
    });
    expect(imported(toLorebookFile(book))).toMatchObject({
      format: "native",
      book,
      report: { changed: [], skipped: [] },
    });
  });

  it("converts an entry as the same entry in a card's book", () => {
    const saved = upgradeLegacyLorebook({
      entries: [
        {
          keys: ["lamp"],
          secondary_keys: ["moon"],
          content: "The lamp is lit.",
          insertion_order: 100,
          enabled: true,
          id: 42,
          use_regex: false,
          extensions: {
            position: "4",
            depth: 3,
            role: 1,
            selectiveLogic: 3,
            sticky: "2",
            delay_until_recursion: 3,
            group: "Night, Night",
            probability: 25,
            useProbability: true,
          },
        },
      ],
    });
    expect(imported({ entries: [foreign] }).book.entries).toEqual(saved.entries);
  });

  it("places an entry by its position code, one at an outlet kept but switched off", () => {
    const { outlet, ...codes } = POSITION_CODES;
    const { book } = imported({
      entries: Object.values(codes).map((position) => ({ ...foreign, position })),
    });
    // The default placement is not written out.
    expect(book.entries.map((entry) => entry.settings?.placement ?? "before")).toEqual(
      Object.keys(codes),
    );
    const parked = { ...foreign, position: outlet };
    const { book: kept, report } = imported({ entries: [parked, parked] });
    expect(kept.entries[0]).toMatchObject({ enabled: false, content: foreign.content });
    expect(report.changed.filter((line) => line.includes("outlet"))).toHaveLength(1);
  });

  it("reports what it shortened or left out, never the file's own text", () => {
    const secret = "SECRET".repeat(40);
    const { book, report } = imported({
      entries: [
        {
          ...foreign,
          key: [secret, "lamp"],
          name: secret,
          automationId: secret,
          content: "@@depth 4\n@@activate\nThe lamp glows.\n@@literal",
        },
      ],
    });
    expect(book.entries[0]).toMatchObject({
      keys: ["lamp"],
      name: secret.slice(0, CARD_LIMITS.shortTextLength),
      content: "The lamp glows.\n@@literal",
    });
    expect(report.changed).toHaveLength(3);
    expect(report.skipped).toHaveLength(2);
    expect(JSON.stringify(report)).not.toContain("SECRET");
  });
});

describe("a file it refuses", () => {
  it.each([
    ["no object", "book", "not_a_lorebook"],
    ["no entries", { entries: 3 }, "not_a_lorebook"],
    [
      "too many entries",
      { entries: Array(CARD_LIMITS.lorebookEntries + 1).fill(foreign) },
      "too_large",
    ],
    [
      "a text past its limit",
      { entries: [{ ...foreign, content: "x".repeat(CARD_LIMITS.textLength + 1) }] },
      "field_too_long",
    ],
  ])("has %s", (_, json, error) => {
    expect(importWorldInfo(json)).toMatchObject({ ok: false, error });
  });

  it("claims to be a native file of another version", () => {
    const file = { format: "ephemera.lorebook", version: 2, entries: [foreign] };
    expect(importWorldInfo(file).ok).toBe(false);
  });
});

it("keeps prototype names in a file as data", () => {
  const entry = JSON.parse('{"key":["lamp"],"content":"Text","__proto__":{"polluted":true}}');
  imported({ entries: [entry] });
  expect({}).not.toHaveProperty("polluted");
});
