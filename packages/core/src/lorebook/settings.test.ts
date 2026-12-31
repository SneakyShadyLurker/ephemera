import { expect, it } from "vitest";
import { LOREBOOK_RULES, newEntry } from "./rules.ts";
import { entrySettings, splitPoolNames, withEntrySettings } from "./settings.ts";

it("changes the settings it is given and keeps the rest, the input included", () => {
  const entry = { ...newEntry([]), settings: { sticky: 2 } };
  const patched = withEntrySettings(entry, {
    placement: "depth",
    secondaryKeys: ["moon"],
    probability: 30,
    useProbability: true,
  });
  expect(patched).toEqual({
    ...entry,
    settings: { sticky: 2, placement: "depth", probability: 30, useProbability: true },
    secondaryKeys: ["moon"],
    selective: true,
  });
  expect(entry.settings).toEqual({ sticky: 2 });
  expect(() => withEntrySettings(entry, { sticky: -1 })).toThrow();
});

it("applies a chance only while it is on and below 100%", () => {
  const chance = (probability: number, useProbability: boolean) =>
    entrySettings(withEntrySettings(newEntry([]), { probability, useProbability })).chance;
  expect([chance(30, true), chance(30, false), chance(100, true)]).toEqual([30, null, null]);
});

it("keeps a bounded number of distinct pool names and joins fewer", () => {
  expect(splitPoolNames(" Weather ,, weather,Weather , Night ")).toEqual([
    "Weather",
    "weather",
    "Night",
  ]);
  const poolNames = splitPoolNames(Array.from({ length: 200_000 }, (_, i) => `n${i}`).join(","));
  expect(poolNames).toHaveLength(LOREBOOK_RULES.poolNamesKept);
  expect(entrySettings(withEntrySettings(newEntry([]), { poolNames })).pools).toHaveLength(
    LOREBOOK_RULES.poolsPerEntry,
  );
});
