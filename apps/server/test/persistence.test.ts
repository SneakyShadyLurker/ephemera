import { Database } from "bun:sqlite";
import { chmodSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blankCard,
  blankLorebook,
  type CharacterCard,
  defaultPromptPreset,
  settingsSchema,
  storedPromptPresetSchema,
} from "@ephemera/core";
import sharp from "sharp";
import { describe, expect, it, onTestFinished } from "vitest";
import { createStores } from "../src/persistence/create-stores.ts";
import { MIGRATIONS, migrateDatabase, prepareDataDirectory } from "../src/persistence/db.ts";
import { createMemoryPortraitFiles } from "../src/persistence/portrait-files.ts";
import { referencedFiles } from "../src/persistence/portraits.ts";
import type { Portrait } from "../src/persistence/store.ts";
import { openUserDatabase } from "../src/persistence/user-database.ts";
import { insertHistoricalCharacter, samplePortrait } from "./helpers.ts";

async function temporaryFolder() {
  const dir = await mkdtemp(join(tmpdir(), "ephemera-db-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

it("makes a data directory that already existed owner-only", async () => {
  const dir = await temporaryFolder();
  for (const mode of [0o755, 0o500]) {
    chmodSync(dir, mode);
    prepareDataDirectory(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  }
});

describe("SQL migrations", () => {
  /** An empty database of an earlier release: before the migration whose tag ends with `tag`. */
  async function databaseBefore(tag: string) {
    const folder = await temporaryFolder();
    const journal = JSON.parse(await readFile(join(MIGRATIONS, "meta/_journal.json"), "utf8"));
    const at = journal.entries.findIndex((entry: { tag: string }) => entry.tag.endsWith(tag));
    expect(at).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, at);
    await mkdir(join(folder, "meta"));
    await writeFile(join(folder, "meta/_journal.json"), JSON.stringify(journal));
    for (const entry of journal.entries)
      await copyFile(join(MIGRATIONS, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    const client = new Database(":memory:", { strict: true });
    migrateDatabase(client, folder);
    return client;
  }
  const insert = (client: Database, table: string, row: Record<string, unknown>) =>
    client
      .query(
        `INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => "?")})`,
      )
      .run(...(Object.values(row) as (string | number | null | Uint8Array)[]));
  const times = { created_at: 1, updated_at: 1 };

  it("bring a database of the first release up to date, and refuse one they would lose a portrait of", async () => {
    const client = await databaseBefore("_presets_settings");
    const id = insertHistoricalCharacter(client, blankCard("Wren"));
    const upgraded = openUserDatabase(client.serialize());
    const stores = createStores(upgraded.db, createMemoryPortraitFiles());
    expect(stores.characters.list().map((row) => row.name)).toEqual(["Wren"]);
    expect(settingsSchema.parse(stores.settings.get())).toMatchObject({ theme: "system" });

    // That release kept the PNG in the row; no file holds it yet.
    const { png, thumb, width, height } = await samplePortrait();
    insert(client, "portraits", { character_id: id, png, thumb, width, height, version: 7 });
    expect(() => openUserDatabase(client.serialize())).toThrow();
  });

  it("keep every row and reference through the tables they rebuild", async () => {
    // From here on settings, portraits and prompt presets are each dropped and copied.
    const client = await databaseBefore("_memory_recap_cap");
    const id = insertHistoricalCharacter(client, blankCard("Wren"));
    const [persona, prompt, book] = ["a", "b", "c"].map(() => crypto.randomUUID()) as [
      string,
      string,
      string,
    ];
    const { thumb, width, height } = await samplePortrait();
    insert(client, "personas", { id: persona, name: "Aria", description: "", ...times });
    insert(client, "persona_bindings", { character_id: id, persona_id: persona });
    const image = { png: new Uint8Array(), thumb, width, height, version: 7, file: persona };
    insert(client, "portraits", { character_id: id, ...image });
    insert(client, "lorebooks", {
      ...{ id: book, name: "Harbour", ...times },
      book: JSON.stringify(blankLorebook("Harbour")),
    });
    insert(client, "character_lorebooks", { character_id: id, lorebook_id: book, position: 0 });
    const preset = {
      blocks: JSON.stringify(defaultPromptPreset().blocks),
      formats: JSON.stringify({ continueNudge: "Go on.", impersonation: "Write." }),
    };
    insert(client, "prompt_presets", { id: prompt, name: "Mine", ...times, ...preset });
    // Settings fall back to the newest preset, so a lost reference shows only beside a newer one.
    const newer = { id: crypto.randomUUID(), name: "Newer", created_at: 2, updated_at: 2 };
    insert(client, "prompt_presets", { ...newer, ...preset });
    insert(client, "settings", {
      ...{ id: 1, theme: "dark", palette: "nord", model: "vendor/chat", updated_at: 1 },
      ...{ character_id: id, persona_id: persona, prompt_preset_id: prompt, reasoning_open: 1 },
      context_windows: '{"vendor/chat":32768}',
      comfyui_workflow: "moss-saved",
    });

    const upgraded = openUserDatabase(client.serialize());
    const stores = createStores(upgraded.db, createMemoryPortraitFiles());
    const settings = settingsSchema.parse(stores.settings.get());
    expect(settings).toMatchObject({
      ...{ theme: "dark", palette: "nord", model: "vendor/chat", reasoningOpen: true },
      ...{ characterId: id, personaId: persona, promptPresetId: prompt },
      contextWindows: { "vendor/chat": 32_768 },
      comfyuiWorkflow: "moss-saved",
    });
    expect(stores.personas.get(persona)?.characterIds).toEqual([id]);
    expect(stores.characters.portraitVersion(id)).toBe(7);
    expect(referencedFiles(upgraded.client)).toEqual(new Set([persona]));
    expect(stores.lorebooks.links()).toEqual([{ characterId: id, lorebookIds: [book] }]);
    expect(storedPromptPresetSchema.parse(stores.presets.prompt.get(prompt)).actions).toEqual({
      continue: "Go on.",
      writeForMe: "Write.",
    });

    // References are enforced again afterwards: what belongs to a character goes with it.
    stores.characters.remove(id);
    expect(stores.lorebooks.links()).toEqual([]);
    expect(referencedFiles(upgraded.client)).toEqual(new Set());
  });
});

describe("a character's stored rows", () => {
  async function setup() {
    const { client, db } = openUserDatabase(undefined);
    const files = createMemoryPortraitFiles();
    const { characters } = createStores(db, files);
    const portrait = await samplePortrait();
    return {
      client,
      files,
      characters,
      portrait,
      id: characters.create(blankCard("Wren"), portrait),
    };
  }

  it("copy a portrait into files of its own, so deleting one leaves the other's", async () => {
    const { client, files, characters, portrait, id } = await setup();
    const origin = { workflow: "moss-own", family: "moss" as const, models: ["m.safetensors"] };
    characters.setPortrait(id, portrait, origin);
    const copy = characters.duplicate(id) ?? "";
    characters.remove(id);
    await files.collect(referencedFiles(client));
    for (const [size, bytes] of [
      ["full", portrait.png],
      ["medium", portrait.medium],
    ] as const)
      expect((await characters.portrait(copy, size))?.bytes).toEqual(bytes);
    expect(characters.portraitOrigin(copy)).toEqual(origin);
    // Another image was painted by something else.
    characters.setPortrait(copy, portrait);
    expect(characters.portraitOrigin(copy)).toBeUndefined();
  });

  it("derive a medium size once for a portrait stored before there was one", async () => {
    const { client, characters, id } = await setup();
    client.run("UPDATE portraits SET medium_file = NULL");
    const load = () => characters.portrait(id, "medium");
    const [first, second] = await Promise.all([load(), load()]);
    expect(second?.bytes).toEqual(first?.bytes);
    expect(await sharp(first?.bytes).metadata()).toMatchObject({ format: "webp", width: 20 });
    expect(referencedFiles(client).size).toBe(2);
  });

  it.each([
    { role: "user", content: "canary" },
    { ...blankCard("Wren"), messages: [{ role: "user", content: "canary" }] },
  ])("refuse chat content on every write: %j", async (value) => {
    const { client, characters, portrait, id } = await setup();
    const before = client.serialize();
    const png = new TextEncoder().encode("canary");
    expect(() => characters.create(value as unknown as CharacterCard)).toThrow();
    expect(() => characters.update(id, value as never, 0)).toThrow();
    expect(() => characters.setPortrait(id, value as unknown as Portrait)).toThrow();
    expect(() => characters.setPortrait(id, { ...portrait, png })).toThrow();
    expect(Buffer.from(client.serialize()).equals(Buffer.from(before))).toBe(true);
  });
});
