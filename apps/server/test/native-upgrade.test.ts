import type { Database } from "bun:sqlite";
import {
  blankCard,
  blankLorebook,
  CARD_LIMITS,
  castSheetSchema,
  defaultPromptPreset,
  emptyNotebook,
  readMemoryCastLine,
  storedCharacterSchema,
  storedLorebookSchema,
  storedPromptPresetSchema,
} from "@ephemera/core";
import { expect, it } from "vitest";
import { createStores } from "../src/persistence/create-stores.ts";
import { NativeDataError, upgradeNativeData } from "../src/persistence/native-upgrade.ts";
import { createMemoryPortraitFiles } from "../src/persistence/portrait-files.ts";
import { openUserDatabase } from "../src/persistence/user-database.ts";

/*
 * Rows as an earlier native data version left them, one test for each step
 * that changes any. Each runs through every later step too.
 */

const CURRENT = 8;

/** A database whose rows a test writes in an older shape before `reopen` upgrades it. */
function library(version: number) {
  const { client, db } = openUserDatabase(undefined);
  const stores = createStores(db, createMemoryPortraitFiles());
  const set = (table: string, key: string, id: string, columns: Record<string, unknown>) => {
    const names = Object.keys(columns);
    const values = Object.values(columns).map((value) =>
      typeof value === "string" ? value : JSON.stringify(value),
    );
    client
      .query(`UPDATE ${table} SET ${names.map((name) => `"${name}" = ?`).join()} WHERE ${key} = ?`)
      .run(...values, id);
  };
  const reopen = () => {
    client.run(`PRAGMA user_version = ${version}`);
    const opened = openUserDatabase(client.serialize());
    expect(opened.changes()).toBeGreaterThan(0);
    expect(versionOf(opened.client)).toBe(CURRENT);
    const again = openUserDatabase(opened.client.serialize());
    expect(again.changes()).toBe(0);
    again.close();
    return { client: opened.client, ...createStores(opened.db, createMemoryPortraitFiles()) };
  };
  return { client, stores, set, reopen };
}
const versionOf = (client: Database) =>
  client.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;

const figureRow = (client: Database, characterId: string, subjects: unknown[]) =>
  client
    .query(
      "INSERT INTO figure_profiles (character_id, appearance_hash, subjects, revision, created_at, updated_at) VALUES (?, ?, ?, 3, 1, 1)",
    )
    .run(characterId, "a".repeat(64), JSON.stringify(subjects));
const figures = (client: Database) => {
  const row = client
    .query<{ subjects: string; revision: number }, []>(
      "SELECT subjects, revision FROM figure_profiles",
    )
    .get();
  return { revision: row?.revision, subjects: JSON.parse(row?.subjects ?? "null") };
};

/** An imported book and card as version 0 stored them. */
const importedBook = {
  scan_depth: 4,
  extensions: {},
  entries: [
    {
      keys: ["lantern"],
      content: "{{group}} keeps it.",
      enabled: true,
      insertion_order: 15,
      use_regex: false,
      extensions: { sticky: 3 },
    },
  ],
};
const importedCard = {
  name: "Maren",
  nickname: "",
  description: "<BOT> keeps the light.",
  personality: "",
  scenario: "",
  first_mes: "{{notchar}} arrives.",
  alternate_greetings: [],
  mes_example: "",
  system_prompt: "",
  post_history_instructions: "",
  creator_notes: "",
  creator: "",
  character_version: "",
  tags: ["sea"],
  extensions: { depth_prompt: { prompt: "Note {{group}}.", depth: 7, role: "user" } },
  character_book: importedBook,
};

