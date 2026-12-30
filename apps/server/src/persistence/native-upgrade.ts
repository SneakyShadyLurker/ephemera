import type { Database } from "bun:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  cardPitch,
  normalizeMacroAliases,
  summarizeLorebook,
  upgradeCastEntries,
  upgradeCastLine,
  upgradeLegacyCharacterCard,
  upgradeLegacyLorebook,
  upgradeLegacyPromptPreset,
} from "@ephemera/core";

const NATIVE_DATA_VERSION = 7;

export class NativeDataError extends Error {
  override name = "NativeDataError";
}

// Each pass writes only rows whose data changes, and bumps the revision when an editor would see it.

function upgradeCharacters(client: Database): void {
  for (const row of client
    .query<{ id: string; card: string }, []>("SELECT id, card FROM characters")
    .all()) {
    const old: unknown = JSON.parse(row.card);
    const card = upgradeLegacyCharacterCard(old);
    if (!isDeepStrictEqual(old, card))
      client
        .query(
          "UPDATE characters SET card = ?, name = ?, nickname = ?, creator = ?, tags = ?, revision = revision + 1 WHERE id = ?",
        )
        .run(
          JSON.stringify(card),
          card.name,
          card.nickname,
          card.creator,
          JSON.stringify(card.tags),
          row.id,
        );
  }
}

function upgradeLorebooks(client: Database): void {
  for (const row of client
    .query<{ id: string; book: string; counts: string }, []>(
      "SELECT id, book, counts FROM lorebooks",
    )
    .all()) {
    const old: unknown = JSON.parse(row.book);
    const book = upgradeLegacyLorebook(old);
    const counts = summarizeLorebook(book);
    const changed = !isDeepStrictEqual(old, book);
    if (changed || !isDeepStrictEqual(JSON.parse(row.counts), counts))
      client
        .query("UPDATE lorebooks SET book = ?, counts = ?, revision = revision + ? WHERE id = ?")
        .run(JSON.stringify(book), JSON.stringify(counts), Number(changed), row.id);
  }
}

function upgradePromptPresets(client: Database): void {
  for (const row of client
    .query<
      {
        id: string;
        name: string;
        blocks: string;
        formats: string;
        reasoning: string;
        authors_note: string | null;
      },
      []
    >("SELECT id, name, blocks, formats, reasoning, authors_note FROM prompt_presets")
    .all()) {
    const physical: unknown = JSON.parse(row.formats);
    const base = {
      name: row.name,
      blocks: JSON.parse(row.blocks),
      reasoning: JSON.parse(row.reasoning),
      ...(row.authors_note === null ? {} : { authorsNote: JSON.parse(row.authors_note) }),
    };
    // The physical column retained its old name. Never disguise old wrappers as native actions.
    const native =
      typeof physical === "object" &&
      physical !== null &&
      Object.hasOwn(physical, "continue") &&
      Object.hasOwn(physical, "writeForMe");
    const old = { ...base, ...(native ? { actions: physical } : { formats: physical }) };
    const preset = upgradeLegacyPromptPreset(old);
    if (!isDeepStrictEqual(old, preset))
      client
        .query(
          "UPDATE prompt_presets SET blocks = ?, formats = ?, reasoning = ?, authors_note = ?, revision = revision + 1 WHERE id = ?",
        )
        .run(
          JSON.stringify(preset.blocks),
          JSON.stringify(preset.actions),
          JSON.stringify(preset.reasoning),
          JSON.stringify(preset.authorsNote),
          row.id,
        );
  }
}

