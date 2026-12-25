import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { type CastAnchor, emptyCastAnchor, type FigureSpec, readFigure } from "@ephemera/core";
import { type BodyModel, readModel } from "./body/model.ts";
import { atOnce } from "./body/work.ts";

/** The shipped body model, as a tab reads it. */
export function shippedModel(): BodyModel {
  const file = gunzipSync(readFileSync(join(import.meta.dirname, "assets/body.bin")));
  // A copy of its own, so that its arrays start on whole words.
  return atOnce(readModel(Uint8Array.from(file).buffer));
}

/** The figure of someone with these looks, 28 unless they say otherwise. */
export function specOf(
  looks: Partial<CastAnchor>,
  gender: CastAnchor["gender"] = "female",
): FigureSpec {
  const anchor = { ...emptyCastAnchor("Mara Battin", gender), age: "28", ...looks };
  const reading = readFigure({ anchor });
  if (!reading.ok) throw new Error(reading.reason);
  return reading.spec;
}
