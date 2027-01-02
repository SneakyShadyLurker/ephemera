import type { FigureHair, HairStyle } from "@ephemera/core";
import { clamp, mix, smooth } from "./model.ts";

/** What a cut and its styling ask of the growing guides. Lengths in metres, angles in radians. */
export interface Styling {
  /** Which way hair is combed over the scalp. */
  flow: "part" | "whorl" | "back" | "up";
  /** How far the front of parted hair is combed back from the face, 0 to 1. */
  sweep: number;
  /** Sideways lean of hair that is combed forward or back. */
  aside: number;
  /** How far the outermost hair stands off the skull once other hair lies beneath it. */
  body: number;
  /** Extra height near the roots, and how far along the hair it peaks. */
  lift: number;
  liftAt: number;
  /** The length over which hair bends towards where it is drawn. */
  bend: number;
  /** 0 falls as soon as it can, 1 stays the way it is combed. */
  hold: number;
  /** Tips that turn in towards the neck, or out where this is negative. */
  tuck: number;
  /** How much shorter the upper layers and the hair around the face are cut, 0 to 1. */
  layer: number;
  frame: number;
  /** Unevenness of the hem. */
  jag: number;
  /** Degrees from the front whose hair falls before the shoulder. */
  front: number;
  /** Heights on the head between which short sides grow into the length on top. */
  blendLine: readonly [number, number];
  /** Whether the back runs from short to long over all of its height, as clippers leave it. */
  graduated: boolean;
  /** Length at the sides beside what the cut's measurements say. */
  flanks: number;
  /** Share of the length on top that is left at the back of the head. */
  behind: number;
  /** How firmly short hair is brushed down onto the hair beneath it, 0 to 1. */
  lie: number;
  /** Angle to the skin of short hair, at the root and at the tip, on top and at the sides. */
  top: readonly [number, number];
  side: readonly [number, number];
  /** Short hair at the forehead rises this much more, then turns back over. */
  crest: number;
  /** A fringe that is parted and opens towards the cheekbones. */
  curtain: boolean;
  /** Strands that hold together in one wisp, and how closely their tips do, 0 to 1. */
  wisp: number;
  cling: number;
  /** Share of the neighbouring guides in a strand's path. Curls keep to their own. */
  blend: number;
}

const usual: Styling = {
  flow: "part",
  sweep: 0.5,
  aside: 0,
  body: 0.015,
  lift: 0.004,
  liftAt: 0.02,
  bend: 0.02,
  hold: 0,
  tuck: 0,
  layer: 0,
  frame: 0,
  jag: 0.012,
  front: 78,
  blendLine: [1.62, 1.68],
  graduated: true,
  flanks: 1,
  behind: 0.62,
  lie: 0.7,
  top: [0.85, 0.12],
  side: [0.42, 0.1],
  crest: 0,
  curtain: false,
  wisp: 16,
  cling: 0.72,
  blend: 0.8,
};

/** Cuts that are combed towards the face. Hair that has outgrown one is swept away from the eyes. */
const outgrown: Partial<Record<HairStyle, number>> = {
  "Caesar crop": 0.063,
  "Split pixie": 0.109,
  "High top": 0.13,
  "Buzz cut": 0.02,
  "Soft crop": 0.045,
  "Brush cut": 0.045,
  "Textured crop": 0.085,
  "Skater cut": 0.09,
  "Messy crop": 0.095,
};

