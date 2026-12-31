import { describe, expect, it } from "vitest";
import { normalizeCard, parseCardText } from "./card/import.ts";
import { CARD_LIMITS } from "./card/limits.ts";
import { blankCard } from "./card/schema.ts";
import { importWorldInfo } from "./lorebook/worldinfo.ts";
import {
  serializeCharacter,
  toCharacterFile,
  toLorebookFile,
  toPromptPresetFile,
  toSamplerPresetFile,
} from "./native-files.ts";
import { defaultPromptPreset } from "./preset/prompt.ts";
import { defaultSamplerPreset } from "./preset/sampler.ts";
import { importPresetFile } from "./preset/sillytavern.ts";
import { utf8Bytes } from "./tokens.ts";

const card = {
  ...blankCard("Mara"),
  description: "Keeps the {{personality}} <BOT> lamp.",
  characterNote: { prompt: "Fog.", depth: 2, role: "user" as const },
};
const book = {
  name: "Harbour",
  entries: [
    { keys: ["{{scenario}}"], content: "Rain.", enabled: true, insertionOrder: 1, useRegex: false },
  ],
};
const prompt = defaultPromptPreset("Slow burn");
const sampler = defaultSamplerPreset("Warm");

const importPreset = (file: unknown) =>
  importPresetFile(file, "Ignored", { newId: () => crypto.randomUUID(), models: undefined });

/** What each of the three imports stores of a file; undefined where it refuses. */
function imported(file: unknown) {
  const asCard = normalizeCard(file);
  const asBook = importWorldInfo(file);
  const asPreset = importPreset(file);
  return [
    asCard.ok ? asCard.card : undefined,
    asBook.ok ? asBook.book : undefined,
    !asPreset.ok ? undefined : asPreset.format === "sampler" ? asPreset.sampler : asPreset.prompt,
  ];
}

describe("Ephemera's own files", () => {
  it("come back exactly as written, and only through their own kind's import", () => {
    expect(imported(toCharacterFile(card))).toEqual([card, undefined, undefined]);
    expect(imported(toLorebookFile(book))).toEqual([undefined, book, undefined]);
    expect(imported(toPromptPresetFile(prompt))).toEqual([undefined, undefined, prompt]);
    expect(imported(toSamplerPresetFile(sampler))).toEqual([undefined, undefined, sampler]);
  });

  it.each([
    ["an unknown format", { format: null, entries: [], prompts: [], name: "Mara" }],
    ["a version alone", { version: 1, entries: [], prompts: [], name: "Mara" }],
    ["a later version", { ...toCharacterFile(card), version: 3 }],
    ["a foreign card's marker", { ...toCharacterFile(card), spec: "chara_card_v2" }],
    ["a foreign preset's prompts", { ...toPromptPresetFile(prompt), prompts: [] }],
    ["database fields", { ...toSamplerPresetFile(sampler), data: { ...sampler, id: "x" } }],
  ])("with %s are refused by every import, never read as a foreign file", (_label, file) => {
    expect(imported(file)).toEqual([undefined, undefined, undefined]);
  });

  it("read a version-1 character, folding its removed fields", () => {
    const old = {
      ...card,
      personality: "Wry.",
      scenario: "",
      exampleDialogue: "",
      systemPrompt: "",
      postHistoryInstructions: "",
    };
    expect(imported({ format: "ephemera.character", version: 1, data: old })[0]).toEqual({
      ...card,
      description: `${card.description}\n\n<personality>\nWry.\n</personality>`,
    });
  });

  it("read a version-1 prompt preset without its retired blocks and locks, and say so", () => {
    const old = {
      ...prompt,
      blocks: [
        ...prompt.blocks.map((block) => ({ ...block, forbidOverrides: true })),
        { kind: "source", id: "scenario", enabled: true },
      ],
    };
    const result = importPreset({ format: "ephemera.prompt-preset", version: 1, data: old });
    expect(result).toMatchObject({ ok: true, prompt });
    expect(result.ok && result.report.skipped).toHaveLength(2);
  });

  it("may fill the size limit in UTF-8 bytes and not pass it", () => {
    const full = { ...card, characterNote: { ...card.characterNote, prompt: "語" } };
    full.characterNote.prompt += "x".repeat(
      CARD_LIMITS.cardJsonBytes - utf8Bytes(serializeCharacter(full)),
    );
    const text = serializeCharacter(full);
    expect(utf8Bytes(text)).toBe(CARD_LIMITS.cardJsonBytes);
    expect(parseCardText(text)).toMatchObject({ ok: true, card: full });
    expect(parseCardText(`${text} `)).toEqual({ ok: false, error: "too_large" });
    full.characterNote.prompt += "x";
    expect(() => serializeCharacter(full)).toThrow();
  });
});
