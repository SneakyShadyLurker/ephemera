import type { Picture, StoredEpisode } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { albumPages, albumText, dayText, mosaic, type Place, roomText } from "./pages.ts";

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

describe("albumPages", () => {
  it("gathers a memory's pictures over days, the others by day, the newest page first", () => {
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
    const pages = albumPages(pictures, [harbour, memory("No picture of it")]);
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

  it("loses and repeats no picture", () => {
    const memories = [memory("A"), memory("B")];
    const pictures = Array.from({ length: 60 }, (_, i) =>
      picture(at(25) - i * 5 * 3_600_000, [memories[0]?.id, null, memories[1]?.id][i % 3] ?? null),
    );
    const told = albumPages(pictures, memories).flatMap((page) => page.pictures);
    expect(new Set(told).size).toBe(60);
    expect(told).toHaveLength(60);
    expect(albumPages([], memories)).toEqual([]);
  });
});

/** Lays places out as the grid does, in order into the first free cells of the current row on; the rows' fill. */
function filled(places: readonly Place[]): number[] {
  const taken: boolean[][] = [];
  const row = (at: number) => {
    taken[at] ??= Array.from({ length: 12 }, () => false);
    return taken[at];
  };
  let [y, x] = [0, 0];
  for (const { columns, rows } of places) {
    const fits = () =>
      x + columns <= 12 &&
      Array.from({ length: rows }, (_, down) => row(y + down).slice(x, x + columns)).every(
        (cells) => cells.every((cell) => !cell),
      );
    while (!fits()) {
      x += 1;
      if (x >= 12) [y, x] = [y + 1, 0];
    }
    for (let down = 0; down < rows; down += 1) row(y + down).fill(true, x, x + columns);
    x += columns;
  }
  return taken.map((cells) => cells.filter(Boolean).length);
}

describe("mosaic", () => {
  it("gives every picture a place and fills every row, whatever the count", () => {
    for (let count = 1; count <= 300; count += 1) {
      const places = mosaic(count);
      expect(places, `${count}`).toHaveLength(count);
      expect(new Set(filled(places)), `${count}`).toEqual(new Set([12]));
    }
  });

  it("opens on one lead, and never sets a print smaller than a quarter of the page", () => {
    for (let count = 3; count <= 300; count += 1) {
      const places = mosaic(count);
      if (count !== 4) expect(places[0]?.rows, `${count}`).toBe(2);
      expect(Math.min(...places.map(({ columns }) => columns))).toBeGreaterThanOrEqual(3);
      expect(places.filter(({ rows }) => rows === 2).length).toBeLessThanOrEqual(2);
    }
  });
});

describe("the album's words", () => {
  it("name a day as people do, and count pictures and room", () => {
    expect([at(25, 1), at(24, 23), at(22)].map((day) => dayText(day, NOW))).toEqual([
      "Today",
      "Yesterday",
      "December 22, 2026",
    ]);
    expect(albumText([], NOW)).toBe("No pictures yet.");
    expect(albumText([picture(at(25))], NOW)).toBe("1 picture, last one today.");
    expect(albumText([picture(at(22)), picture(at(20))], NOW)).toBe(
      "2 pictures, last one 3 days ago.",
    );
    expect(roomText([picture(0)])).toBe("0.5 MB");
    expect(roomText(Array.from({ length: 30 }, () => picture(0)))).toBe("14.7 MB");
  });
});
