import { DRESSING_LIMITS, type FigureHair, type HairStroke, type HairStyle } from "@ephemera/core";
import { clamp, long, smooth } from "./model.ts";
import { SKULL } from "./scalp.ts";
import { add, sub, type Vec } from "./vec.ts";

export const PIN_LENGTH = 0.04;

/** Named cuts and hand styling use the same operations on the same roots.
 * Operations are ordered. A release can undo a pin without undoing a trim. */
interface Recipe {
  section?: "upper" | "temples";
  gather?: "fold" | "rosettes" | "loose" | "cascade";
  twist?: number;
  tendrils?: number;
  wrap?: boolean;
}

const recipes: Partial<Record<HairStyle, Recipe>> = {
  "Half-up": { section: "upper" },
  "Pinned waves": { section: "temples", twist: 0.8, tendrils: 0.007 },
  "French twist": { gather: "fold", twist: 1.15 },
  "Waterfall ponytail": {
    gather: "cascade",
    section: "upper",
    twist: 0.45,
    wrap: true,
    tendrils: 0.004,
  },
  "Crown updo": { gather: "rosettes", twist: 1.45, tendrils: 0.003 },
  "Romantic bun": { gather: "loose", twist: 0.86, tendrils: 0.011 },
  "Messy bun": { tendrils: 0.007 },
  "Sleek ponytail": { wrap: true },
};
const plain: Recipe = {};
export function recipeFor(hair: FigureHair): Recipe {
  return hair.style && hair.tie !== "loose" ? (recipes[hair.style] ?? plain) : plain;
}

export function looseSection(recipe: Recipe, [x, y, z]: Vec, variation: number) {
  if (recipe.section === "temples") return z < 0.027 || Math.abs(x) < 0.028 || y < 1.606;
  if (recipe.section === "upper")
    return (
      y <
      (recipe.gather === "cascade"
        ? 1.613 - 0.026 * smooth(-0.05, 0.05, z)
        : 1.632 + 0.023 * smooth(-0.055, 0.087, z)) +
        0.014 * variation +
        0.0014 * Math.sin(330 * z + 137 * x)
    );
  return false;
}

/** One representative coordinate, stable across fits and rebuilds. */
export function rootSite(t: Vec): Vec {
  const v = sub(t, SKULL);
  return [Math.round(v[0] * 1000), Math.round(v[1] * 1000), Math.round(v[2] * 1000)];
}

export function dressingAt(hair: FigureHair, t: Vec, plait?: readonly Vec[]) {
  let trim = 1,
    curl = 0,
    comb = 0,
    mist = 0,
    pin: HairStroke | undefined,
    released = false;
  let pull: Vec = [0, 0, 0];
  const at = rootSite(t);
  for (const stroke of hair.dressing?.strokes ?? []) {
    // A brush or curling iron bends a woven tail once, at the strength
    // felt by its closest member. Cuts, clips and releases stay local.
    let d = long(...sub(at, stroke.root));
    if (plait) {
      if (stroke.tool !== "curl" && stroke.tool !== "comb" && stroke.tool !== "brush") continue;
      for (const site of plait) d = Math.min(d, long(...sub(site, stroke.root)));
    }
    if (d >= stroke.radius) continue;
    const gain = stroke.strength * smooth(1, 0.28, d / stroke.radius);
    switch (stroke.tool) {
      case "cut":
        trim *= 1 - 0.88 * gain;
        break;
      case "curl":
        curl += gain * (1 - curl);
        comb *= 1 - gain;
        break;
      case "comb":
      case "brush":
        if (stroke.tool === "comb") {
          comb += gain * (1 - comb);
          curl *= 1 - gain;
        }
        pull = add(pull, stroke.pull, gain * 0.001);
        break;
      case "release":
        if (gain > 0.12) {
          pin = undefined;
          released = true;
          pull = add(pull, stroke.pull, gain * 0.001);
        }
        break;
      case "tie":
      case "pin":
        if (gain > 0.12) {
          pin = stroke;
          released = false;
        }
        break;
      case "mist":
        mist += gain * (1 - mist);
        break;
    }
  }
  const span = long(...pull);
  const limit = DRESSING_LIMITS.pull * 0.001;
  if (span > limit) pull = add([0, 0, 0], pull, limit / span);
  return { at, trim: clamp(trim, 0.02, 1), curl, comb, mist, pin, released, pull };
}
export type Dressing = ReturnType<typeof dressingAt>;
