import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { type CastAnchor, emptyCastAnchor, type FigureSpec, readFigure } from "@ephemera/core";
import { readHeadBasis } from "./body/dense.ts";
import { type BodyModel, readModel } from "./body/model.ts";
import { readFile } from "./body/packing.ts";
import { atOnce } from "./body/work.ts";
import { anchorOnSurfaceWork } from "./render/nipples.ts";
import type { Engine, Shape } from "./sim/engine.ts";

/** A packed model of the shipped assets, as a tab reads it. */
export const shippedFile = (name: "body" | "head" | "prediction") =>
  // A copy of its own, so that its arrays start on whole words.
  readFile(
    Uint8Array.from(gunzipSync(readFileSync(join(import.meta.dirname, `assets/${name}.gnm`))))
      .buffer,
  );

export const shippedModel = (): BodyModel =>
  atOnce(readModel(shippedFile("body"), atOnce(readHeadBasis(shippedFile("head")))));

/** The figure of someone with these looks, 28 unless they say otherwise. */
export function specOf(
  looks: Partial<CastAnchor>,
  gender: CastAnchor["gender"] = "female",
): FigureSpec {
  return readFigure({ anchor: { ...emptyCastAnchor("Mara Battin", gender), age: "28", ...looks } });
}

export const CURVY = specOf({
  age: "30",
  height: "168cm",
  weight: "74kg",
  build: "curvy",
  breasts: "EU 75E, relaxed",
});
export const MAN = specOf({ age: "30", height: "176cm", weight: "76kg" }, "male");

/** Calculates each body once: a woman takes about half a second, a man a fifth. */
export function wardrobe(engine: Engine): (spec: FigureSpec) => Shape {
  const built = new Map<string, Shape>();
  return (spec) => {
    const key = JSON.stringify(spec);
    const shape = built.get(key) ?? atOnce(engine.build(spec));
    built.set(key, shape);
    return shape;
  };
}

export const anchorOnSurface = (...args: Parameters<typeof anchorOnSurfaceWork>) =>
  atOnce(anchorOnSurfaceWork(...args));
