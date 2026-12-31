import { describe, expect, it } from "vitest";
import v2 from "../../test-fixtures/imports/v2-full.json" with { type: "json" };
import v3 from "../../test-fixtures/imports/v3-full.json" with { type: "json" };
import { EXAMPLE_SEPARATOR } from "../prompt/examples.ts";
import { foldLegacyFields } from "./fold.ts";
import {
  FOLDED_SENTENCE,
  normalizeCard,
  upgradeLegacyCharacterCard,
  upgradeLegacyLorebook,
} from "./import.ts";
import {
  applySheetPatch,
  blankCard,
  CARD_LIMITS,
  type CharacterCard,
  characterCardSchema,
  characterPatchSchema,
} from "./index.ts";

const foreign = (data: object) =>
  normalizeCard({ spec: "chara_card_v2", data: { name: "Mara", ...data } });

/** The card of an import that has to succeed. */
function cardOf(result: ReturnType<typeof normalizeCard>): CharacterCard {
  if (!result.ok) throw new Error(result.error);
  return result.card;
}

describe("SillyTavern card import", () => {
  it("converts a full V2 card, folding the fields Ephemera lacks into the description", () => {
    const result = normalizeCard(v2);
    const card = cardOf(result);
    expect(card).toMatchObject({
      name: v2.data.name,
      firstMessage: v2.data.first_mes,
      alternateGreetings: v2.data.alternate_greetings,
      creatorNotes: v2.data.creator_notes,
      tags: v2.data.tags,
      creator: v2.data.creator,
      characterVersion: v2.data.character_version,
      characterNote: { prompt: "{{char}} is expecting a storm.", depth: 3, role: "system" },
      lorebook: {
        name: "Harbour lore",
        scanDepth: 3,
        tokenBudget: 400,
        entries: [
          {
            keys: ["tide", "潮"],
            secondaryKeys: ["moon"],
            content: "Spring tides run high in March.",
            settings: { placement: "before" },
          },
          { constant: true, enabled: false, settings: { placement: "after" } },
        ],
      },
    });
    expect(card.description).toBe(
      [
        v2.data.description,
        "<scenario>\nThe harbour office at dawn; {{user}} brings a letter.\n</scenario>",
        "<personality>\nexact, warm\n</personality>",
        "<example_dialogue>\n{{user}}: High tide?\n{{char}}: At 06:12.\n</example_dialogue>",
        "<instructions>\nWrite {{char}} carefully. {{original}}\n\nKeep replies short.\n</instructions>",
      ].join("\n\n"),
    );
    expect(result).toMatchObject({ report: { changed: [FOLDED_SENTENCE] } });
  });

  it("converts a full V3 card and drops its transport metadata", () => {
    const card = cardOf(normalizeCard(v3));
    expect(card).toMatchObject({
      name: v3.data.name,
      nickname: "Ione",
      lorebook: {
        entries: [
          { keys: ["/squall(s)?/i"], useRegex: true, content: "Squalls come from the west." },
        ],
      },
    });
    // The strict schema refuses the assets, sources and extensions a conversion might leave.
    expect(characterCardSchema.parse(card)).toEqual(card);
  });

  it("coerces loose fields, rewrites the old placeholders and cleans the tags", () => {
    expect(
      cardOf(
        foreign({
          name: " Mara ",
          description: "Keeps <BOT>'s lamp.",
          first_mes: 17,
          alternate_greetings: null,
          tags: "Story,story",
          extensions: { depth_prompt: { prompt: "For <USER>.", depth: "deep", role: "narrator" } },
        }),
      ),
    ).toEqual({
      ...blankCard("Mara"),
      description: "Keeps {{char}}'s lamp.",
      firstMessage: "17",
      tags: ["Story"],
      characterNote: { prompt: "For {{user}}.", depth: 4, role: "system" },
    });
  });

  it("fits overlong keywords, entry names and tags, and says so", () => {
    const grows = `<USER>${"x".repeat(CARD_LIMITS.shortTextLength - 6)}`;
    const result = foreign({
      tags: ["t".repeat(CARD_LIMITS.tagLength + 1)],
      character_book: {
        entries: [{ keys: [grows, "lamp"], name: "n".repeat(201), content: "Light." }],
      },
    });
    expect(cardOf(result).lorebook?.entries[0]?.keys).toEqual(["lamp"]);
    expect(result.ok && result.report.changed).toHaveLength(3);
  });

  it("names the field that is too long, the folded description included", () => {
    const longest = "x".repeat(CARD_LIMITS.textLength);
    expect(foreign({ personality: `${longest}x` })).toEqual({
      ok: false,
      error: "field_too_long",
      field: "personality",
    });
    expect(foreign({ description: longest, personality: "Wry." })).toEqual({
      ok: false,
      error: "field_too_long",
      field: "description",
    });
  });

  it("refuses what is no card, a field of the wrong type and runaway nesting", () => {
    let nested: object = {};
    for (let depth = 0; depth < 100; depth++) nested = { child: nested };
    expect(normalizeCard({ name: "Mara", first_mes: "Hi" })).toMatchObject({ error: "not_a_card" });
    expect(foreign({ name: " " })).toMatchObject({ error: "no_name" });
    expect(foreign({ description: {} })).toMatchObject({ error: "invalid" });
    expect(foreign({ extensions: nested })).toMatchObject({ error: "invalid" });
  });
});

