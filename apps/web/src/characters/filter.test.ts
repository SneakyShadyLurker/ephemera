import type { CharacterSummary } from "@ephemera/core";
import { expect, it } from "vitest";
import { filterCharacters, type Order, repeatedNames, tagCounts, tileCaption } from "./filter.ts";

const summary = (name: string, extra: Partial<CharacterSummary> = {}): CharacterSummary => ({
  id: name,
  name,
  nickname: "",
  creator: "",
  tags: [],
  pitch: "",
  story: null,
  portrait: null,
  updatedAt: 0,
  ...extra,
});

const cast = [
  summary("Seraphina", { tags: ["fantasy", "healer"], creator: "Linden", updatedAt: 5 }),
  summary("Inès", { tags: ["drama"], updatedAt: 3 }),
  summary("Dungeon Master", {
    tags: ["Fantasy", "game"],
    nickname: "DM",
    updatedAt: 1,
    story: { title: "The quay", at: 10 },
  }),
];

const shown = (query: string, tags: string[] = [], order: Order = "name") =>
  filterCharacters(cast, { query, tags, order }).map(({ name }) => name);

it("orders by name, by latest edit, or by latest story and then edit", () => {
  expect(shown("", [], "name")).toEqual(["Dungeon Master", "Inès", "Seraphina"]);
  expect(shown("", [], "recent")).toEqual(["Seraphina", "Inès", "Dungeon Master"]);
  expect(shown("", [], "stories")).toEqual(["Dungeon Master", "Seraphina", "Inès"]);
});

it("finds every word in name, nickname, creator or tags, whatever the case and accents", () => {
  expect(shown("ines")).toEqual(["Inès"]);
  expect(shown("LINDEN")).toEqual(["Seraphina"]);
  expect(shown("dm fantasy")).toEqual(["Dungeon Master"]);
  expect(shown("nobody")).toEqual([]);
});

it("keeps the characters with every checked tag, spellings aside, and counts them as one", () => {
  expect(shown("", ["FANTASY"])).toEqual(["Dungeon Master", "Seraphina"]);
  expect(shown("", ["fantasy", "healer"])).toEqual(["Seraphina"]);
  expect(tagCounts(cast)[0]?.[1]).toBe(2);
});

it("captions a tile with its story, else its pitch, else its tags, and the creator of a namesake", () => {
  const story = { title: "{{user}}'s first storm", at: 1 };
  const full = summary("Mara", {
    creator: "Linden",
    tags: ["sea", "drama"],
    pitch: "Waits.",
    story,
  });
  expect(tileCaption(full, false).text).toBe("Your first storm");
  expect(tileCaption({ ...full, story: null }, false).text).toBe("Waits.");
  expect(tileCaption({ ...full, story: null, pitch: "" }, false).text).toBe("sea, drama");
  expect(tileCaption(full, true).text).toBe("Linden; Your first storm");
  expect(repeatedNames([...cast, summary("seraphina")]).size).toBe(1);
});
