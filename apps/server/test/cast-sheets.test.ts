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

const placed = (name: string): CastChanges => ({
  cast: { [name]: { state: { present: true, position: "on the stairs" } } },
  absent: [],
});

describe("cast sheet store", () => {
  it("keeps one sheet a character, which goes with it", () => {
    const { stores, sheets, characterId } = setup();
    expect(sheets.get(characterId)).toBeNull();
    sheets.put(characterId, { fingerprint: FIRST, entries: [entry("Ana Pires")] });
    const replaced = sheets.put(characterId, { fingerprint: SECOND, entries: [entry("Mara")] });
    expect(replaced).toMatchObject({ characterId, fingerprint: SECOND, revision: 1 });
    expect(sheets.get(characterId)).toEqual(replaced);
    stores.characters.remove(characterId);
    expect(sheets.get(characterId)).toBeNull();
  });

  it("refuses anything of a chat: how people stand now, or its turns", () => {
    const { sheets, characterId } = setup();
    const standing = { ...entry("Ana"), state: { present: true } } as CastSheetEntry;
    expect(() => sheets.put(characterId, { fingerprint: FIRST, entries: [standing] })).toThrow();
    const { revision } = sheets.put(characterId, { fingerprint: FIRST, entries: [] });
    const changes = { ...placed("Ana"), turns: ["never kept"] } as CastChanges;
    const opening = { greeting: "a", key: "one", changes };
    expect(() => sheets.putOpening(characterId, revision, opening, ["a"])).toThrow();
  });

  it("keeps one opening for each greeting on the card, until the sheet is read again", () => {
    const { sheets, characterId } = setup();
    const put = () => sheets.put(characterId, { fingerprint: FIRST, entries: [] }).revision;
    const revision = put();
    const keep = (greeting: string, key: string, card = ["a", "b"]) =>
      sheets.putOpening(characterId, revision, { greeting, key, changes: placed(key) }, card);
    keep("a", "one");
    keep("b", "two");
    expect(sheets.opening(characterId, "one")).toEqual(placed("one"));
    keep("a", "three");
    expect(sheets.opening(characterId, "one")).toBeNull();
    expect(sheets.opening(characterId, "two")).toEqual(placed("two"));
    expect(keep("gone", "gone")).toBe(false);
    keep("a", "three", ["a"]);
    expect(sheets.opening(characterId, "two")).toBeNull();
    put();
    expect(sheets.opening(characterId, "three")).toBeNull();
    // One read over the sheet before is too late.
    expect(keep("a", "three")).toBe(false);
  });
});
