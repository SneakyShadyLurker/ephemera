import type { CastSheetEntry } from "../cast/register.ts";

/*
 * What a figure is built from: numbers a body model takes, read from the words
 * of a cast sheet's fixed record. Character data only, never chat content: a
 * figure shows who the card describes, not what a chat has made of them.
 */

/** What the body model covers. Its scans are of adults alone, so nobody younger is ever built. */
export const FIGURE_RANGE = {
  age: [18, 90],
  /** Centimetres. */
  height: [145, 205],
  /** Kilograms over height in metres squared. */
  bmi: [15, 55],
  /** Centimetres, where the card states them. */
  waist: [50, 170],
  hips: [70, 170],
  /** Millilitres on each side. */
  breast: [80, 1600],
} as const;

/** The groups the face model names, in its order; a person can be a share of several. */
export const FIGURE_GROUPS = ["middleEastern", "asian", "white", "black"] as const;
export type FigureGroup = (typeof FIGURE_GROUPS)[number];

/** Measures of a face, each in standard deviations from the typical one. */
export const FACE_TRAITS = [
  "faceWidth",
  "faceLength",
  "jawWidth",
  "chinWidth",
  "cheekbones",
  "noseWidth",
  "noseLength",
  "noseTilt",
  "lips",
  "mouthWidth",
  "eyeSize",
  "eyeTilt",
] as const;
export type FaceTrait = (typeof FACE_TRAITS)[number];

/** Linear RGB, 0 to 1. */
export type Rgb = readonly [red: number, green: number, blue: number];

export type HairTie = "loose" | "ponytail" | "bun" | "braid" | "twintails" | "braids";
export type HairParting = "middle" | "side" | "back";

export interface FigureHair {
  /** Metres from root to tip along the crown; 0 is bald. */
  length: number;
  /** The same at the sides and the nape, for a cut that is shorter there. */
  sides: number;
  /** 0 straight, 1 tight coils. */
  curl: number;
  /** 0 fine and flat, 1 thick and full. */
  volume: number;
  /** 0 combed, 1 tousled. */
  mess: number;
  tie: HairTie;
  parting: HairParting;
  fringe: boolean;
  /** Matted strands, as in dreadlocks. */
  locks: boolean;
  root: Rgb;
  tip: Rgb;
}

export type FigureBeard = "none" | "stubble" | "moustache" | "goatee" | "short" | "full";

/** One line of what the figure rests on, for the page to list. */
export interface FigureFact {
  key: "age" | "height" | "weight" | "build" | "bust" | "skin" | "face" | "eyes" | "hair";
  /** What the figure uses, in words. */
  value: string;
  /** `card`: the card says so. `estimate`: the card is silent or vague, so it is a typical value. */
  from: "card" | "estimate";
}

export interface FigureSpec {
  /** 0 a woman's body statistics, 1 a man's, 0.5 between them. */
  male: number;
  age: number;
  /** Centimetres. */
  height: number;
  /** Kilograms. */
  weight: number;
  /** 0 sedentary to 4 athlete: how much of the weight is muscle. */
  activity: number;
  /** Centimetres beside what is typical for the weight. */
  waist: number;
  hips: number;
  /** Stated girths in centimetres, which hold whatever is typical; null without any. */
  girths: { waist: number; hips: number; exact: boolean } | null;
  /** Millilitres on each side; 0 for a man's chest. */
  breast: number;
  groups: Readonly<Record<FigureGroup, number>>;
  face: Readonly<Partial<Record<FaceTrait, number>>>;
  skin: {
    /** 0 very fair, 1 very deep. */
    tone: number;
    /** 0 none, 1 covered. */
    freckles: number;
    /** A colour no human skin has, for one who is not human. */
    tint: Rgb | null;
  };
  eyes: { inner: Rgb; outer: Rgb };
  hair: FigureHair;
  beard: FigureBeard;
  /** Picks the features no word settles, the same ones every time. */
  seed: number;
  facts: readonly FigureFact[];
}

/** Why there is no figure of someone: no age that is clearly an adult's, or one below it. */
export type FigureRefusal = "age_unknown" | "under_age";

export type FigureReading = { ok: true; spec: FigureSpec } | { ok: false; reason: FigureRefusal };

/** What a figure reads of a sheet's entry. */
export type FigureSubject = Pick<CastSheetEntry, "anchor">;
