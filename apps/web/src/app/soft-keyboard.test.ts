import { expect, it } from "vitest";
import { keyboardTracker } from "./soft-keyboard.ts";

/** A page's size, and whether a field had focus as it took it. */
type Page = [width: number, height: number, typing: boolean];

it.each<[string, Page[], boolean[]]>([
  [
    "is up while a field's page is far shorter, and gone when it grows",
    [
      [402, 384, true],
      [402, 714, true],
    ],
    [true, false],
  ],
  ["is neither a folding toolbar nor a hardware keyboard's bar", [[402, 660, true]], [false]],
  [
    "is not a page that shortened with no field in focus",
    [
      [402, 384, false],
      [402, 384, true],
    ],
    [false, false],
  ],
  [
    "stays up through a turn while typing, until the page grows for good",
    [
      [402, 384, true],
      [874, 46, true],
      [874, 76, true],
      [874, 338, true],
      [874, 46, true],
    ],
    [true, true, true, false, true],
  ],
])("an on-screen keyboard %s", (_case, pages, expected) => {
  const keyboard = keyboardTracker({ width: 402, height: 714 });
  const open = pages.map(([width, height, typing]) => {
    keyboard.resized({ width, height }, typing);
    return keyboard.open();
  });
  expect(open).toEqual(expected);
});
