import {
  DRESSING_LIMITS,
  dyeFor,
  dyeStops,
  type FigureHair,
  type HairStroke,
  type HairStyle,
  type Rgb,
} from "@ephemera/core";
import { clamp, long, mix, smooth } from "./model.ts";
import { SKULL } from "./scalp.ts";
import { add, sub, type Vec } from "./vec.ts";

export const PIN_LENGTH = 0.04;

/** Named cuts and hand styling use the same operations on the same roots.
 * Operations are ordered. A release can undo a pin without undoing a trim. */
interface Recipe {
  section?: "upper" | "temples";
  gather?: "fold" | "rosettes" | "loose" | "cascade" | "twins" | "braided";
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
  "Warrior ponytail": { wrap: true, twist: 0.68 },
  "Side ponytail": { tendrils: 0.005, twist: 0.25 },
  "Double buns": { gather: "twins", twist: 0.52 },
  "Braided bun": { gather: "braided", twist: 0.85 },
  "Side braid": { tendrils: 0.004 },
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

function influence(stroke: HairStroke, distance: number) {
  return distance >= stroke.radius
    ? 0
    : stroke.strength * smooth(1, 0.28, distance / stroke.radius);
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
    const gain = influence(stroke, d);
    if (!gain) continue;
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

/** Two linear colour stops per guide. Template coordinates keep a section
 * in place across changes of pose, hair length and head proportions. */
export function colourLocks(sites: Int16Array, stops: Float32Array, hair: FigureHair, clay?: Rgb) {
  const dye = hair.dye ?? dyeFor();
  const strokes = clay ? [] : (hair.dressing?.strokes?.filter((s) => s.tool === "dye") ?? []);
  for (let i = 0; i < sites.length; i += 3) {
    const x = sites[i]!,
      y = sites[i + 1]!,
      z = sites[i + 2]!;
    const lock = i / 3;
    const seed = (Math.imul(x * 139 + y * 73 + z * 359, 0x9e3779b1) >>> 0) / 2 ** 32;
    const outer = smooth(-15, 58, y);
    let amount = 1,
      shift = 0;
    switch (dye.pattern) {
      case "Balayage":
        shift = (seed - 0.5) * 0.43 + (1 - outer) * 0.24;
        amount = (0.45 + 0.55 * seed) * (0.55 + 0.45 * outer);
        break;
      case "Highlights":
        amount = smooth(0.6, 0.8, seed) * (0.32 + 0.68 * outer);
        break;
      case "Lowlights":
        amount = smooth(0.55, 0.8, seed) * (1 - 0.55 * outer);
        break;
      case "Split":
        amount = smooth(-3, 3, x);
        break;
      case "Fringe":
        amount = smooth(32, 48, z) * smooth(65, 49, Math.abs(x));
        break;
      case "Underlayer":
        amount = smooth(23, -5, y);
        break;
    }
    const [start, end] = dyeStops(dye, shift);
    const index = lock * 8;
    for (let k = 0; k < 3; k++) {
      stops[index + k] = (clay ?? hair.root)[k]!;
      stops[index + 4 + k] = clay ? clay[k]! : mix(hair.root[k]!, hair.tip[k]!, amount);
    }
    stops[index + 3] = start;
    stops[index + 7] = end;
    for (const stroke of strokes) {
      const gain = influence(
        stroke,
        long(x - stroke.root[0], y - stroke.root[1], z - stroke.root[2]),
      );
      if (!gain) continue;
      for (let k = 0; k < 3; k++) {
        const colour = stroke.colour[k]!;
        stops[index + k] = mix(stops[index + k]!, colour, gain);
        stops[index + 4 + k] = mix(stops[index + 4 + k]!, colour, gain);
      }
    }
  }
}
