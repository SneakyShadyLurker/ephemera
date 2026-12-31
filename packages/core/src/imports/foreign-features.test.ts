import { expect, it } from "vitest";
import { ignoredFeatureList } from "./foreign-features.ts";

const book = (extensions: object, entry: object = {}) => ({
  entries: [{ keys: ["tide"], content: "The tide turns.", extensions, ...entry }],
});

it("reports nothing for SillyTavern's settings at their defaults, or the ones Ephemera acts on", () => {
  expect(
    ignoredFeatureList(
      book({
        position: 4,
        depth: 4,
        probability: 50,
        useProbability: true,
        group: "weather",
        use_group_scoring: false,
        automation_id: "",
        vectorized: false,
        delay_until_recursion: 1,
        character_filter: { isExclude: false, names: [], tags: [] },
        triggers: [],
        outlet_name: "",
      }),
    ),
  ).toEqual([]);
  expect(ignoredFeatureList(undefined)).toEqual([]);
});

it("names every setting it leaves out, once", () => {
  const { entries } = book(
    {
      use_group_scoring: true,
      automation_id: "a1",
      vectorized: true,
      character_filter: { names: ["Maren"], tags: [] },
      triggers: ["normal"],
      delay_until_recursion: 2,
      position: 7,
      other_app: 1,
    },
    { priority: 0, content: "@@dont_activate" },
  );
  expect(
    ignoredFeatureList({ extensions: { world: "x" }, entries: [...entries, ...entries] }),
  ).toEqual([
    "priority",
    "groupScoring",
    "automation",
    "vectorized",
    "characterFilter",
    "triggers",
    "recursionLevel",
    "outlet",
    "otherExtensions",
    "bookExtensions",
    "decorators",
  ]);
});
