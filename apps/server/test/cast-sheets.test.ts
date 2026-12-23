import { randomUUID } from "node:crypto";
import { blankCard, type CastChanges, type CastSheetEntry, emptyCastAnchor } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import {
  createMemoryPortraitFiles,
  createStores,
  openUserDatabase,
} from "../src/persistence/index.ts";

function setup() {
  const stores = createStores(openUserDatabase(undefined).db, createMemoryPortraitFiles());
  const characterId = stores.characters.create(blankCard("Maren"));
  return { stores, sheets: stores.castSheets, characterId };
}

const entry = (name: string): CastSheetEntry => ({
  id: randomUUID(),
  role: "principal",
  anchor: { ...emptyCastAnchor(name, "female"), age: "24" },
  aka: [],
});

const FIRST = "a".repeat(64);
const SECOND = "b".repeat(64);

describe("cast sheet store", () => {
  it("returns null for a character without a sheet", () => {
    const { sheets, characterId } = setup();
    expect(sheets.get(characterId)).toBeNull();
  });

  it("upserts the sheet and bumps its revision", () => {
    const { sheets, characterId } = setup();
    const created = sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
    expect(created).toMatchObject({ characterId, fingerprint: FIRST, revision: 0 });
    expect(sheets.get(characterId)).toEqual(created);

    const replaced = sheets.put(characterId, { fingerprint: SECOND, entries: [entry("Mara")] });
    expect(replaced).toMatchObject({ fingerprint: SECOND, revision: 1 });
    expect(replaced.entries.map((at) => at.anchor.name)).toEqual(["Mara"]);
    expect(sheets.get(characterId)).toEqual(replaced);
  });

  it("refuses an entry carrying volatile state", () => {
    const { sheets, characterId } = setup();
    const withState = { ...entry("Ana Pires"), state: { present: true } };
    expect(() =>
      sheets.put(characterId, {
        fingerprint: FIRST,
        entries: [withState as CastSheetEntry],
      }),
    ).toThrow();
    expect(sheets.get(characterId)).toBeNull();
  });

  describe("openings", () => {
    const placed = (name: string): CastChanges => ({
      cast: { [name]: { state: { present: true, position: "on the stairs" } } },
      absent: [],
    });
    const opening = (greeting: string, key: string, name = "Ana Pires") => ({
      greeting,
      key,
      changes: placed(name),
    });

    it("keeps how a greeting opens beside the sheet, and a new sheet drops it", () => {
      const { sheets, characterId } = setup();
      const sheet = sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
      const keep = () => sheets.putOpening(characterId, sheet.revision, opening("a", "one"), ["a"]);
      expect(sheets.opening(characterId, "one")).toBeNull();
      expect(keep()).toBe(true);
      expect(sheets.opening(characterId, "one")).toEqual(placed("Ana Pires"));
      expect(sheets.opening(characterId, "two")).toBeNull();
      // The sheet itself reads as before.
      expect(sheets.get(characterId)).toEqual(sheet);

      const next = sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
      expect(sheets.opening(characterId, "one")).toBeNull();
      // One read over the sheet before is too late.
      expect(keep()).toBe(false);
      expect(sheets.opening(characterId, "one")).toBeNull();
      expect(next.revision).toBe(sheet.revision + 1);
    });

    it("keeps one reading for every greeting on the card, and none of the others", () => {
      const { sheets, characterId } = setup();
      expect(sheets.putOpening(characterId, 0, opening("a", "one"), ["a"])).toBe(false);
      const { revision } = sheets.put(characterId, { fingerprint: FIRST, entries: [] });
      const card = Array.from({ length: 18 }, (_, at) => `greeting-${at}`);
      const keep = (greeting: string, key: string, name: string, onCard = card) =>
        sheets.putOpening(characterId, revision, opening(greeting, key, name), onCard);
      for (const [at, greeting] of card.entries()) keep(greeting, `key-${at}`, `Guest ${at}`);
      expect(sheets.opening(characterId, "key-0")).toEqual(placed("Guest 0"));
      expect(sheets.opening(characterId, "key-17")).toEqual(placed("Guest 17"));
      // The same greeting over other lore takes the place of its older reading.
      keep("greeting-0", "new", "Ana");
      expect(sheets.opening(characterId, "key-0")).toBeNull();
      expect(sheets.opening(characterId, "new")).toEqual(placed("Ana"));
      // A greeting the card no longer has is neither kept nor added.
      expect(keep("gone", "gone", "Ana")).toBe(false);
      keep("greeting-1", "key-1", "Guest 1", ["greeting-1"]);
      expect(sheets.opening(characterId, "key-17")).toBeNull();
    });

    it("refuses any other shape", () => {
      const { sheets, characterId } = setup();
      const { revision } = sheets.put(characterId, { fingerprint: FIRST, entries: [] });
      const changes = { ...placed("Ana"), turns: ["never kept"] } as CastChanges;
      const bad = { greeting: "a", key: "one", changes };
      expect(() => sheets.putOpening(characterId, revision, bad, ["a"])).toThrow();
    });
  });

  it("goes with its character", () => {
    const { stores, sheets, characterId } = setup();
    sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
    expect(stores.characters.remove(characterId)).toBe(true);
    expect(sheets.get(characterId)).toBeNull();
  });
});
