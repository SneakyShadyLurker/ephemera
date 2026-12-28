import type { Rgb } from "@ephemera/core";
import type { DensePortrait } from "../dense.ts";

export interface Colours {
  skin?: { tone: number; undertone: number; sample: Rgb };
  hair?: { root: Rgb; tip: Rgb; sample: Rgb };
}

export const THUMB = 144;

export interface Face {
  /** Random, scan-local control identity, never derived from pixels. */
  id: string;
  /** The 100 neutral GNM Head v4 identity coefficients persisted when applied. */
  coefficients: readonly number[];
  portrait: DensePortrait;
  /** A square crop for choosing the right sitter. No URL or durable copy. */
  thumbnail: Uint8ClampedArray<ArrayBuffer>;
  size: number;
  colours: Colours;
}

export type Failure =
  | "missing"
  | "changed"
  | "network"
  | "signedOut"
  | "timeout"
  | "model"
  | "none"
  | "small"
  | "unclear"
  | "turned";
export type Stage = "loading" | "finding" | "measuring" | "colours";
export interface Input {
  png: Blob;
  wasm: ArrayBuffer;
  model: ArrayBuffer;
  head: ArrayBuffer;
}
export type Reply =
  { stage: Stage } | { failure: Failure } | { faces: Face[]; colourFailure: boolean };
