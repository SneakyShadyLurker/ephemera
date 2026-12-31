import { expect, it } from "vitest";
import { legacyBlocks } from "./legacy-blocks.ts";

it.each([
  ["prose", "A captain of the Gull.", []],
  ["a creator block's own tags", "<mara><personality>x</personality></mara>", []],
  ["a capitalised tag", "<Scenario>s</Scenario>", []],
  [
    "blocks in description order",
    "D <instructions>i</instructions> <scenario>s</scenario>",
    ["instructions", "scenario"],
  ],
  ["a block after an unclosed tag", "Notes <unclosed>\n<scenario>s</scenario>", ["scenario"]],
])("finds the legacy blocks of %s", (_, description, found) => {
  expect(legacyBlocks(description)).toEqual(found);
});
