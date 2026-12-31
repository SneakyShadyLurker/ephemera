import { expect, it } from "vitest";
import { ALBUM_LIMITS, picturePatchRequestSchema, pictureSubjectSchema } from "./index.ts";

it("a picture names a person only in a portrait, and never a passage of the chat", () => {
  const accepted = (kind: string, person: string | null) =>
    pictureSubjectSchema.safeParse({ kind, person }).success;
  expect(accepted("portrait", "Nell")).toBe(true);
  expect(accepted("scene", null)).toBe(true);
  expect(accepted("portrait", null)).toBe(false);
  expect(accepted("scene", "Nell")).toBe(false);
  expect(accepted("portrait", "Nell\nand the whole reply")).toBe(false);
});

it("a caption is one trimmed line, and the only thing a patch takes", () => {
  const patch = (value: object) => picturePatchRequestSchema.safeParse({ revision: 0, ...value });
  expect(patch({ caption: "  Our pier " }).data?.caption).toBe("Our pier");
  expect(patch({ caption: "two\nlines" }).success).toBe(false);
  expect(patch({ caption: "x".repeat(ALBUM_LIMITS.caption + 1) }).success).toBe(false);
  expect(patch({ caption: "", kind: "photo" }).success).toBe(false);
});
