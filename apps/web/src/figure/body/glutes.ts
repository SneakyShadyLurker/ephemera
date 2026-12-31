import type { ButtShape, FigureIntimate } from "@ephemera/core";
import { random } from "./face.ts";
import { type BodyModel, clamp, mix, smooth } from "./model.ts";
import type { Person } from "./person.ts";
import { HIP, section } from "./sections.ts";

export type ButtMorph = FigureIntimate["butt"];

/**
 * Landmarks within the two outlines in sections.ts, in template mm.
 * The crown is measured from the lower attachment. Sweep moves the lower
 * pole sideways relative to the upper one. The fold rises by 'rise' over
 * 60 mm either side of its lowest point and disappears by 'end'.
 */
interface Cut {
  crown: number;
  sweep: number;
  apex: number;
  rise: number;
  end: number;
  /** Transverse section from the crown to the flank at equal intervals. */
  flank: readonly [1, number, number, number, 0];
}

const CUTS: Record<ButtShape, Cut> = {
  round: { crown: 93, sweep: 2, apex: 63, rise: 15, end: 130, flank: [1, 0.92, 0.64, 0.25, 0] },
  bubble: { crown: 99, sweep: 0, apex: 61, rise: 19, end: 134, flank: [1, 0.95, 0.69, 0.21, 0] },
  heart: { crown: 81, sweep: 14, apex: 64, rise: 20, end: 141, flank: [1, 0.94, 0.68, 0.28, 0] },
  pear: { crown: 76, sweep: 19, apex: 66, rise: 12, end: 150, flank: [1, 0.97, 0.8, 0.41, 0] },
  square: { crown: 89, sweep: 0, apex: 70, rise: 6, end: 140, flank: [1, 0.99, 0.88, 0.33, 0] },
  vShape: { crown: 98, sweep: -16, apex: 62, rise: 10, end: 115, flank: [1, 0.91, 0.61, 0.22, 0] },
  athletic: { crown: 94, sweep: -9, apex: 68, rise: 14, end: 124, flank: [1, 0.91, 0.53, 0.16, 0] },
  saggy: { crown: 69, sweep: 7, apex: 64, rise: 11, end: 148, flank: [1, 0.96, 0.76, 0.35, 0] },
  flat: { crown: 86, sweep: 0, apex: 67, rise: 6, end: 109, flank: [1, 0.95, 0.73, 0.31, 0] },
};

export const FOLD_AXIS = 0.06;

const bell = (u: number) => Math.exp(-u * u);

/** The coarse fold and the fine crease travel on the same material line.
 * A small side-to-side difference survives an edit to the silhouette. */
export function gluteLayout(b: ButtMorph, { seed, male }: Pick<Person, "seed" | "male">) {
  const cut = CUTS[b.shape];
  const next = random(seed ^ 0x7d93ad86);
  const tilt = (next() - 0.5) * 0.004;
  const balance = (next() - 0.5) * 0.003;
  const drape = Math.max(0, b.lowerFullness - b.upperFullness);
  const fold = 0.75 + 0.024 * b.lift - 0.011 * drape - 0.004 * male;
  const side = (sign: number) => ({
    fold: fold + sign * tilt,
    crown: fold + 0.001 * cut.crown + sign * tilt,
    projection: sign * balance,
  });
  return {
    side,
    left: side(1),
    right: side(-1),
    cut,
    arc: (cut.rise * 0.001) / FOLD_AXIS ** 2,
    end: cut.end * 0.001,
    depth: (0.002 + 0.005 * smooth(0.52, 1.48, b.lowerFullness)) * (1 - 0.22 * male),
  };
}

type Layout = ReturnType<typeof gluteLayout>;

/** The upper fan, hollow over the trochanter and lower pad share the
 * fitted pelvis. Limit outward change near the thigh to 9 mm at 96 cm. */
function flank(b: ButtMorph, y: number, level: number) {
  const upper = bell((y - 0.91) / 0.075);
  const lower = bell((y - 0.785) / 0.09);
  const dip = (b.hipDip - 0.22) * 0.011 * bell((y - 0.855) / 0.038);
  const outline = section(HIP[b.shape].rear, level) - section(HIP.round.rear, level);
  const breadth = (b.width - 1) * (0.009 * upper + 0.025 * lower);
  const slope = 0.015 * (b.upperFullness - b.lowerFullness) * (upper - lower);
  const delta = 0.106 * outline + breadth + slope - dip;
  return delta > 0 ? delta / (1 + delta / 0.009) : delta;
}

/** Each cheek has its own moving crown, medial return and lower roll.
 * The scan already supplies the neutral side contour. Use its difference
 * from the requested section so a wider pelvis doesn't add a second seat. */