it("0 to 1: makes imported shapes and macro aliases native, in changed rows only", () => {
  const { stores, set, reopen } = library(0);
  const character = stores.characters.create(blankCard("Maren"));
  const persona = stores.personas.create(
    { name: "Aria", description: "<USER>" },
    crypto.randomUUID(),
  );
  const literal = stores.personas.create({ name: "Plain", description: "" }, crypto.randomUUID());
  const [event, blank] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [id, text] of [
    [event, "{{charfirstmessage}}"],
    [blank, "{{chatstart}}"],
  ] as const) {
    const fields = {
      text,
      chance: 20,
      cooldown: 2,
      enabled: true,
      scope: { kind: "all" as const },
    };
    stores.events.create(fields, id);
  }
  const lorebook = stores.lorebooks.create(
    { name: "Harbour", book: blankLorebook("Harbour") },
    crypto.randomUUID(),
  );
  const summary = "Literal {{group}}";
  stores.memory.remember(character, {
    output: {
      title: "At sea",
      summary,
      cues: [],
      notebook: emptyNotebook(),
      opening: "{{groupnotmuted}} waits.",
    },
    turns: 2,
    notebookRevision: 0,
  });
  const prompt = stores.presets.prompt.list()[0]?.id ?? "";
  set("characters", "id", character, { card: importedCard });
  set("lorebooks", "id", lorebook, { book: importedBook });
  set("prompt_presets", "id", prompt, {
    formats: { continueNudge: "Continue {{group}}", impersonation: "Write {{notchar}}" },
  });

  const upgraded = reopen();
  expect(storedCharacterSchema.parse(upgraded.characters.get(character))).toMatchObject({
    revision: 1,
    card: {
      description: "{{char}} keeps the light.",
      firstMessage: "{{user}} arrives.",
      characterNote: { prompt: "Note {{char}}.", depth: 7, role: "user" },
      lorebook: { scanDepth: 4, entries: [{ content: "{{char}} keeps it." }] },
    },
  });
  expect(storedLorebookSchema.parse(upgraded.lorebooks.get(lorebook))).toMatchObject({
    revision: 1,
    book: { entries: [{ keys: ["lantern"], content: "{{char}} keeps it." }] },
  });
  expect(upgraded.lorebooks.list()[0]).toMatchObject({ entries: 1 });
  expect(storedPromptPresetSchema.parse(upgraded.presets.prompt.get(prompt))).toMatchObject({
    revision: 1,
    actions: { continue: "Continue {{char}}", writeForMe: "Write {{user}}" },
  });
  expect(upgraded.personas.get(persona)).toMatchObject({ description: "{{user}}", revision: 1 });
  expect(upgraded.personas.get(literal)?.revision).toBe(0);
  expect(upgraded.events.get(event)?.text).toBe("{{firstMessage}}");
  // An event left without text is off, as the editor requires.
  expect(upgraded.events.get(blank)).toMatchObject({ text: "", enabled: false });
  expect(upgraded.memory.state(character)?.opening).toBe("{{char}} waits.");
  expect(upgraded.memory.list(character)[0]?.summary).toBe(summary);
});

it("1 to 2: folds the removed card fields into the description, whole past its limit, and retires preset blocks", () => {
  const { stores, set, reopen } = library(1);
  const character = stores.characters.create(blankCard("Maren"));
  const long = "x".repeat(CARD_LIMITS.textLength - 10);
  set("characters", "id", character, {
    card: {
      ...blankCard("Maren"),
      description: "{{char}} keeps the {{personality}}light.",
      personality: long,
      scenario: "A lighthouse.",
      exampleDialogue: "",
      systemPrompt: "Stay terse.",
      postHistoryInstructions: "",
    },
  });
  const prompt = stores.presets.prompt.list()[0]?.id ?? "";
  const { blocks } = defaultPromptPreset();
  set("prompt_presets", "id", prompt, {
    blocks: [
      ...blocks.map((block) =>
        block.id === "charDescription" ? { ...block, forbidOverrides: true } : block,
      ),
      { kind: "source", id: "charPersonality", enabled: true, forbidOverrides: true },
      { kind: "source", id: "scenario", enabled: true, template: "Scene: {{content}}" },
    ],
  });

  const upgraded = reopen();
  const stored = storedCharacterSchema.parse(upgraded.characters.get(character));
  expect(stored.revision).toBe(1);
  expect(stored.card.description).toBe(
    [
      "{{char}} keeps the {{personality}}light.",
      "<scenario>\nA lighthouse.\n</scenario>",
      `<personality>\n${long}\n</personality>`,
      "<instructions>\nStay terse.\n</instructions>",
    ].join("\n\n"),
  );
  const preset = storedPromptPresetSchema.parse(upgraded.presets.prompt.get(prompt));
  expect(preset.revision).toBe(1);
  expect(preset.blocks.map((block) => block.id)).toEqual(blocks.map((block) => block.id));
});

it("2 to 3: gives every character the pitch of its notes, without an edit", () => {
  const { client, stores, reopen } = library(2);
  const notes = "**{{char}}** keeps the light. She waits.";
  stores.characters.create({ ...blankCard("Maren"), creatorNotes: notes });
  client.run("UPDATE characters SET pitch = ''");
  const [listed] = reopen().characters.list();
  expect(listed).toMatchObject({ pitch: "Maren keeps the light." });
});