describe("folding the removed fields", () => {
  const none = {
    personality: "",
    scenario: "",
    exampleDialogue: "",
    systemPrompt: "",
    postHistoryInstructions: "",
  };

  it("adds a block for each field with text and leaves the description alone without one", () => {
    expect(foldLegacyFields("Desc \n", { ...none, scenario: " At sea.\n" })).toBe(
      "Desc\n\n<scenario>\nAt sea.\n</scenario>",
    );
    expect(foldLegacyFields("Desc \n", { ...none, scenario: " \n" })).toBe("Desc \n");
  });

  it("upgrades a stored version-1 card once, keeping text past the write limit", () => {
    const wide = "x".repeat(CARD_LIMITS.textLength);
    const upgraded = upgradeLegacyCharacterCard({ ...blankCard("Mara"), ...none, scenario: wide });
    expect(upgraded).toEqual({
      ...blankCard("Mara"),
      description: `<scenario>\n${wide}\n</scenario>`,
    });
    expect(upgradeLegacyCharacterCard(upgraded)).toEqual(upgraded);
    expect(characterCardSchema.safeParse(upgraded).success).toBe(false);
  });
});

it("upgrades a stored book once, splitting dialogue only in entries placed with the examples", () => {
  const content = "@@depth 4\nPassage.<START><BOT>: Hi <USER>.";
  const book = upgradeLegacyLorebook({
    entries: [0, 5].map((position) => ({ keys: [], content, extensions: { position } })),
  });
  expect(book.entries.map((entry) => entry.content)).toEqual([
    "Passage.<START>{{char}}: Hi {{user}}.",
    `Passage.${EXAMPLE_SEPARATOR}{{char}}: Hi {{user}}.`,
  ]);
  expect(upgradeLegacyLorebook(book)).toEqual(book);
});

describe("a card's edits", () => {
  it("change the fields they name; null removes the note or the book", () => {
    const card: CharacterCard = {
      ...blankCard("Mara"),
      characterNote: { prompt: "Fog.", depth: 2, role: "system" },
      lorebook: { entries: [] },
    };
    expect(applySheetPatch(card, { description: "A keeper." })).toEqual({
      ...card,
      description: "A keeper.",
    });
    expect(applySheetPatch(card, { characterNote: null, lorebook: null })).toEqual(
      blankCard("Mara"),
    );
  });

  it.each(["messages", "id", "extensions"])("never take %s", (key) => {
    expect(characterCardSchema.safeParse({ ...blankCard("Mara"), [key]: [] }).success).toBe(false);
    expect(characterPatchSchema.safeParse({ [key]: [] }).success).toBe(false);
  });
});
