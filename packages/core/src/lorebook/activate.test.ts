import { describe, expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import {
  type ActivationOptions,
  activate,
  char,
  draws,
  loreEntry as entry,
  type Turn,
  user,
} from "../../test-fixtures/lorebook.ts";
import type { LorebookEntry } from "../card/schema.ts";
import { MAX_MACRO_OUTPUT, substituteMacros } from "../prompt/macros.ts";
import { LOREBOOK_RULES } from "./rules.ts";

type Settings = NonNullable<LorebookEntry["settings"]>;

const macros: NonNullable<ActivationOptions["macros"]> = (text, limit, workBudget) =>
  substituteMacros(
    text,
    {
      char: "Mara",
      user: "Aria",
      description: "d".repeat(200_000),
      persona: "",
      clock: { now: 0, timeZone: "UTC" },
      pickSeed: 0,
      random: () => 0,
      ...(workBudget === undefined ? {} : { workBudget }),
    },
    limit,
  );

const texts = (sent: { content: string }[]) => sent.map(({ content }) => content);

describe("what is scanned", () => {
  it("reads the book's last turns, or an entry's own number of them", () => {
    const own = entry({ keys: ["harbor"], settings: { scanDepth: 2 } });
    const { report, statuses } = activate(
      [entry({ keys: ["harbor"] }), entry({ keys: ["bells"] }), own],
      { book: { scanDepth: 1 } },
    );
    expect(statuses).toEqual(["notMatched", "sent", "sent"]);
    expect(report).toMatchObject({ scanDepth: 1, scannedTurns: 1 });
    expect(report.entries[2]).toMatchObject({ scanDepth: 2 });
    expect(activate([own, entry({ constant: true })], { book: { scanDepth: 0 } }).statuses).toEqual(
      ["sent", "sent"],
    );
  });

  it.each<[string, Turn, string[]]>([
    [
      "the text on screen",
      { ...char("{{getvar::place}}"), scanText: "Harbor" },
      ["Harbor", "Mara"],
    ],
    ["the story in a highlight, not its markup", char(":mist[a :rose[kiss].]"), ["kiss", "Mara"]],
    ["the name a turn was sent under", { ...user("Hello."), name: "Alice" }, ["Alice"]],
    ["the present names for a turn without one", char("Hello."), ["Mara"]],
  ])("matches %s", (_, turn, matched) => {
    const keys = ["Harbor", "kiss", "mist", "Alice", "Aria", "Mara", "getvar"];
    const { report } = activate(
      keys.map((key) => entry({ keys: [key] })),
      { turns: [turn] },
    );
    expect(report.entries.filter((line) => line.status === "sent").map((l) => l.title)).toEqual(
      matched,
    );
  });

  it("fills macros in keys and reports a key they make too long", () => {
    const { report } = activate(
      [entry({ keys: ["{{char}}"] }), entry({ keys: ["{{description}}"] })],
      { macros },
    );
    expect(report.entries[0]?.reason).toEqual({ kind: "key", key: "{{char}}", matched: "Mara" });
    expect(report.keyProblems).toEqual([{ index: 1, key: "{{description}}", problem: "tooLong" }]);
  });
});

describe("activation", () => {
  it("says why each entry went in or stayed out", () => {
    const { report, statuses, before } = activate(
      [
        entry({ constant: true, content: "{{char}} rings." }),
        entry({ constant: true, enabled: false }),
        entry(),
        entry({ constant: true, content: "{{// nothing}} " }),
        entry({ constant: true, content: "{{description}}".repeat(10) }),
        entry({ constant: true, content: "x".repeat(990), settings: { placement: "after" } }),
        entry({ constant: true, settings: { placement: "anTop" } }),
      ],
      { macros, blocks: { before: true, after: false, examples: true, authorsNote: false } },
    );
    expect(statuses).toEqual([
      "sent",
      "off",
      "notMatched",
      "empty",
      "tooLong",
      "blockOff",
      "noteOff",
    ]);
    expect(texts(before)).toEqual(["Mara rings."]);
    expect(report.used).toBe("Mara rings.".length);
    expect(report.entries[0]?.reason).toEqual({ kind: "constant" });
  });

  it.each([
    ["andAny", ["sent", "sent", "filtered"]],
    ["andAll", ["filtered", "sent", "filtered"]],
    ["notAny", ["filtered", "filtered", "sent"]],
    ["notAll", ["sent", "filtered", "sent"]],
  ] as const)("applies %s to one, all and none of the secondary keys", (logic, expected) => {
    const { statuses } = activate(
      [
        ["harbor", "heron"],
        ["harbor", "quiet"],
        ["heron", "egret"],
      ].map((secondaryKeys) => entry({ keys: ["bells"], secondaryKeys, settings: { logic } })),
    );
    expect(statuses).toEqual(expected);
  });

  it("names the secondary keys that decided, a refused pattern counting as absent", () => {
    const refused = "/(?<=x)gull/";
    const { report } = activate([
      entry({ keys: ["bells"], secondaryKeys: ["harbor"] }),
      entry({ keys: ["bells"], secondaryKeys: [refused], settings: { logic: "notAny" } }),
      entry({ keys: ["bells"], secondaryKeys: ["heron"], selective: false }),
    ]);
    const primary = { kind: "key", key: "bells", matched: "bells" };
    expect(report.entries.map((line) => line.reason)).toEqual([
      { ...primary, logic: "andAny", secondary: [{ key: "harbor", matched: "harbor" }] },
      { ...primary, logic: "notAny", secondary: [{ key: refused, matched: "" }] },
      primary,
    ]);
    expect(report.keyProblems).toEqual([{ index: 1, key: refused, problem: "unsupportedPattern" }]);
  });

  it("puts each entry where it belongs, by insertion order and depth, the later first on a tie", () => {
    const at = (content: string, settings: Settings, insertionOrder = 100) =>
      entry({ constant: true, content, settings, insertionOrder });
    const placed = activate([
      at("late", {}, 5),
      at("early", {}, 1),
      at("tie", {}, 5),
      at("after", { placement: "after" }),
      at("top", { placement: "anTop" }),
      at("bottom", { placement: "anBottom" }),
      at("first example", { placement: "examplesTop" }),
      at("last example", { placement: "examplesBottom" }),
      at("shallow", { placement: "depth", depth: 1 }),
      at("deep b", { placement: "depth", depth: 3 }, 50),
      at("deep a", { placement: "depth", depth: 3 }, 10),
      at("deep user", { placement: "depth", depth: 3, role: "user" }),
    ]);
    expect(texts(placed.before)).toEqual(["early", "tie", "late"]);
    expect(texts(placed.after)).toEqual(["after"]);
    expect(texts(placed.authorsNote.top)).toEqual(["top"]);
    expect(texts(placed.authorsNote.bottom)).toEqual(["bottom"]);
    expect(texts(placed.examples.before)).toEqual(["first example"]);
    expect(texts(placed.examples.after)).toEqual(["last example"]);
    expect(
      placed.depth.map(({ depth, role, entries }) => [depth, role, ...texts(entries)]),
    ).toEqual([
      [3, "system", "deep a", "deep b"],
      [3, "user", "deep user"],
      [1, "system", "shallow"],
    ]);
  });

  it("fits higher orders first and stops at the first entry that does not fit", () => {
    let counted = 0;
    const { report, statuses } = activate(
      [
        [10, 100],
        [300, 300],
        [200, 400],
        [200, 50],
      ].map(([insertionOrder = 0, size = 0]) =>
        entry({ constant: true, insertionOrder, content: "x".repeat(size) }),
      ),
      {
        budget: 700,
        count: (text) => {
          counted += 1;
          return text.length;
        },
      },
    );
    expect(statuses).toEqual(["afterCutoff", "sent", "sent", "doesNotFit"]);
    expect(report.used).toBe(700);
    expect(counted).toBe(3);
  });

  it("lists at most 200 entries of a status and counts them all", () => {
    const { report } = activate(Array.from({ length: 250 }, () => entry()));
    expect(report.entries).toHaveLength(LOREBOOK_RULES.reportEntries);
    expect(report.counts.notMatched).toBe(250);
  });
});

describe("recursion", () => {
  const book = { recursiveScanning: true };

  it("follows a chain through entry texts and ends when nothing new comes in", () => {
    const { report } = activate(
      [
        entry({ keys: ["anchor"], content: "The bells ring." }),
        entry({ keys: ["bells"], content: "The ferry comes." }),
        entry({ keys: ["ferry"], content: "It drops its anchor." }),
        entry({ keys: ["harbor"], secondaryKeys: ["ferry"] }),
      ],
      { book },
    );
    expect(report.passes).toBe(4);
    expect(report.entries.map(({ status, pass, reason }) => [status, pass, reason])).toEqual([
      ["sent", 2, { kind: "recursed", key: "anchor", matched: "anchor", from: 2 }],
      ["sent", 0, { kind: "key", key: "bells", matched: "bells" }],
      ["sent", 1, { kind: "recursed", key: "ferry", matched: "ferry", from: 1 }],
      [
        "sent",
        1,
        {
          kind: "recursed",
          key: "harbor",
          matched: "harbor",
          from: 1,
          logic: "andAny",
          secondary: [{ key: "ferry", matched: "ferry" }],
        },
      ],
    ]);
  });

  it("obeys each entry's own part in it, and a book that does not chain", () => {
    const entries = [
      entry({ keys: ["bells"], content: "The ferry." }),
      entry({ keys: ["bells"], content: "The gull.", settings: { preventRecursion: true } }),
      entry({ keys: ["gull"] }),
      entry({ keys: ["ferry"], settings: { excludeRecursion: true } }),
      entry({ keys: ["harbor"], settings: { recursiveOnly: true } }),
      entry({ constant: true, settings: { recursiveOnly: true } }),
      entry({
        keys: ["bells"],
        secondaryKeys: ["ferry"],
        settings: { logic: "notAny", recursiveOnly: true },
      }),
    ];
    const both = ["sent", "sent", "notMatched", "notMatched"];
    expect(activate(entries, { book }).statuses).toEqual([...both, "sent", "sent", "filtered"]);
    const flat = activate(entries);
    expect(flat.statuses).toEqual([...both, "chainOnly", "chainOnly", "chainOnly"]);
    expect(flat.report.passes).toBe(1);
  });

  it("fits what the chat brought in before what an entry did, and stops at the budget", () => {
    const entries = [
      entry({ keys: ["bells"], content: "The ferry." }),
      entry({ keys: ["harbor"], content: "l".repeat(40), insertionOrder: 10 }),
      entry({ keys: ["ferry"], content: "h".repeat(40), insertionOrder: 900 }),
    ];
    expect(activate(entries, { book, budget: 60 }).statuses).toEqual([
      "sent",
      "sent",
      "doesNotFit",
    ]);
    expect(activate(entries, { book, budget: 20 }).statuses).toEqual([
      "sent",
      "doesNotFit",
      "notMatched",
    ]);
  });
});

describe("trigger chance", () => {
  const chance = (probability: number): Settings => ({ useProbability: true, probability });

  it("goes in when the roll falls below its chance, and draws only when it could", () => {
    const entries = [
      entry({ constant: true, settings: chance(10) }),
      entry({ keys: ["anchor"], settings: chance(50) }),
      entry({ constant: true, settings: chance(100) }),
    ];
    const hit = activate(entries, { random: draws(0.09) });
    expect(hit.statuses).toEqual(["sent", "notMatched", "sent"]);
    expect(hit.report.entries[0]?.reason).toEqual({ kind: "constant", chance: 10 });
    expect(activate(entries, { random: draws(0.1) }).statuses[0]).toBe("chanceMissed");
  });

  it("rolls once a request, and a lost roll brings nothing else in", () => {
    const { statuses } = activate(
      [
        entry({ keys: ["bells"], content: "The bells ring." }),
        entry({ keys: ["bells"], content: "The lighthouse.", settings: chance(50) }),
        entry({ keys: ["lighthouse"] }),
      ],
      { book: { recursiveScanning: true }, random: draws(0.9) },
    );
    expect(statuses).toEqual(["sent", "chanceMissed", "notMatched"]);
  });
});

describe("event pools", () => {
  const member = (settings: Settings = {}, overrides: Partial<LorebookEntry> = {}) =>
    entry({ keys: ["bells"], settings: { poolNames: ["Weather"], ...settings }, ...overrides });

  it("sends one member, drawn by weight, and says who holds the pool", () => {
    const entries = [member(), member({ poolWeight: 300 }), member({ poolNames: ["Night"] })];
    const { report, statuses } = activate(entries, { random: draws(0.2) });
    expect(statuses).toEqual(["sent", "poolLost", "sent"]);
    expect(report.entries[1]?.pool).toEqual({ name: "Weather", holder: 0 });
    expect(activate(entries, { random: draws(0.3) }).statuses).toEqual([
      "poolLost",
      "sent",
      "sent",
    ]);
  });

  it("prefers the prioritized member of the highest order, without a draw", () => {
    const first = { poolPrioritized: true };
    expect(
      activate([
        member(first, { insertionOrder: 50 }),
        member(first, { insertionOrder: 200 }),
        member({ poolWeight: 10_000 }, { insertionOrder: 300 }),
      ]).statuses,
    ).toEqual(["poolLost", "sent", "poolLost"]);
  });

  it("stays taken when its winner misses its chance or a later pass brings a member in", () => {
    const { statuses } = activate(
      [
        member({ useProbability: true, probability: 50 }),
        member(),
        member({}, { keys: ["ring"] }),
        entry({ keys: ["bells"], content: "The bells ring." }),
      ],
      { book: { recursiveScanning: true }, random: draws(0.1, 0.9) },
    );
    expect(statuses).toEqual(["chanceMissed", "poolLost", "poolLost", "sent"]);
  });

  it("drops the loser of one pool from its other pools", () => {
    const entries = [
      member({ poolNames: ["X", "Y"] }),
      member({ poolNames: ["X"] }),
      member({ poolNames: ["Y"] }),
    ];
    expect(activate(entries, { random: draws(0.1, 0.9) }).statuses).toEqual([
      "poolLost",
      "poolLost",
      "sent",
    ]);
    expect(activate(entries, { random: draws(0.9) }).statuses).toEqual([
      "poolLost",
      "sent",
      "sent",
    ]);
  });
});

describe("work bounds", () => {
  it(
    "stops a hostile book within its CPU allowance and still sends constant entries",
    () => {
      const entries = Array.from({ length: 5_000 }, (_, i) =>
        entry({
          keys: Array.from({ length: 100 }, (_, k) => `k${i}z${k}`.padEnd(20, "v")),
          constant: i === 4_999,
        }),
      );
      const words = Array.from({ length: 6_000 }, (_, i) => `w${i}`.padEnd(20, "q")).join(" ");
      const { result, ms } = cpuMs(() =>
        activate(entries, { turns: [char(words.slice(0, 64_000)), user(words.slice(64_000))] }),
      );
      // About half a second on a quiet machine.
      expect(ms).toBeLessThan(2_000);
      expect(result.report.counts.unscanned).toBeGreaterThan(0);
      expect(result.statuses.at(-1)).toBe("sent");
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );

  it(
    "stops a chain of 5,000 entries and calls the unreached ones unscanned",
    () => {
      const entries = Array.from({ length: 5_000 }, (_, i) =>
        entry({ keys: [i === 0 ? "bells" : `link${i}`], content: `link${i + 1}` }),
      );
      const { result, ms } = cpuMs(() =>
        activate(entries, { book: { recursiveScanning: true }, budget: 1_000_000 }),
      );
      expect(ms).toBeLessThan(4_000);
      const { sent, unscanned } = result.report.counts;
      expect(sent).toBeGreaterThan(500);
      expect(sent + unscanned).toBe(5_000);
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );

  it("scans a large ordinary book whole", () => {
    const entries = Array.from({ length: 300 }, (_, i) =>
      entry({ keys: Array.from({ length: 5 }, (_, k) => `key ${i} ${k}`) }),
    );
    const turns = Array.from({ length: 10 }, () => user("the tide turns ".repeat(130)));
    expect(activate(entries, { turns, book: { scanDepth: 10 } }).report.counts.notMatched).toBe(
      300,
    );
  });

  it("stops filling entry text once the request's allowance is spent", () => {
    const entries = Array.from({ length: 200 }, () =>
      entry({ constant: true, content: "{{description}}".repeat(8) }),
    );
    const { counts } = activate(entries, { macros }).report;
    const filled = Math.ceil(LOREBOOK_RULES.entryText / MAX_MACRO_OUTPUT);
    expect(counts).toMatchObject({ tooLong: filled, unscanned: entries.length - filled });
  });
});
