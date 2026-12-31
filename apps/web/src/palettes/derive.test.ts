import {
  contrastRatio,
  contrastShortfalls,
  PALETTE_ROLES,
  PALETTES,
  type Palette,
  paletteProperty,
  paletteSchemeSchema,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import styles from "../styles.css?raw";
import { deriveScheme } from "./derive.ts";

/** A built-in palette's two schemes, as styles.css declares them. */
function declared(palette: Palette) {
  const start = styles.indexOf(`[data-palette="${palette}"] {`);
  const rule = styles.slice(start, styles.indexOf("\n}", start));
  const colours = PALETTE_ROLES.map((role) => {
    const found = new RegExp(
      `^  ${paletteProperty(role)}: light-dark\\((#\\w{6}), (#\\w{6})\\);`,
      "m",
    ).exec(rule);
    return [role, found?.[1], found?.[2]] as const;
  });
  const scheme = (at: 1 | 2) =>
    paletteSchemeSchema.parse(Object.fromEntries(colours.map((colour) => [colour[0], colour[at]])));
  return { light: scheme(1), dark: scheme(2) };
}

it.each(PALETTES)("%s declares every role and reads clearly by day and by night", (palette) => {
  const { light, dark } = declared(palette);
  expect(contrastShortfalls(light)).toEqual([]);
  expect(contrastShortfalls(dark)).toEqual([]);
});

describe("the roles that follow a key colour", () => {
  const base = declared("lamplight").light;

  it("keep the base's colours while no key has changed", () => {
    expect(deriveScheme(base, base, [])).toEqual(base);
  });

  it("move with their key, inks at the contrast they had, but not a role set by hand", () => {
    const now = { ...base, canvas: "#c8d8e8", "ink-action": "#6b4a2e" };
    const derived = deriveScheme(base, now, ["ink-action"]);
    expect(derived["ink-action"]).toBe("#6b4a2e");
    expect(derived.rush).not.toBe(base.rush);
    expect(derived.narration).toBe(base.narration);
    expect(contrastRatio(derived.reed, derived.canvas)).toBeCloseTo(
      contrastRatio(base.reed, base.canvas),
      1,
    );
  });
});
