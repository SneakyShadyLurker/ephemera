import type { Rgb } from "@ephemera/core";
import { expect, it } from "vitest";
import { cutaway } from "./room.ts";
import { toned, untoned } from "./tone.ts";

it.each([
  ["the turned preset, far back", { x: 3.33, y: 1.16, z: 15.65 }, [false, false, true, false]],
  ["just inside the desk's wall", { x: 3.28, y: 0.85, z: -1.01 }, [false, false, false, true]],
  ["in a high corner", { x: 9.53, y: 15.31, z: -4.84 }, [true, false, false, true]],
])("opens the walls that stand between the camera and the people: %s", (_, eye, open) => {
  expect(cutaway(eye)).toEqual(open);
});

it("brings a page's colour out of the toning as it went in", () => {
  const page: Rgb = [0.6, 0.47, 0.31];
  toned(untoned(page)).forEach((value, i) => {
    expect(value).toBeCloseTo(page[i]!, 2);
  });
});
