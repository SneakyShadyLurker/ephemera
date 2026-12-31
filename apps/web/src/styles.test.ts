import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  contrastShortfalls,
  PALETTE_ROLES,
  PALETTES,
  paletteProperty,
  paletteSchemeSchema,
} from "@ephemera/core";
import { expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");

/** A built-in palette's day and night colours, as its block declares them. */
function schemes(palette: string) {
  const [, block = ""] = css.split(`[data-palette="${palette}"] {`);
  const declared = block.slice(0, block.indexOf("\n}"));
  const pairs = PALETTE_ROLES.map((role) => {
    const [, day, night] =
      new RegExp(`${paletteProperty(role)}: light-dark\\((#\\w+), (#\\w+)\\)`).exec(declared) ?? [];
    return { role, day, night };
  });
  return {
    day: paletteSchemeSchema.parse(Object.fromEntries(pairs.map((p) => [p.role, p.day]))),
    night: paletteSchemeSchema.parse(Object.fromEntries(pairs.map((p) => [p.role, p.night]))),
  };
}

it.each(PALETTES)("%s keeps its text readable by day and by night", (palette) => {
  const { day, night } = schemes(palette);
  expect(contrastShortfalls(day)).toEqual([]);
  expect(contrastShortfalls(night)).toEqual([]);
});