function cheek(
  b: ButtMorph,
  layout: Layout,
  side: Layout["left"],
  x: number,
  y: number,
  level: number,
) {
  const { cut, arc, end, depth } = layout;
  const lower = smooth(side.crown + 0.045, side.crown - 0.055, y);
  const axis = 0.001 * (cut.apex + cut.sweep * (lower - 0.5)) + 0.018 * (b.width - 1);
  const radius = 0.093 + 0.027 * (b.width - 1) + 0.018 * (b.lowerFullness - 1) * lower;
  const outside = section(cut.flank, (x - axis) / radius);
  const inside = smooth(0, axis, x);
  const broad = outside * (0.31 + 0.69 * inside);
  const fold = side.fold + arc * (x - FOLD_AXIS) ** 2;
  const attachment = smooth(0.009, 0.043, x) * smooth(end, end - 0.055, x);
  const top = bell((y - side.crown - 0.047) / 0.056);
  const pad = bell((y - side.fold - 0.044) / 0.046);
  const relief =
    (0.034 + 0.043 * (b.projection - 1)) * section(HIP[b.shape].side, level) -
    0.03 * section(HIP.round.side, (1.04 - y) / 0.29);
  const dome = bell((x - axis) / (radius * 0.63)) * bell((y - side.crown) / 0.064);
  const contour =
    relief +
    (side.projection + 0.003 * b.projection) * dome +
    0.021 * (b.lowerFullness - 1) * pad +
    0.02 * (b.upperFullness - 1) * top;
  // A low projection reduces the whole posterior envelope including the
  // attachment. Reducing the pads alone leaves the spine proud of them.
  const inset = Math.min(0, contour);
  const out = Math.max(0, contour);
  const envelope = (outside * inset) / (1 - inset / 0.019);
  const fullness = (broad * out) / Math.hypot(1, out / 0.029);
  // Turn in toward the sacral attachment by growing the inner face of
  // each side. Above the cleft the upper fans meet in a continuous
  // slope. Carrying the channel upward would leave a hole at the root.
  const sacrum = smooth(0.875, 0.938, y);
  const returnBand = smooth(0.747, 0.799, y) * (1 - sacrum);
  const roll = smooth(0.0015, 0.016, x);
  const under = 0.004 * b.lowerFullness * bell((y - 0.803) / 0.041);
  const medial = (0.005 + 0.004 * b.cleftDepth + under) * bell((x - 0.017) / 0.024) * returnBand;
  // A high, supported seat rolls away from the thigh sooner. A lower
  // pad carries more weight directly above the attachment.
  const load = 1.32 + 0.64 * (b.lowerFullness - b.upperFullness);
  const overhang = bell((y - fold - 0.034) / 0.032) * attachment;
  const tuck = bell((y - fold) / 0.019) * attachment;
  const volume =
    envelope +
    fullness * mix(roll, 1, sacrum) +
    medial * roll +
    depth * (load * overhang - 0.83 * tuck);
  const lift = broad * roll * b.lift * 0.018 * (0.45 * top + pad) - depth * overhang;
  // Compress the horizontal spacing smoothly. Each side keeps a positive
  // fraction of its own distance to the middle, even on a narrow scan.
  const close = ((0.51 + 0.21 * b.cleftDepth) * returnBand) / (1 + (x / 0.033) ** 3);
  return { volume, lift, close };
}

export function sculptButtocks(
  { template, skinCount }: BodyModel,
  rest: Float32Array,
  b: ButtMorph,
  person: Pick<Person, "seed" | "male">,
  tapeConfidence: number,
  hipCm: number,
): void {
  const layout = gluteLayout(b, person);
  const scale = clamp(hipCm / 96, 0.8, 1.35);
  const breadth = scale * mix(1, 0.55, tapeConfidence);
  const projection = scale * mix(1, 0.76, tapeConfidence);
  const crest = 1.04 + 0.028 * b.lift;
  for (let i = 0; i < skinCount * 3; i += 3) {
    const x = Math.abs(template[i]!);
    const y = template[i + 1]!;
    const z = template[i + 2]!;
    if (y < 0.64 || y > 0.995 || x > 0.24 || z > 0.09) continue;
    const sign = Math.sign(template[i]!);
    // Carry the asymmetry continuously across the shared sacral surface.
    const side =
      x < 0.012 ? layout.side(sign * smooth(0, 0.012, x)) : sign > 0 ? layout.left : layout.right;
    const support = smooth(0.64, 0.7, y) * smooth(0.995, 0.95, y) * smooth(0.24, 0.2, x);
    const level = (crest - y) / (crest - side.fold);
    if (z < -0.022) {
      const back = smooth(-0.022, -0.077, z) * support;
      const { volume, lift, close } = cheek(b, layout, side, x, y, level);
      rest[i]! *= 1 - close * back;
      rest[i + 1]! += lift * scale * back;
      rest[i + 2]! -= volume * projection * back;
    }
    const lateral = smooth(0.085, 0.138, x) * smooth(0.09, -0.01, z) * support;
    if (lateral > 0) rest[i]! += sign * flank(b, y, level) * breadth * lateral;
  }
}
