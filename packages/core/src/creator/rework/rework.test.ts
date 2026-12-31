import { describe, expect, it } from "vitest";
import { CARD_LIMITS } from "../../card/limits.ts";
import type { Lorebook, LorebookEntry } from "../../card/schema.ts";
import { newEntry } from "../../lorebook/rules.ts";
import { parseFieldKey } from "./fields.ts";
import {
  applyChanges,
  fieldKey,
  fieldText,
  type PlacedChange,
  parseReworkAnswer,
  placeChanges,
  type RawChange,
  type ReworkCard,
  type ReworkPlacement,
  readChanges,
  reworkCardSchema,
  reworkPrompt,
} from "./index.ts";

const entry = (fields: Partial<LorebookEntry> = {}): LorebookEntry => ({
  keys: ["harbour", "quay"],
  content: "The harbour smells of tar.",
  enabled: true,
  insertionOrder: 100,
  useRegex: false,
  ...fields,
});

const book = (...entries: LorebookEntry[]): Lorebook => ({ entries });

const card = (fields: Partial<ReworkCard> = {}): ReworkCard => ({
  name: "Ada Reed",
  description: "Ada is 24 and graduated in 2009.",
  firstMessage: "Ada looks up.",
  alternateGreetings: ["Rain on the roof.", "Morning at the mill."],
  creatorNotes: "A placeholder pitch.",
  tags: ["drama", "slice of life"],
  characterNote: { prompt: "Ada never lies.", depth: 4, role: "system" },
  lorebook: book(entry({ comment: "The harbour" })),
  ...fields,
});

/** Changes as `[field, find, replace]`, in order of arrival. */
type Edit = [field: string, find: string, replace: string];
const raws = (edits: Edit[]): RawChange[] =>
  edits.map(([field, find, replace], at) => ({ field, why: "", find, replace, at }));

const place = (sent: ReworkCard, ...edits: Edit[]) => placeChanges(sent, raws(edits));

const reasons = (placements: ReworkPlacement[]) =>
  placements.map((placement) => (placement.ok ? "placed" : placement.reason));

const placed = (placements: ReworkPlacement[]): PlacedChange[] =>
  placements.flatMap((placement) => (placement.ok ? [placement.change] : []));

/** Places and applies changes, every one of them accepted. */
function rework(sent: ReworkCard, ...edits: Edit[]): Partial<ReworkCard> {
  const placements = place(sent, ...edits);
  expect(reasons(placements)).toEqual(edits.map(() => "placed"));
  const { next } = applyChanges(sent, placed(placements));
  expect(reworkCardSchema.safeParse({ ...sent, ...next }).success).toBe(true);
  return next;
}

describe("rework field keys", () => {
  it("reads every kind of key the prompt offers and writes it back", () => {
    for (const key of [
      "characterNote",
      "tags",
      "alternate_greeting_12",
      "alternate_greeting_new",
      "entry_3",
      "entry_3_name",
      "entry_new_12_keys",
    ]) {
      const field = parseFieldKey(key);
      expect(field && fieldKey(field), key).toBe(key);
    }
    expect(parseFieldKey("entry_3_keys")).toEqual({ kind: "entry", index: 2, part: "keys" });
    for (const key of ["nickname", "alternate_greeting_0", "entry_new", "entry_3_content"]) {
      expect(parseFieldKey(key), key).toBeUndefined();
    }
  });
});

/** A change block as a model writes it, each part on its own lines. */
const block = (parts: Record<string, string>): string =>
  `<change>\n${Object.entries(parts)
    .map(([tag, text]) => `<${tag}>\n${text}\n</${tag}>`)
    .join("\n")}\n</change>`;

const AGE = { field: "description", why: "Age raised.", find: "is 24", replace: "is 34" };
const TAGS = { field: "tags", why: "", find: "", replace: "drama, harbour" };
const ANSWER = `${block(AGE)}\n${block(TAGS)}\n<summary>Ada is ten years older.</summary>`;