/** SillyTavern macro aliases in the macro-expanded text of events, personas and memory openings. */
function upgradeMacroAliases(client: Database): void {
  // These saved fields are macro-expanded. Memory summaries, notebook facts and cast anchors are literal.
  for (const row of client
    .query<{ id: string; text: string; enabled: number }, []>(
      "SELECT id, text, enabled FROM events",
    )
    .all()) {
    const text = normalizeMacroAliases(row.text);
    const enabled = text.trim() === "" ? 0 : row.enabled;
    if (text !== row.text || enabled !== row.enabled)
      client
        .query("UPDATE events SET text = ?, enabled = ?, revision = revision + 1 WHERE id = ?")
        .run(text, enabled, row.id);
  }
  for (const [table, key, field] of [
    ["personas", "id", "description"],
    ["memory_notebooks", "character_id", "opening"],
  ] as const) {
    for (const row of client
      .query<{ id: string; value: string }, []>(
        `SELECT ${key} AS id, ${field} AS value FROM ${table}`,
      )
      .all()) {
      const value = normalizeMacroAliases(row.value);
      if (value !== row.value)
        client
          .query(`UPDATE ${table} SET ${field} = ?, revision = revision + 1 WHERE ${key} = ?`)
          .run(value, row.id);
    }
  }
}

/** Version 0: foreign shapes and SillyTavern macro aliases become native. */
function upgradeToOne(client: Database): void {
  upgradeCharacters(client);
  upgradeLorebooks(client);
  upgradePromptPresets(client);
  upgradeMacroAliases(client);
}

/**
 * Version 1: cards fold the removed fields into the description and presets
 * lose the retired blocks. The removed macros stay; the engine resolves them empty.
 */
function upgradeToTwo(client: Database): void {
  upgradeCharacters(client);
  upgradePromptPresets(client);
}

/** Version 2: the list's pitch, which the card's own columns had no place for. No card changes. */
function upgradeToThree(client: Database): void {
  for (const { id, name, notes } of client
    .query<{ id: string; name: string; notes: string | null }, []>(
      "SELECT id, card ->> '$.name' AS name, card ->> '$.creatorNotes' AS notes FROM characters",
    )
    .all()) {
    const pitch = cardPitch({ name, creatorNotes: notes ?? "" });
    if (pitch !== "") client.query("UPDATE characters SET pitch = ? WHERE id = ?").run(pitch, id);
  }
}

/**
 * Version 3: the cast's one field for the body and its one for fetishes and
 * taboos become a field each, in the notebooks' cast lines and the cast
 * sheets. The openings read over a sheet's old fields go with them; one over
 * a sheet of nobody stays, under a key no chat asks for any more.
 */
function upgradeToFour(client: Database): void {
  for (const row of client
    .query<{ id: string; lines: string }, []>(
      'SELECT character_id AS id, "cast" AS lines FROM memory_notebooks',
    )
    .all()) {
    const old: unknown = JSON.parse(row.lines);
    if (!Array.isArray(old)) continue;
    const lines = old.map((line) => (typeof line === "string" ? upgradeCastLine(line) : line));
    if (!isDeepStrictEqual(old, lines))
      client
        .query(
          'UPDATE memory_notebooks SET "cast" = ?, revision = revision + 1 WHERE character_id = ?',
        )
        .run(JSON.stringify(lines), row.id);
  }
  for (const row of client
    .query<{ id: string; entries: string }, []>(
      "SELECT character_id AS id, entries FROM cast_sheets",
    )
    .all()) {
    const old: unknown = JSON.parse(row.entries);
    const entries = upgradeCastEntries(old);
    if (isDeepStrictEqual(old, entries)) continue;
    client
      .query(
        "UPDATE cast_sheets SET entries = ?, openings = '{}', revision = revision + 1 WHERE character_id = ?",
      )
      .run(JSON.stringify(entries), row.id);
  }
}

/**
 * Version 4: no row changes. A build from before the album would open its
 * library, find files no table it knows names and collect them, so the album
 * is a version of its own, which such a build refuses.
 */
function upgradeToFive(): void {}

/** Discard obsolete facial fits once, before the new schema reads them.
 * Keep the original portraits, stable seeds, measurements and user edits. */