it("3 to 4: splits the cast's body and taboos into fields of their own, in notebooks and sheets", () => {
  const { client, stores, set, reopen } = library(3);
  const character = stores.characters.create(blankCard("Mara"));
  stores.memory.setState(character, { opening: "Morning." }, 0);
  const old = {
    name: "Ilse Brandt",
    gender: "female",
    hair: "black bob",
    intimate: "70B breasts, small; shaved pussy; firm ass",
    fetishes: "fetishes: praise; taboos: none",
  };
  const written = "Ilse, as the owner wrote her";
  set("memory_notebooks", "character_id", character, { cast: [JSON.stringify(old), written] });
  const empty = ["age", "ethnicity", "skin", "face", "experience", "relationship", "height"];
  const unknown = [...empty, "weight", "build", "eyes", "personality"].map((name) => [name, ""]);
  const entry = {
    id: crypto.randomUUID(),
    role: "principal",
    aka: [],
    anchor: { ...Object.fromEntries(unknown), ...old },
    known: { intimate: "70B breasts, small" },
  };
  client
    .query(
      "INSERT INTO cast_sheets (character_id, fingerprint, entries, openings, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
    )
    .run(
      character,
      "a".repeat(64),
      JSON.stringify([entry]),
      '{"greeting":{"key":"k","changes":{}}}',
    );

  const upgraded = reopen();
  const parts = { breasts: "70B breasts, small", genitals: "shaved pussy", ass: "firm ass" };
  const likes = { fetishes: "praise", taboos: "none" };
  const cast = upgraded.memory.state(character)?.notebook.cast ?? [];
  expect(readMemoryCastLine(cast[0] ?? "")).toEqual({
    ...{ name: old.name, gender: old.gender, hair: old.hair },
    ...parts,
    ...likes,
  });
  expect(cast[1]).toBe(written);
  const sheet = castSheetSchema.parse(upgraded.castSheets.get(character));
  expect(sheet.entries[0]).toMatchObject({
    anchor: { ...parts, ...likes },
    known: { breasts: "70B breasts, small" },
  });
  expect(upgraded.castSheets.opening(character, "k")).toBeNull();
});

it("5 to 6: drops obsolete face fits and keeps the figure's seed, measurements and edits", () => {
  const { client, stores, reopen } = library(5);
  const kept = { version: 3, seed: 78211, overrides: { height: 167, beard: "none" } };
  const current = { version: 5, seed: 42, spec: { face: { eyeSize: 0.2 } } };
  figureRow(client, stores.characters.create(blankCard("Mara")), [
    {
      ...kept,
      spec: { height: 167, face: { eyeSize: -1.4 } },
      extracted: { age: 34, face: { eyeSize: -1.4 }, beard: "none" },
      portraitFace: { coefficients: [0.1] },
    },
    current,
  ]);
  expect(figures(reopen().client).subjects).toEqual([
    {
      ...kept,
      spec: { height: 167, face: {} },
      extracted: { age: 34, facePending: true, nipplesPending: true },
    },
    current,
  ]);
});

it("6 to 7: marks older readings for one more pass and keeps their facial measurements", () => {
  const { client, stores, reopen } = library(6);
  const old = { version: 4, seed: 9, extracted: { age: 27, face: { jawWidth: 0.8 } } };
  const current = { version: 5, seed: 44, extracted: { age: 30 } };
  figureRow(client, stores.characters.create(blankCard("Mara")), [old, current]);
  expect(figures(reopen().client)).toEqual({
    revision: 4,
    subjects: [{ ...old, extracted: { ...old.extracted, nipplesPending: true } }, current],
  });
});

it("7 to 8: removes every saved portrait match and revises only affected profiles once", () => {
  const { client, stores, reopen } = library(7);
  const group = stores.characters.create(blankCard("Group"));
  const solo = stores.characters.create(blankCard("Solo"));
  const older = {
    version: 14,
    seed: 42,
    spec: { age: 57, height: 174 },
    overrides: { face: { eyeSpacing: 0 } },
    extracted: { waistCm: 68, face: { noseWidth: 0.7 } },
  };
  const newer = { version: 15, seed: 99, spec: { faceModel: 2, age: 34 } };
  const unmatched = { version: 15, seed: 10 };
  figureRow(client, group, [
    { ...older, portraitFace: { coefficients: [0.2] } },
    unmatched,
    { ...newer, portraitFace: { coefficients: [0.7], atAge: 30, primaryKey: "a".repeat(16) } },
  ]);
  figureRow(client, solo, [unmatched]);
  const { figureProfiles } = reopen();
  expect(figureProfiles.get(group)?.subjects).toEqual([older, unmatched, newer]);
  expect(figureProfiles.get(group)?.revision).toBe(4);
  expect(figureProfiles.get(solo)?.revision).toBe(3);
});

it("changes nothing when any row fails, and refuses data of a later version", () => {
  const { client, stores, set } = library(0);
  const character = stores.characters.create(blankCard("Maren"));
  set("characters", "id", character, { card: importedCard });
  client.run("UPDATE prompt_presets SET blocks = 'null'");
  client.run("PRAGMA user_version = 0");
  const before = client.query("SELECT * FROM characters").all();
  expect(() => upgradeNativeData(client)).toThrow(NativeDataError);
  expect(client.query("SELECT * FROM characters").all()).toEqual(before);
  expect(versionOf(client)).toBe(0);

  client.run(`PRAGMA user_version = ${CURRENT + 1}`);
  expect(() => openUserDatabase(client.serialize())).toThrow(NativeDataError);
});
