import { type Library, LOREBOOK_LINKS } from "@ephemera/core";
import { expect, it } from "vitest";
import { booksOf, deleteText, libraryRows, linksFull, withLink } from "./library.ts";

const book = (id: string, name: string) => ({
  id,
  name,
  description: "",
  entries: 0,
  enabled: 0,
  always: 0,
  keywords: 0,
  chance: 0,
  updatedAt: 0,
});
const characters = [
  { id: "mira", name: "Mira", portrait: null },
  { id: "tom", name: "Tom Harbour", portrait: 3 },
];
const library: Library = {
  lorebooks: [book("1", "weather"), book("2", "Harbour events"), book("3", "Ánchors")],
  embedded: [{ characterId: "tom", name: "Tom Harbour", entries: 4 }],
  links: [{ characterId: "mira", lorebookIds: ["1", "2", "3"] }],
};

it("lists and finds books by their name or a linked character's", () => {
  const rows = (find: string) => {
    const { books, embedded } = libraryRows(library, characters, find);
    return [books.map((row) => row.book.name), embedded.map(({ name }) => name)];
  };
  expect(rows("")).toEqual([["Ánchors", "Harbour events", "weather"], ["Tom Harbour"]]);
  expect(rows("harb")).toEqual([["Harbour events"], ["Tom Harbour"]]);
  expect(rows(" MIRA ")).toEqual([["Ánchors", "Harbour events", "weather"], []]);
});

it("links at the end and unlinks in place, as the server does, up to the limit", () => {
  const { links } = library;
  expect(booksOf(withLink(links, "mira", "2", false), "mira")).toEqual(["1", "3"]);
  expect(booksOf(withLink(links, "mira", "4", true), "mira")).toEqual(["1", "2", "3", "4"]);
  expect(withLink(links, "mira", "1", true)).toEqual(links);
  const lorebookIds = Array.from({ length: LOREBOOK_LINKS }, (_, n) => `${n}`);
  expect(linksFull([{ characterId: "mira", lorebookIds }], "mira")).toBe(true);
  expect(linksFull(links, "mira")).toBe(false);
});

it("names who loses a deleted book", () => {
  expect(deleteText(["Mira", "Ada"])).toContain("2 characters lose it: Mira and Ada.");
});
