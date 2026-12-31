import { expect, it } from "vitest";
import { blankCard } from "../card/index.ts";
import { castFingerprintInput } from "./fingerprint.ts";
import { sheetInstructions } from "./prompt.ts";

it("reads a sheet again when what it was read from changes, a greeting apart", () => {
  const card = { ...blankCard("Mara"), description: "Keeps the light." };
  const read = castFingerprintInput(card);
  const greeted = { ...card, firstMessage: "Hello.", tags: ["romance"] };
  expect(castFingerprintInput(greeted)).toBe(read);
  for (const other of [
    castFingerprintInput({ ...card, name: "Ana" }),
    castFingerprintInput({ ...card, description: "Left the light." }),
    castFingerprintInput({ ...card, tags: ["Subject"] }),
  ])
    expect(other).not.toBe(read);
  // So does what the model is asked.
  expect(JSON.parse(read)).toContain(sheetInstructions());
});
