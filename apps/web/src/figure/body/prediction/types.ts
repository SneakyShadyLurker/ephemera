import type { PortraitDetails, Rgb } from "@ephemera/core";
import type { DensePortrait } from "../dense.ts";

export interface Colours {
  details?: PortraitDetails;
  skin?: { tone: number; undertone: number; sample: Rgb };
  hair?: { root: Rgb; tip: Rgb; sample: Rgb };
}

export const THUMB = 144;

export interface Face {
  /** Random, scan-local control identity, never derived from pixels. */
  id: string;
  /** Single-photo assignment key when this is a joint fit. */
  primaryKey?: string;
  /** The 170 neutral GNM Head v4 identity coefficients persisted when applied. */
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
  | "referenceChanged"
  | "duplicate"
  | "network"
  | "signedOut"
  | "timeout"
  | "model"
  | "none"
  | "small"
  | "unclear"
  | "turned"
  | "image";
export type Stage = "loading" | "finding" | "measuring" | "colours" | "pairing";
export const MAX_VIEWS = 5;
export interface Reference {
  earlier?: readonly { image: Blob; key: string }[];
  image: Blob;
  primaryKey: string;
}
export interface Input {
  png: Blob;
  reference?: Reference;
  wasm: ArrayBuffer;
  model: ArrayBuffer;
  head: ArrayBuffer;
}
export type Reply =
  { stage: Stage } | { failure: Failure } | { faces: Face[]; colourFailure: boolean };
