import type { Rgb } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { backdropOf, toned, untoned } from "./tone.ts";

describe("the backdrop", () => {
  it.each<[string, Rgb]>([
    ["a dark page", [0.011, 0.012, 0.019]],
    ["a pale page", [0.74, 0.75, 0.79]],
    ["a warm page", [0.6, 0.47, 0.31]],
  ])("comes out of the toning as %s went in", (_, wanted) => {
    toned(untoned(wanted)).forEach((value, i) => {
      expect(Math.abs(value - (wanted[i] ?? 0))).toBeLessThan(0.004);
    });
  });

  it("is lighter in the middle on a dark page, and falls off on a pale one", () => {
    const light = ({ 0: r, 1: g, 2: b }: Rgb) => r + g + b;
    const night = backdropOf([26, 27, 38], [192, 202, 245], true);
    const day = backdropOf([225, 226, 231], [52, 59, 88], false);
    expect(light(night.centre)).toBeGreaterThan(light(night.edge));
    expect(light(day.centre)).toBeGreaterThan(light(day.edge));
    expect(light(day.edge)).toBeGreaterThan(light(night.centre));
  });
});
