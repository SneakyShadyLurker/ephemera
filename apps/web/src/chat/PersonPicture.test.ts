import { emptyCastAnchor } from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("./session.ts", () => ({ chatStore: {}, useChat: () => undefined }));

const { hasCardPortrait } = await import("./PersonPicture.tsx");

const known = (name: string, ...aka: string[]) => ({
  anchor: emptyCastAnchor(name, "female"),
  aka,
});

describe("who the card's portrait is of", () => {
  it("is the character the card is named after, by any name she had, and nobody else of the card", () => {
    const card = { name: "Mara Voss", portrait: 7 };
    expect(hasCardPortrait(known("Mara Voss"), card)).toBe(true);
    expect(hasCardPortrait(known("Mara Cole", "mara voss"), card)).toBe(true);
    // Another main character of the same card has no portrait yet.
    expect(hasCardPortrait(known("Nell Harrow"), card)).toBe(false);
  });

  it("is nobody while the card has none", () => {
    expect(hasCardPortrait(known("Mara Voss"), { name: "Mara Voss", portrait: null })).toBe(false);
  });
});