/** What sets a named style apart, beyond the measurements its `FigureHair` already carries. */
const styles: Partial<Record<HairStyle, Partial<Styling>>> = {
  "Long straight": { cling: 0.6 },
  "Long layers": { layer: 0.42, frame: 0.4, tuck: 0.25 },
  "Sleek lob": { sweep: 0.34, jag: 0.004, body: 0.011, cling: 0.45, tuck: 0.12 },
  Bob: { sweep: 0.3, jag: 0.004, tuck: 0.6, cling: 0.5 },
  "Angled bob": { sweep: 0.14, tuck: 0.27, jag: 0.003, body: 0.016, front: 90, cling: 0.52 },
  "Blunt bob": { sweep: 0.17, body: 0.012, jag: 0.001, tuck: 0.04, wisp: 9, cling: 0.28 },
  "Braided bob": { sweep: 0.24, jag: 0.005, tuck: 0.19, front: 83 },
  "Curved bob": { sweep: 0.22, jag: 0.003, body: 0.023, tuck: 1.04, bend: 0.013, cling: 0.42 },
  "Wispy mullet": {
    sweep: 0.16,
    layer: 0.45,
    jag: 0.028,
    wisp: 31,
    cling: 0.9,
    front: -10,
    tuck: -0.31,
  },
  "Sleek mullet": {
    sweep: 0.9,
    lift: 0.002,
    body: 0.009,
    layer: 0.1,
    jag: 0.006,
    hold: 0.43,
    front: -10,
  },
  "Hime cut": { sweep: 0.12, body: 0.012, lift: 0.0025, jag: 0.0014, cling: 0.48, front: 69 },
  "Layered bob": { sweep: 0.3, layer: 0.36, jag: 0.012, tuck: 0.5 },
  "Flipped layers": { layer: 0.3, frame: 0.2, tuck: -0.5 },
  "Curtain bangs": { curtain: true, frame: 0.3 },
  "Wolf cut": { curtain: true, layer: 0.6, frame: 0.4, jag: 0.035, tuck: -0.25, cling: 0.85 },
  Shag: { layer: 0.55, frame: 0.35, jag: 0.035, cling: 0.85 },
  "Buzz cut": { flow: "whorl", behind: 1, lie: 0, top: [1.05, 0.95], side: [0.8, 0.7], cling: 0 },
  "Caesar crop": {
    flow: "whorl",
    top: [0.56, -0.08],
    side: [0.25, 0.07],
    behind: 0.44,
    lie: 0.92,
    blendLine: [1.638, 1.67],
    wisp: 13,
  },
  "Ivy League": {
    sweep: 0.82,
    crest: 0.28,
    top: [0.75, 0.02],
    side: [0.24, 0.03],
    lie: 0.88,
    blendLine: [1.628, 1.686],
  },
  "Split pixie": {
    curtain: true,
    sweep: 0.04,
    behind: 0.6,
    top: [0.65, -0.08],
    side: [0.43, 0.05],
    flanks: 1.3,
    cling: 0.85,
  },
  "Side pixie": {
    sweep: -0.39,
    behind: 0.57,
    top: [0.76, -0.07],
    side: [0.28, 0.01],
    blendLine: [1.626, 1.667],
    wisp: 23,
    cling: 0.87,
  },
  "Taper fade": {
    sweep: 0.59,
    top: [0.82, 0.04],
    side: [0.24, 0.1],
    blendLine: [1.604, 1.671],
    behind: 0.75,
    lie: 0.93,
  },
  "High top": {
    flow: "up",
    lie: 0,
    top: [1.5, 1.49],
    side: [0.51, 0.38],
    blendLine: [1.637, 1.67],
    graduated: false,
    behind: 1,
    wisp: 9,
    cling: 0.36,
  },
  "Textured crop": {
    lie: 0.3,
    flow: "whorl",
    aside: 0.25,
    top: [1.05, 0.12],
    side: [0.5, 0.2],
    wisp: 34,
    cling: 0.93,
    blendLine: [1.635, 1.675],
  },
  "Messy crop": {
    lie: 0.3,
    flow: "whorl",
    aside: 0.5,
    top: [1.2, 0.1],
    side: [0.6, 0.2],
    wisp: 34,
    cling: 0.94,
  },
  "Soft crop": { flow: "whorl", aside: 0.2, top: [0.9, 0.3], side: [0.45, 0.15] },
  "Brush cut": {
    flow: "up",
    lie: 0,
    behind: 0.8,
    top: [1.5, 1.42],
    side: [0.75, 0.55],
    wisp: 12,
    cling: 0.6,
  },
  "Skater cut": {
    behind: 1,
    flow: "whorl",
    aside: 0.55,
    top: [0.62, -0.05],
    side: [0.34, -0.02],
    flanks: 2.2,
    blendLine: [1.59, 1.66],
    wisp: 26,
    cling: 0.85,
  },
  Pixie: {
    behind: 0.85,
    sweep: 0.12,
    top: [0.75, -0.02],
    side: [0.36, 0.02],
    flanks: 1.45,
    wisp: 24,
    cling: 0.82,
  },
  Quiff: {
    flow: "back",
    blendLine: [1.64, 1.688],
    aside: 0.35,
    top: [0.95, 0.02],
    side: [0.3, 0.1],
    crest: 0.62,
  },
  Pompadour: {
    flow: "back",
    blendLine: [1.64, 1.69],
    behind: 0.52,
    top: [0.95, -0.08],
    side: [0.2, 0.0],
    crest: 0.85,
    wisp: 30,
    cling: 0.6,
  },
  "Slick back": {
    flow: "back",
    behind: 0.75,
    lie: 1,
    top: [0.42, -0.04],
    side: [0.16, 0],
    wisp: 30,
    cling: 0.8,
  },
  Undercut: {
    sweep: 0.75,
    top: [0.85, -0.02],
    side: [0.6, 0.4],
    crest: 0.25,
    graduated: false,
    blendLine: [1.651, 1.661],
  },
  Fade: {
    flow: "back",
    aside: 0.3,
    top: [1.05, 0.25],
    side: [0.6, 0.45],
    crest: 0.3,
    blendLine: [1.585, 1.682],
  },
  "Receding hairline": { flow: "back", top: [0.7, 0.05], side: [0.3, 0.08] },
  Thinning: { sweep: 0.4, top: [0.55, 0.02], side: [0.3, 0.08] },
  "Side part": { sweep: 0.55, top: [0.8, -0.04], side: [0.26, 0.04], crest: 0.22, cling: 0.75 },
  "Beach waves": { layer: 0.2, frame: 0.2, jag: 0.03, cling: 0.82 },
};

