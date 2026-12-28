import type { Rgb } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { cutaway } from "./room.ts";
import { backdropOf, toned, untoned } from "./tone.ts";

describe("the backdrop", () => {
  it("keeps the desk in view on a long pullback but clears the chair when looking through it", () => {
    // The turned preset, three steps farther out, then just inside the desk wall.
    for (const distance of [4.89, 4.89 * 1.25 ** 3, 16]) {
      const eye = { x: distance * Math.sin(0.21), y: 1.16, z: distance * Math.cos(0.21) };
      expect(cutaway(eye)).toEqual([false, false, true, false]);
    }
    expect(cutaway({ x: 3.28, y: 0.85, z: -1.01 })).toEqual([false, false, false, true]);
  });

  it("opens each side as the camera reaches the back of its plaster or window", () => {
    // Room-local positions at the window, at maximum zoom-out and in a high corner view.
    expect(cutaway({ x: -3.35, y: 1.39, z: 15.8 })).toEqual([false, true, true, false]);
    expect(cutaway({ x: 3.75, y: 1.46, z: 17.59 })).toEqual([false, false, true, true]);
    expect(cutaway({ x: 9.53, y: 15.31, z: -4.84 })).toEqual([true, false, false, true]);
  });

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
