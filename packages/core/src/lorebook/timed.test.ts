import { describe, expect, it } from "vitest";
import { activate, char, loreEntry, user } from "../../test-fixtures/lorebook.ts";
import type { LorebookEntry } from "../card/schema.ts";
import { type LorebookState, lorebookStateAfterFold, lorebookStateSchema } from "./timed.ts";

const CHARACTER = "00000000-0000-4000-8000-000000000001";
const BOOK = "00000000-0000-4000-8000-0000000000a1";
const OTHER_BOOK = "00000000-0000-4000-8000-0000000000b2";

type Timing = { sticky?: number; cooldown?: number; delay?: number };
const beacon = (settings: Timing = {}, overrides: Partial<LorebookEntry> = {}) =>
  loreEntry({ keys: ["beacon"], settings, ...overrides });

/** Stands in for the server's hash: tells one entry's content and keys from another's. */
const digest = (entry: LorebookEntry) =>
  [...`${entry.keys}${entry.content}`]
    .reduce((hash, letter) => (hash * 31 + letter.charCodeAt(0)) >>> 0, 7)
    .toString(16);

/** One request over `length` turns whose last asks for the beacon, or for nothing. */
function request(
  entries: LorebookEntry[],
  length: number,
  state: LorebookState | null,
  {
    asks = true,
    linked = [],
    folded = 0,
    characterId = CHARACTER,
  }: {
    asks?: boolean;
    linked?: { id: string; name: string; book: { entries: LorebookEntry[] } }[];
    folded?: number;
    characterId?: string;
  } = {},
) {
  const turns = Array.from({ length }, (_, index) =>
    index < length - 1 ? char("Calm.") : user(asks ? "Is the beacon lit?" : "Any news?"),
  );
  const timed = { state, characterId, digest };
  const result = activate(entries, { turns, linked, folded, timed });
  if (result.state !== null) lorebookStateSchema.parse(result.state);
  return result;
}

const quiet = { asks: false };

describe("an entry's timing", () => {
  it.each<[string, Timing, [length: number, asks: boolean][], string[]]>([
    [
      "sticky keeps it in without its keyword, seen again or not",
      { sticky: 4 },
      [
        [2, true],
        [4, true],
        [5, false],
        [6, false],
      ],
      ["sent", "sent", "sent", "notMatched"],
    ],
    [
      "a cooldown follows the sticky span, then it can start again",
      { sticky: 2, cooldown: 2 },
      [
        [2, true],
        [3, true],
        [4, true],
        [6, true],
        [7, false],
      ],
      ["sent", "sent", "cooldown", "sent", "sent"],
    ],
    [
      "a delay waits for the length of the chat",
      { delay: 3 },
      [
        [2, true],
        [3, true],
      ],
      ["delayed", "sent"],
    ],
  ])("%s", (_, timing, sends, expected) => {
    let state: LorebookState | null = null;
    const statuses = sends.map(([length, asks]) => {
      const sent = request([beacon(timing)], length, state, { asks });
      state = sent.state;
      return sent.statuses[0];
    });
    expect(statuses).toEqual(expected);
  });

  it("reports how long an effect still lasts", () => {
    const entries = [
      beacon({ sticky: 6 }),
      beacon({ cooldown: 4 }),
      beacon({ delay: 9 }, { keys: [], constant: true }),
    ];
    const { state } = request(entries, 2, null);
    expect(request(entries, 4, state).report.entries).toMatchObject([
      { status: "sent", reason: { kind: "sticky", left: 4 } },
      { status: "cooldown", left: 2 },
      { status: "delayed", until: 9 },
    ]);
  });

  it("reads the keywords again when the chat went back to before the effect", () => {
    const entries = [beacon({ sticky: 3 })];
    const first = request(entries, 2, null);
    expect(request(entries, 2, first.state, quiet).statuses).toEqual(["notMatched"]);
    // A Continue outlasts the effect; a regenerate then goes back inside it.
    const continued = request(entries, 5, first.state, quiet);
    expect(continued.statuses).toEqual(["notMatched"]);
    expect(request(entries, 4, continued.state, quiet).statuses).toEqual(["sent"]);
  });

  it("starts an effect only for an entry that was sent, ahead of others in the budget", () => {
    const entries = [
      beacon({ sticky: 4 }, { content: "x".repeat(600), insertionOrder: 10 }),
      beacon({ sticky: 4 }, { content: "y".repeat(600), insertionOrder: 90 }),
    ];
    const { state } = request(entries, 2, null);
    expect(state?.effects).toMatchObject([{ index: 1, start: 2 }]);
    const swapped = entries.map((entry, index) => ({ ...entry, insertionOrder: 90 - index }));
    expect(request(swapped, 4, state).statuses).toEqual(["doesNotFit", "sent"]);
  });
});

describe("whose effect it is", () => {
  const sticky = beacon({ sticky: 8 });
  const tide = loreEntry({ keys: ["tide"], content: "Tide." });
  const { state } = request([tide, sticky], 2, null);

  it("follows its entry when others come and go", () => {
    expect(request([sticky], 4, state, quiet).statuses).toEqual(["sent"]);
    expect(request([tide, tide, sticky], 4, state, quiet).statuses.at(-1)).toBe("sent");
  });

  it("ends with an edit of the entry or another character", () => {
    const edited = [tide, { ...sticky, content: "New." }];
    expect(request(edited, 4, state, quiet).statuses).toEqual(["notMatched", "notMatched"]);
    const other = { ...quiet, characterId: BOOK };
    expect(request([tide, sticky], 4, state, other).statuses[1]).toBe("notMatched");
  });

  it("stays in its own book beside another with the same entry", () => {
    const book = (id: string) => ({ id, name: "Book", book: { entries: [sticky] } });
    const sent = request([], 2, null, { linked: [book(BOOK)] });
    expect(sent.state?.effects).toMatchObject([{ book: BOOK, index: 0, start: 2 }]);
    const next = request([sticky], 4, sent.state, {
      ...quiet,
      linked: [book(OTHER_BOOK), book(BOOK)],
    });
    expect(next.statuses).toEqual(["notMatched", "notMatched", "sent"]);
  });
});

describe("folding turns into a memory", () => {
  it("keeps the turns an effect had left, and counts the folded ones toward a delay", () => {
    const entries = [beacon({ sticky: 6, cooldown: 4, delay: 2 })];
    const { state } = request(entries, 2, null);
    const folded = lorebookStateAfterFold(state, 4);
    expect(folded?.effects[0]?.start).toBe(-2);
    const at = (length: number, asks: boolean) =>
      request(entries, length, folded, { asks, folded: 4 }).report.entries[0];
    expect(at(2, false)).toMatchObject({ status: "sent", reason: { kind: "sticky", left: 2 } });
    expect(at(4, true)).toMatchObject({ status: "cooldown", left: 4 });
    expect(at(8, true)).toMatchObject({ status: "sent", reason: { kind: "key" } });
    expect(lorebookStateAfterFold(folded, -4)).toEqual(state);
  });
});

it("refuses a state a request could not have written", () => {
  const effect = { index: 0, digest: "a1", start: 2 };
  const parses = (effects: unknown[]) =>
    lorebookStateSchema.safeParse({ characterId: CHARACTER, effects }).success;
  expect(parses([effect, { ...effect, book: BOOK }])).toBe(true);
  expect(parses([effect, effect])).toBe(false);
  expect(parses([{ ...effect, digest: "The beacon" }])).toBe(false);
});