/** Metres from the crown down to the hem. Hair spends some of its length crossing the skull. */
export function drop(hair: FigureHair): number {
  const { length, style, curl, locks } = hair;
  const share = style === "Sleek lob" ? 0.67 : 0.86;
  const spring = locks ? 0 : 0.42 * curl ** 1.7;
  return length * share * (1 - spring);
}

export function stylingOf(hair: FigureHair): Styling {
  const { volume, mess, curl, parting, style, length, locks } = hair;
  const own =
    style === undefined || length > (outgrown[style] ?? Infinity) ? undefined : styles[style];
  const loose = locks ? 0 : curl;
  return {
    ...usual,
    flow: parting === "back" ? "back" : "part",
    // None of what is combed back comes forward again at the shoulder.
    front: parting === "back" ? -10 : usual.front,
    body: 0.006 + 0.017 * volume + 0.03 * smooth(0.3, 0.9, loose) * (0.4 + volume),
    lift: 0.001 + 0.012 * volume ** 1.5 + 0.012 * smooth(0.4, 0.9, loose),
    sweep: hair.fringe ? 0.05 : usual.sweep,
    jag: 0.004 + 0.026 * mess + 0.03 * smooth(0.3, 0.7, loose),
    cling: clamp(0.55 + 0.35 * mess, 0, 0.94),
    // Locs and small braids are heavy, and lie flat at once.
    ...(locks ? { body: 0.011, lift: 0.0035, bend: 0.024, jag: 0.03 } : {}),
    bend: length < 0.14 ? 0.012 : 0.02,
    blend: locks ? 0 : mix(0.85, 0.12, smooth(0.25, 0.75, loose)),
    ...own,
  };
}