function upgradeToSix(client: Database): void {
  if (!client.query("SELECT 1 FROM sqlite_schema WHERE name = 'figure_profiles'").get()) return;
  for (const row of client
    .query<{ id: string; subjects: string }, []>(
      "SELECT character_id AS id, subjects FROM figure_profiles",
    )
    .all()) {
    const subjects: unknown = JSON.parse(row.subjects);
    if (!Array.isArray(subjects)) throw new NativeDataError();
    let changed = false;
    for (const subject of subjects as unknown[]) {
      if (!subject || typeof subject !== "object") throw new NativeDataError();
      if ("version" in subject && typeof subject.version === "number" && subject.version >= 4)
        continue;
      if (
        "spec" in subject &&
        subject.spec &&
        typeof subject.spec === "object" &&
        "face" in subject.spec &&
        !isDeepStrictEqual(subject.spec.face, {})
      ) {
        subject.spec.face = {};
        changed = true;
      }
      if ("portraitFace" in subject) {
        delete subject.portraitFace;
        changed = true;
      }
      if ("extracted" in subject && subject.extracted && typeof subject.extracted === "object") {
        // A saved reading still supplies the body. Have the current model
        // read just the missing facial traits on the next eligible visit.
        if ("face" in subject.extracted) delete subject.extracted.face;
        // Earlier answers used "none" for an unspecified beard too. Only
        // the card, a new reading or a user edit can confirm a clean shave.
        if ("beard" in subject.extracted && subject.extracted.beard === "none")
          delete subject.extracted.beard;
        Object.assign(subject.extracted, { facePending: true });
        changed = true;
      }
    }
    if (changed)
      client
        .query(
          "UPDATE figure_profiles SET subjects = ?, revision = revision + 1 WHERE character_id = ?",
        )
        .run(JSON.stringify(subjects), row.id);
  }
}

/** Mark pre-v5 extracted figure readings for a one-time 10-shape nipple pass.
 * Keep saved body measurements, facial fits, portraits, seeds and user edits. */
function upgradeToSeven(client: Database): void {
  if (!client.query("SELECT 1 FROM sqlite_schema WHERE name = 'figure_profiles'").get()) return;
  for (const row of client
    .query<{ id: string; subjects: string }, []>(
      "SELECT character_id AS id, subjects FROM figure_profiles",
    )
    .all()) {
    const subjects: unknown = JSON.parse(row.subjects);
    if (!Array.isArray(subjects)) throw new NativeDataError();
    let changed = false;
    for (const subject of subjects as unknown[]) {
      if (!subject || typeof subject !== "object") throw new NativeDataError();
      if ("version" in subject && typeof subject.version === "number" && subject.version >= 5)
        continue;
      if (
        "extracted" in subject &&
        subject.extracted &&
        typeof subject.extracted === "object" &&
        !("nipplesPending" in subject.extracted && subject.extracted.nipplesPending === true)
      ) {
        Object.assign(subject.extracted, { nipplesPending: true });
        changed = true;
      }
    }
    if (changed)
      client
        .query(
          "UPDATE figure_profiles SET subjects = ?, revision = revision + 1 WHERE character_id = ?",
        )
        .run(JSON.stringify(subjects), row.id);
  }
}

/** At index `n`, the step from version `n` to `n + 1`. */
const STEPS: readonly ((client: Database) => void)[] = [
  upgradeToOne,
  upgradeToTwo,
  upgradeToThree,
  upgradeToFour,
  upgradeToFive,
  upgradeToSix,
  upgradeToSeven,
];

/** One synchronous transaction, before any native store sees the rows. */
export function upgradeNativeData(client: Database): boolean {
  const version = client
    .query<{ user_version: number }, []>("PRAGMA user_version")
    .get()?.user_version;
  if (version === NATIVE_DATA_VERSION) return false;
  if (version === undefined || !(version >= 0 && version < NATIVE_DATA_VERSION))
    throw new NativeDataError("Unsupported native data version");
  try {
    client.transaction(() => {
      for (let step = version; step < NATIVE_DATA_VERSION; step += 1) {
        const upgrade = STEPS[step];
        if (upgrade === undefined) throw new NativeDataError("Missing native data step");
        upgrade(client);
        client.run(`PRAGMA user_version = ${step + 1}`);
      }
    })();
    return true;
  } catch {
    // Do not expose persisted content through validation errors.
    throw new NativeDataError("Native data conversion failed");
  }
}
