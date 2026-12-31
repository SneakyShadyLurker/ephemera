import type { Picture, StoredEpisode } from "@ephemera/core";
import { expect, it } from "vitest";
import { albumPages, albumText, dayText, mosaic } from "./pages.ts";

const NOW = new Date(2026, 11, 25, 21).getTime();
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime();

const picture = (createdAt: number, memoryId: string | null = null): Picture => ({
  id: crypto.randomUUID(),
  kind: "scene",
  person: null,
  caption: "",
  memoryId,
  width: 1024,
  height: 1536,
  bytes: 490_000,
  revision: 0,
  createdAt,
});
const memory = (title: string): StoredEpisode => ({
  id: crypto.randomUUID(),
  characterId: crypto.randomUUID(),
  seq: 0,
  kind: "episode",
  title,
  summary: "",
  cues: [],
  pinned: false,
  turns: 4,
  chapterId: null,
  revision: 0,
  createdAt: 0,
  updatedAt: 0,
});

it("albumPages gathers a memory's pictures over days, the others by day, the newest page first", () => {
  const harbour = memory("The harbour");
  const forgotten = crypto.randomUUID();
  const pictures = [
    picture(at(25, 20)),
    picture(at(25, 9), harbour.id),
    picture(at(24, 23), harbour.id),
    picture(at(24, 8), forgotten),
    picture(at(24, 7)),
    picture(at(20)),
  ];
  const pages = albumPages(pictures, [harbour]);
  expect(pages.map((page) => [page.memory?.title ?? null, page.at])).toEqual([
    [null, at(25, 20)],
    ["The harbour", at(25, 9)],
    [null, at(24, 8)],
    [null, at(20)],
  ]);
  // Each page in the order the story went.
  expect(pages.map((page) => page.pictures.map(({ createdAt }) => createdAt))).toEqual([
    [at(25, 20)],
    [at(24, 23), at(25, 9)],
    [at(24, 7), at(24, 8)],
    [at(20)],
  ]);
});

it("a page's prints fill whole rows of twelve columns, whatever the count", () => {
  for (let count = 1; count <= 60; count += 1) {
    const places = mosaic(count);
    expect(places).toHaveLength(count);
    const cells = places.reduce((sum, { columns, rows }) => sum + columns * rows, 0);
    expect(cells % 12, `${count}`).toBe(0);
  }
});

it("a day is named as people do, and the album by its count and its last picture", () => {
  expect([at(25, 1), at(24, 23), at(22)].map((day) => dayText(day, NOW))).toEqual([
    "Today",
    "Yesterday",
    "December 22, 2026",
  ]);
  expect(albumText([picture(at(22)), picture(at(20))], NOW)).toBe(
    "2 pictures, last one 3 days ago.",
  );
});
