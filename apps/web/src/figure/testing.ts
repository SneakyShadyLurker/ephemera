import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { type CastAnchor, emptyCastAnchor, type FigureSpec, readFigure } from "@ephemera/core";
import type * as THREE from "three/webgpu";
import { type BodyModel, readModel } from "./body/model.ts";
import { readFile } from "./body/packing.ts";
import { atOnce } from "./body/work.ts";

/** The shipped body model, as a tab reads it. */
export function shippedModel(): BodyModel {
  const file = gunzipSync(readFileSync(join(import.meta.dirname, "assets/body.gnm")));
  // A copy of its own, so that its arrays start on whole words.
  return atOnce(readModel(readFile(Uint8Array.from(file).buffer)));
}

/** The figure of someone with these looks, 28 unless they say otherwise. */
export function specOf(
  looks: Partial<CastAnchor>,
  gender: CastAnchor["gender"] = "female",
): FigureSpec {
  return readFigure({ anchor: { ...emptyCastAnchor("Mara Battin", gender), age: "28", ...looks } });
}

/** As much of a renderer as making and dropping a buffer asks for. Needs a `GPUBufferUsage`. */
export const fakeRenderer = () =>
  ({
    backend: {
      device: { createBuffer: () => ({ destroy: () => undefined }) },
      get: () => ({}),
    },
  }) as unknown as THREE.WebGPURenderer;
