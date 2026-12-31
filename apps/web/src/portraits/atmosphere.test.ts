import { expect, it } from "vitest";
import { tintFromPixels } from "./atmosphere.ts";

type Rgb = readonly [number, number, number];

/** A 24 by 36 thumb, as the hook draws it: `fill`, with `patch` over its first `count` pixels. */
function tint(fill: Rgb, patch: Rgb = fill, count = 0) {
  const data = new Uint8ClampedArray(24 * 36 * 4);
  for (let i = 0; i < 24 * 36; i++) data.set([...(i < count ? patch : fill), 255], i * 4);
  return tintFromPixels(data, "light");
}

it("takes the hue of a portrait's colourful pixels", () => {
  expect(tint([190, 60, 40])?.hue).toBeCloseTo(32, -1);
  expect(tint([250, 250, 250], [30, 130, 210], 200)?.hue).toBeCloseTo(250, -1);
});

it("gives a portrait with next to no colour no tint", () => {
  expect(tint([128, 128, 128])).toBeNull();
  expect(tint([250, 250, 250], [190, 60, 40], 60)).toBeNull();
});

it("leans less towards a portrait split between opposite hues", () => {
  const vivid = tint([190, 60, 40])?.mix ?? 0;
  expect(tint([20, 150, 150], [220, 120, 40], 432)?.mix).toBeLessThan(vivid / 2);
});
