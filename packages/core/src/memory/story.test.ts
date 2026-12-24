import { describe, expect, it } from "vitest";
import { latestStory } from "./recap.ts";

const memory = (
  id: string,
  seq: number,
  extra: { kind?: "episode" | "chapter"; chapterId?: string; createdAt?: number } = {},
) => ({
  id,
  seq,
  kind: extra.kind ?? ("episode" as const),
  title: `Title ${id}`,
  chapterId: extra.chapterId ?? null,
  createdAt: extra.createdAt ?? seq,
});

describe("latestStory", () => {
  it("is null for an empty book", () => {
    expect(latestStory([])).toBeNull();
  });

  it("is the last episode, not a chapter written after it about older ones", () => {
    const book = [
      memory("a", 0, { chapterId: "c" }),
      memory("b", 1, { chapterId: "c" }),
      memory("d", 2),
      memory("c", 3, { kind: "chapter", createdAt: 99 }),
    ];
    expect(latestStory(book)).toEqual({ title: "Title d", at: 2 });
  });

  it("is the chapter once it holds the latest, dated by its newest member", () => {
    const book = [
      memory("a", 0, { chapterId: "c", createdAt: 40 }),
      memory("b", 1, { chapterId: "c", createdAt: 30 }),
      memory("c", 2, { kind: "chapter", createdAt: 99 }),
    ];
    expect(latestStory(book)).toEqual({ title: "Title c", at: 40 });
  });

  it("dates a chapter whose members are all deleted by its own writing", () => {
    expect(latestStory([memory("c", 2, { kind: "chapter", createdAt: 99 })])).toEqual({
      title: "Title c",
      at: 99,
    });
  });
});