describe("rework answer parsing", () => {
  it("reads the changes in order and the summary", () => {
    expect(parseReworkAnswer(ANSWER)).toEqual({
      changes: [
        { ...AGE, at: 0 },
        { ...TAGS, at: 1 },
      ],
      summary: "Ada is ten years older.",
      problems: [],
    });
  });

  it("keeps find and replace byte for byte but for one newline on each side", () => {
    const [change] = parseReworkAnswer(
      "<change><field> name </field><find>\n\n  say <change>  here\n\n</find><replace> x </replace></change>",
    ).changes;
    expect(change).toMatchObject({
      field: "name",
      find: "\n  say <change>  here\n",
      replace: " x ",
    });
  });

  it("reads each change once while streaming, as soon as it closed", () => {
    const read: RawChange[] = [];
    let next = 0;
    for (let end = 1; end <= ANSWER.length; end += 1) {
      const result = readChanges(ANSWER.slice(0, end), next, read.length);
      read.push(...result.changes);
      next = result.next;
      if (end === block(AGE).length) expect(read).toHaveLength(1);
    }
    expect(read).toEqual(parseReworkAnswer(ANSWER).changes);
  });

  it("marks an answer cut off inside a change and does not read that change", () => {
    const answer = parseReworkAnswer(`${block(AGE)}\n<change>\n<field>name</field>\n<replace>Ada`);
    expect(answer.changes).toHaveLength(1);
    expect(answer.problems).toEqual(["incomplete", "no_summary"]);
  });

  it("skips malformed blocks, and never reads a missing find as a whole replacement", () => {
    const answer = parseReworkAnswer(
      [
        block({ find: "A", replace: "No field." }),
        block({ field: "name", find: "No replace." }),
        block({ field: "name", replace: "No find." }),
        "<change><field>name</field><find></find><replace>open</change>",
        block({ field: "alternate_greeting_new", replace: "A new morning." }),
      ].join("\n"),
    );
    expect(answer.changes.map((change) => change.replace)).toEqual(["A new morning."]);
  });
});

describe("rework anchors", () => {
  it("places a find that matches only with whitespace collapsed, on original offsets", () => {
    const sent = card({ description: "One  two \n\twords and   more." });
    const [change] = placed(place(sent, ["description", "two words\n", "x"]));
    expect(sent.description.slice(change?.start, change?.end)).toBe("two \n\twords");
  });

  it("refuses an ambiguous find and a missing one", () => {
    const sent = card({ description: "Ada smiles. Ada  smiles." });
    expect(
      reasons(
        place(
          sent,
          ["description", "smiles", "x"],
          ["description", " Ada\nsmiles", "x"],
          ["description", "frowns", "x"],
          ["description", "   ", "x"],
        ),
      ),
    ).toEqual(["ambiguous", "ambiguous", "missing", "missing"]);
  });

  it("keeps the first of two overlapping changes and places disjoint ones", () => {
    expect(
      reasons(
        place(
          card(),
          ["description", "is 24 and", "is 34 and"],
          ["description", "24 and graduated", "x"],
          ["description", "in 2009", "in 1999"],
          ["description", "", "Whole."],
        ),
      ),
    ).toEqual(["placed", "overlap", "placed", "overlap"]);
  });

  it("removes only alternates and entries, never blanks another field", () => {
    const sent = card();
    expect(
      reasons(
        place(
          sent,
          ["alternate_greeting_1", "", ""],
          ["entry_1", "", ""],
          ["description", ` ${sent.description} `, ""],
          ["name", "Ada Reed", ""],
          ["tags", "", ""],
          ["description", "is 24 ", ""],
        ),
      ),
    ).toEqual(["placed", "placed", "empty", "empty", "empty", "placed"]);
  });

  it("does not both remove an entry and edit its other parts", () => {
    const remove: Edit = ["entry_1", "", ""];
    const rename: Edit = ["entry_1_name", "", "Renamed"];
    expect(reasons(place(card(), remove, rename))).toEqual(["placed", "overlap"]);
    expect(reasons(place(card(), rename, remove))).toEqual(["placed", "overlap"]);
  });

  it("refuses unknown keys and fields the card lacks", () => {
    expect(
      reasons(
        place(
          card({ characterNote: null, lorebook: null }),
          ["nickname", "", "Ada"],
          ["characterNote", "", "A note."],
          ["alternate_greeting_3", "", "Rain."],
          ["entry_1", "", "Lore."],
        ),
      ),
    ).toEqual(Array(4).fill("no_such_field"));
  });

  it("refuses a change that takes a field past its limit", () => {
    const sent = card({
      description: `a${"x".repeat(CARD_LIMITS.textLength - 1)}`,
      alternateGreetings: Array(CARD_LIMITS.alternateGreetings).fill("Hello."),
      lorebook: book(entry({ keys: Array.from({ length: CARD_LIMITS.tags }, (_, i) => `k${i}!`) })),
    });
    const tags = Array.from({ length: CARD_LIMITS.tags + 1 }, (_, i) => `t${i}`).join(", ");
    expect(
      reasons(
        place(
          sent,
          ["description", "a", "aa"],
          ["name", "", "n".repeat(CARD_LIMITS.nameLength + 1)],
          ["tags", "", tags],
          ["alternate_greeting_new", "", "One more."],
          ["entry_1_name", "", "n".repeat(CARD_LIMITS.shortTextLength + 1)],
          ["entry_1_keys", "k7!", "pier, quay"],
        ),
      ),
    ).toEqual(Array(6).fill("too_long"));
  });
});

