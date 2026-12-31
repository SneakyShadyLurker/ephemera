import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  contrastShortfalls,
  customPaletteCss,
  customPaletteInputSchema,
  PALETTE_ROLES,
  paletteSchemeSchema,
} from "./palettes.ts";

const scheme = (ground: string, ink: string) =>
  paletteSchemeSchema.parse(
    Object.fromEntries(PALETTE_ROLES.map((role) => [role, role === "ink" ? ink : ground])),
  );
const [light, dark] = [scheme("#e5e9f0", "#2e3440"), scheme("#2e3440", "#eef1f6")];
const palette = {
  ...{ name: "Dusk", base: "nord" as const, light, dark },
  origin: { light, dark },
  handSet: { light: [], dark: [] },
};

describe("a custom palette", () => {
  it("is every role once, in full lowercase colours", () => {
    expect(customPaletteInputSchema.validate(palette)).toBe(true);
    const { ink: _ink, ...partial } = light;
    for (const wrong of [partial, { ...light, ink: "#2E3440" }, { ...light, glow: "#ffffff" }])
      expect(customPaletteInputSchema.validate({ ...palette, light: wrong })).toBe(false);
  });

  it("becomes one light-dark rule, and nothing that is not a colour reaches it", () => {
    const saved = { ...palette, slot: 2 as const, updatedAt: 1 };
    const css = customPaletteCss([saved]);
    expect(css).toContain('[data-palette="custom-2"] {');
    expect(css).toContain("  --canvas-base: light-dark(#e5e9f0, #2e3440);");
    expect(css).toContain("  --ink: light-dark(#2e3440, #eef1f6);");
    expect(css).toContain("  --scrim: light-dark(rgb(46 52 64 / 0.3), rgb(0 0 0 / 0.55));");
    const injected = { ...saved, light: { ...light, ink: "red;} body{x:y" } };
    expect(() => customPaletteCss([injected])).toThrow();
  });
});

// The built-in palettes meet every floor in apps/web/src/palettes/derive.test.ts.
it("names each role under its contrast floor, on its weakest ground", () => {
  expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21);
  const clear = Object.fromEntries(
    PALETTE_ROLES.map((role) => [
      role,
      /^(canvas|surface|error|dusk)/.test(role) ? "#fff" : "#000",
    ]),
  );
  const readable = paletteSchemeSchema.parse(
    Object.fromEntries(Object.entries(clear).map(([role, hex]) => [role, hex + hex.slice(1)])),
  );
  const lined = { ...readable, "dusk-line": "#000000" };
  expect(contrastShortfalls(lined)).toEqual([]);
  const [short, ...others] = contrastShortfalls({
    ...lined,
    ink: "#666666",
    "surface-selected": "#eeeeee",
  });
  expect(others).toEqual([]);
  expect(short).toMatchObject({
    role: "ink",
    floor: 7,
    ground: { role: "surface-selected", wash: false },
  });
});
