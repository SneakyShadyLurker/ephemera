import { expect, it } from "vitest";
import { loreEntry as entry } from "../../test-fixtures/lorebook.ts";
import { entryTitle, LOREBOOK_RULES, lorebookScanDepth, newEntry } from "./rules.ts";

it("reads a book's own scan depth when it is one, else the default", () => {
  const depths = [undefined, -1, 0, 3.9, 50_000].map((scanDepth) =>
    lorebookScanDepth({ entries: [], ...(scanDepth === undefined ? {} : { scanDepth }) }),
  );
  expect(depths).toEqual([2, 2, 0, 3, LOREBOOK_RULES.maxScanDepth]);
});

it("titles an entry by its comment, name, first keyword or place", () => {
  const titles = [
    entry({ comment: " The bells ", name: "n" }),
    entry({ comment: " ", name: "Harbor" }),
    entry({ keys: ["", "tide"] }),
    entry(),
  ].map(entryTitle);
  expect(titles).toEqual(["The bells", "Harbor", "tide", "Entry 4"]);
});

it("makes a new entry after every other, with the next id", () => {
  expect(newEntry([entry({ insertionOrder: 40, id: 3 }), entry({ id: "x" })])).toMatchObject({
    insertionOrder: 110,
    id: 4,
    enabled: true,
  });
  expect(newEntry([])).toMatchObject({ insertionOrder: 100, id: 0 });
});
