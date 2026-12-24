import { describe, expect, it } from "vitest";
import { openingPlace, toldTo } from "./story-text.ts";

describe("memory text for reading", () => {
  it("names the persona, and speaks to the player without one", () => {
    expect(toldTo("{{user}} left {{user}}'s coat.", "Ada")).toBe("Ada left Ada's coat.");
    expect(toldTo("{{user}} left {{user}}'s coat.", undefined)).toBe("You left your coat.");
  });

  it("reads the place from the opening's Location line, or none", () => {
    expect(openingPlace("> Location: The quay, dusk\n\nMira waits.")).toBe("The quay, dusk");
    expect(openingPlace("Location: The quay\nMira waits.")).toBe("The quay");
    expect(openingPlace("Mira waits.\n\n> Location: The quay")).toBe("");
    expect(openingPlace("")).toBe("");
  });
});
