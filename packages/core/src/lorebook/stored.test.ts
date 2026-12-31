import { expect, it } from "vitest";
import { loreEntry as entry } from "../../test-fixtures/lorebook.ts";
import { CARD_LIMITS } from "../card/limits.ts";
import { LOREBOOK_LINKS } from "./rules.ts";
import {
  isLorebookTooLarge,
  lorebookFieldsSchema,
  lorebookLinksSchema,
  summarizeLorebook,
} from "./stored.ts";

it("counts each enabled entry once: always, on keywords or by chance", () => {
  const chance = { useProbability: true, probability: 25 };
  expect(
    summarizeLorebook({
      description: "Events.",
      entries: [
        entry({ constant: true }),
        entry({ constant: true, settings: { ...chance, probability: 100 } }),
        entry({ constant: true, settings: chance }),
        entry({ settings: chance }),
        entry({ enabled: false, constant: true }),
      ],
    }),
  ).toEqual({ description: "Events.", entries: 5, enabled: 4, always: 2, keywords: 1, chance: 1 });
});

it("tells a book past the size limit from an invalid one", () => {
  const tooLarge = (entries: unknown[]) => {
    const { error } = lorebookFieldsSchema.safeParse({ name: "Harbour", book: { entries } });
    return error === undefined ? null : isLorebookTooLarge(error);
  };
  expect(tooLarge([entry()])).toBeNull();
  expect(tooLarge([{ ...entry(), content: 3 }])).toBe(false);
  const long = entry({ content: "x".repeat(CARD_LIMITS.textLength) });
  expect(tooLarge(Array.from({ length: 40 }, () => long))).toBe(true);
});

it("takes each linked book once, up to the limit", () => {
  const ids = Array.from(
    { length: LOREBOOK_LINKS + 1 },
    (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  );
  const parses = (lorebookIds: (string | undefined)[]) =>
    lorebookLinksSchema.safeParse([{ characterId: "mara", lorebookIds }]).success;
  expect(parses(ids.slice(1))).toBe(true);
  expect(parses(ids)).toBe(false);
  expect(parses([ids[0], ids[0]])).toBe(false);
});
