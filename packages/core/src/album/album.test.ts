import { describe, expect, it } from "vitest";
import { CAST_LIMITS } from "../cast/index.ts";
import {
  ALBUM_LIMITS,
  pictureLabel,
  picturePatchRequestSchema,
  pictureSubjectSchema,
} from "./index.ts";

describe("pictureSubjectSchema", () => {
  it("names a person for a portrait and for nothing else", () => {
    expect(pictureSubjectSchema.parse({ kind: "portrait", person: " Nell " })).toEqual({
      kind: "portrait",
      person: "Nell",
    });
    expect(pictureSubjectSchema.safeParse({ kind: "portrait", person: null }).success).toBe(false);
    for (const kind of ["scene", "selfie", "photo"]) {
      expect(pictureSubjectSchema.safeParse({ kind, person: null }).success).toBe(true);
      expect(pictureSubjectSchema.safeParse({ kind, person: "Nell" }).success).toBe(false);
    }
  });

  it("holds a name as the cast register bounds it, on one line", () => {
    const portrait = (person: string) =>
      pictureSubjectSchema.safeParse({ kind: "portrait", person }).success;
    expect(portrait("n".repeat(CAST_LIMITS.name))).toBe(true);
    expect(portrait("n".repeat(CAST_LIMITS.name + 1))).toBe(false);
    expect(portrait("Nell\nand the whole reply")).toBe(false);
  });
});

describe("picturePatchRequestSchema", () => {
  it("takes one trimmed line, or none, and nothing else of the picture", () => {
    const patch = (value: unknown) => picturePatchRequestSchema.safeParse(value);
    expect(patch({ caption: "  Our first evening ", revision: 0 }).data).toEqual({
      caption: "Our first evening",
      revision: 0,
    });
    expect(patch({ caption: "", revision: 3 }).success).toBe(true);
    expect(patch({ caption: "two\nlines", revision: 0 }).success).toBe(false);
    expect(patch({ caption: "x".repeat(ALBUM_LIMITS.caption + 1), revision: 0 }).success).toBe(
      false,
    );
    expect(patch({ caption: "", revision: 0, memoryId: crypto.randomUUID() }).success).toBe(false);
  });
});

describe("pictureLabel", () => {
  it("names what a picture shows", () => {
    expect(pictureLabel({ kind: "scene", person: null }, "Mira")).toBe("Scene with Mira");
    expect(pictureLabel({ kind: "selfie", person: null }, "Mira")).toBe("Photo of Mira");
    expect(pictureLabel({ kind: "photo", person: null }, "Mira")).toBe("Photo of Mira");
    expect(pictureLabel({ kind: "portrait", person: "Nell" }, "Mira")).toBe("Portrait of Nell");
  });
});
