import { expect, it } from "vitest";
import { CARD_LIMITS } from "./card/limits.ts";
import { copyName, personaFieldsSchema, resolvePersona } from "./index.ts";

it("trims a persona's name and refuses an empty one", () => {
  expect(personaFieldsSchema.parse({ name: "  Aria  ", description: "" }).name).toBe("Aria");
  expect(personaFieldsSchema.safeParse({ name: " ", description: "" }).success).toBe(false);
});

it("names a copy within the name limit, never cutting inside a character", () => {
  expect(copyName("Aria")).toBe("Aria (copy)");
  const head = "x".repeat(CARD_LIMITS.nameLength - " (copy)".length - 1);
  expect(copyName(`${head}😀😀`)).toBe(`${head}😀 (copy)`);
});

it("starts a chat as the bound persona, else the default, else the current one", () => {
  expect(resolvePersona({ bound: "b", defaultPersona: "d", current: "c" })).toBe("b");
  expect(resolvePersona({ bound: null, defaultPersona: "d", current: "c" })).toBe("d");
  expect(resolvePersona({ bound: null, defaultPersona: null, current: "c" })).toBe("c");
});
