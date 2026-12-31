import { PORTRAIT_RENDITIONS } from "@ephemera/core";
import { expect, it } from "vitest";
import { thumbFallsShort } from "./fit.ts";

const { thumb } = PORTRAIT_RENDITIONS;
/** A 2:3 leaf of this width, in device pixels. */
const leaf = (width: number) => ({ width, height: width * 1.5 });

it.each([
  ["a leaf the size of the thumbnail", leaf(thumb.width), thumb, false],
  ["a wider leaf, before any image loaded", leaf(thumb.width + 25), null, true],
  ["square art stretched over a leaf's height", leaf(250), { width: 256, height: 256 }, true],
  ["small art shown whole", leaf(250), { width: 60, height: 90 }, false],
])("knows whether the thumbnail is too small for %s", (_label, box, drawn, short) => {
  expect(thumbFallsShort(box, drawn)).toBe(short);
});
