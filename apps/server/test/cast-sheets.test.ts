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

    it("keeps how a greeting opens beside the sheet, and a new sheet drops it", () => {
      const { sheets, characterId } = setup();
      const sheet = sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
      expect(sheets.opening(characterId, "one")).toBeNull();
      expect(
        sheets.putOpening(characterId, sheet.revision, { at: 0, key: "one" }, placed("Ana Pires")),
      ).toBe(true);
      expect(sheets.opening(characterId, "one")).toEqual(placed("Ana Pires"));
      expect(sheets.opening(characterId, "two")).toBeNull();
      // The sheet itself reads as before.
      expect(sheets.get(characterId)).toEqual(sheet);

      const next = sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
      expect(sheets.opening(characterId, "one")).toBeNull();
      // One read over the sheet before is too late.
      expect(
        sheets.putOpening(characterId, sheet.revision, { at: 0, key: "one" }, placed("Ana")),
      ).toBe(false);
      expect(sheets.opening(characterId, "one")).toBeNull();
      expect(next.revision).toBe(sheet.revision + 1);
    });

    it("keeps one reading for every greeting of the card, and refuses any other shape", () => {
      const { sheets, characterId } = setup();
      expect(sheets.putOpening(characterId, 0, { at: 0, key: "one" }, placed("Ana"))).toBe(false);
      const { revision } = sheets.put(characterId, { fingerprint: FIRST, entries: [] });
      for (let at = 0; at < 18; at++)
        sheets.putOpening(characterId, revision, { at, key: `key-${at}` }, placed(`Guest ${at}`));
      expect(sheets.opening(characterId, "key-0")).toEqual(placed("Guest 0"));
      expect(sheets.opening(characterId, "key-17")).toEqual(placed("Guest 17"));
      // A greeting written anew takes the place of its older text.
      sheets.putOpening(characterId, revision, { at: 0, key: "new" }, placed("Ana"));
      expect(sheets.opening(characterId, "key-0")).toBeNull();
      expect(sheets.opening(characterId, "new")).toEqual(placed("Ana"));
      const turns = { ...placed("Ana"), turns: ["never kept"] } as CastChanges;
      expect(() =>
        sheets.putOpening(characterId, revision, { at: 0, key: "bad" }, turns),
      ).toThrow();
    });
  });

  it("goes with its character", () => {
    const { stores, sheets, characterId } = setup();
    sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
    expect(stores.characters.remove(characterId)).toBe(true);
    expect(sheets.get(characterId)).toBeNull();
  });
});