describe("rework application", () => {
  it("applies two changes in one field and keeps every other character", () => {
    const sent = card({ description: "  <ada>\nIs 24, graduated in 2009.\n</ada>\n\nTail  " });
    expect(
      rework(
        sent,
        ["description", "in 2009", "in 1999, top of her class"],
        ["description", "24", "34"],
      ),
    ).toEqual({
      description: "  <ada>\nIs 34, graduated in 1999, top of her class.\n</ada>\n\nTail  ",
    });
  });

  it("resolves greeting numbers against the sent card, then drops removals and appends new ones", () => {
    expect(
      rework(
        card({ alternateGreetings: ["One.", "Two.", "Three."] }),
        ["alternate_greeting_new", "", "Four."],
        ["alternate_greeting_1", "", ""],
        ["alternate_greeting_3", "Three", "Third"],
        ["alternate_greeting_new", "", "Five."],
      ),
    ).toEqual({ alternateGreetings: ["Two.", "Third.", "Four.", "Five."] });
  });

  it("normalizes tags and keeps the note's depth and role", () => {
    const next = rework(
      card({ characterNote: { prompt: "Ada never lies.", depth: 2, role: "user" } }),
      ["tags", "", "Drama, slice of life,\n drama ,, Harbour "],
      ["characterNote", "never", "rarely"],
    );
    expect(next.tags).toEqual(["drama", "slice of life", "harbour"]);
    expect(next.characterNote).toEqual({ prompt: "Ada rarely lies.", depth: 2, role: "user" });
  });

  it("edits, removes and adds entries, and keeps the book's settings", () => {
    const harbour = entry({ comment: "The harbour", name: "harbour", id: 4 });
    const mill = entry({ comment: "The mill" });
    const lorebook = { ...book(entry({ comment: "Gone" }), harbour, mill), scanDepth: 4 };
    const next = rework(
      card({ lorebook }),
      ["entry_1", "", ""],
      ["entry_2", "tar", "tar and salt"],
      ["entry_2_keys", "quay", "pier"],
      ["entry_2_name", "The harbour", "The port"],
      ["entry_new_2", "", "The mill grinds at night."],
      ["entry_new_1_keys", "", "customs, quay"],
      ["entry_new_1", "", "The customs house stands on the quay."],
      ["entry_new_1_name", "", "Customs"],
    ).lorebook;
    expect(next?.scanDepth).toBe(4);
    expect(next?.entries.slice(0, 2)).toEqual([
      {
        ...harbour,
        content: "The harbour smells of tar and salt.",
        keys: ["harbour", "pier"],
        comment: "The port",
        name: "The port",
      },
      mill,
    ]);
    expect(next?.entries.slice(2)).toMatchObject([
      {
        id: 5,
        content: "The customs house stands on the quay.",
        comment: "Customs",
        keys: ["customs", "quay"],
      },
      { id: 6, content: "The mill grinds at night." },
    ]);
  });

  it("gives a card without a book one for its new entries", () => {
    const next = rework(card({ lorebook: null }), ["entry_new_1", "", "Lore."]);
    expect(next.lorebook).toEqual({ entries: [{ ...newEntry([]), content: "Lore." }] });
  });

  describe("keywords", () => {
    const keysAfter = (keys: string[], ...edits: Edit[]) =>
      rework(card({ lorebook: book(entry({ keys, useRegex: true })) }), ...edits).lorebook
        ?.entries[0]?.keys;

    it("keeps untouched patterns, comma phrases, newlines, blanks and duplicates verbatim", () => {
      const kept = [
        "",
        "   ",
        "ab{1,3}",
        "iron, crown",
        "north\nsouth",
        "  padded  ",
        "same",
        "same",
      ];
      expect(keysAfter([...kept, "harbour"], ["entry_1_keys", "harbour", "pier, quay"])).toEqual([
        ...kept,
        "pier",
        "quay",
      ]);
    });

    it("edits passages inside keywords that hold commas, and across two keywords", () => {
      expect(
        keysAfter(
          ["ab{1,3}", "iron, crown", "harbour", "quay", "last"],
          ["entry_1_keys", "3", "5"],
          ["entry_1_keys", "iron", "silver"],
          ["entry_1_keys", "harbour, quay", "pier"],
        ),
      ).toEqual(["ab{1,5}", "silver, crown", "pier", "last"]);
    });

    it("splits a rewritten list but keeps a slashed pattern whole", () => {
      expect(
        keysAfter(["harbour"], ["entry_1_keys", "", "/ab{1,3}/, harbour\nquay, harbour"]),
      ).toEqual(["/ab{1,3}/", "harbour", "quay"]);
    });
  });
});

