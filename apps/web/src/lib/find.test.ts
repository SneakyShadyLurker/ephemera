import { expect, it } from "vitest";
import { byName, matches } from "./find.ts";

it("finds every word anywhere in the texts, case and accents aside", () => {
  expect(matches("laurent INES", "Inès Laurent")).toBe(true);
  expect(matches("ferry mara", "The ferry", "Mara")).toBe(true);
  expect(matches("ines mara", "Inès Laurent")).toBe(false);
  expect(matches("  ", "Anything")).toBe(true);
});

it("orders names with numbers by value", () => {
  expect(["Book 10", "book 2"].sort(byName)).toEqual(["book 2", "Book 10"]);
});