describe("rework prompt", () => {
  it("shows every field under its key exactly as a find is matched against it", () => {
    const sent = card({
      description: "\n  <ada_reed>\nIs 24, with {{user}}.\n</ada_reed>\n",
      creatorNotes: "",
    });
    const message = reworkPrompt(sent, "Make her older.", null, false);
    for (const key of [
      "name",
      "description",
      "firstMessage",
      "creatorNotes",
      "characterNote",
      "tags",
      "alternate_greeting_2",
      "entry_1_name",
      "entry_1_keys",
    ]) {
      const field = parseFieldKey(key);
      const text = field && fieldText(sent, field);
      expect(message, key).toContain(`<${key}>\n${text}\n</${key}>`);
    }
    expect(message).toContain("The harbour smells of tar.\n</entry_1>");
    expect(message).toContain("Make her older.");
    expect(message).not.toContain("<persona>");
  });

  it("adds the persona, and an entry's secondary keywords only while they apply", () => {
    const prompt = (selective: boolean) =>
      reworkPrompt(
        card({ lorebook: book(entry({ selective, secondaryKeys: ["the old town"] })) }),
        "Go.",
        { name: "Ilse", description: "A sailor." },
        true,
      );
    expect(prompt(true)).toContain("<name>Ilse</name>");
    expect(prompt(true)).toContain("the old town");
    expect(prompt(false)).not.toContain("the old town");
  });
});
