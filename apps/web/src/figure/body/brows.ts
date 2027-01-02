import { type FigureSpec, faceValues } from "@ephemera/core";
import { random } from "./face.ts";
import { type BodyModel, clamp, inRegion, LIDS } from "./model.ts";

/** Brow hairs and lashes: where each one grows and which way it lies. */
export interface Lashes {
  lids: Lid[];
  arch: readonly [inner: number, height: number, curve: number, tail: number];
  fullness: readonly [thickness: number, density: number, balance: number];
  /** Neighbours in the orbital skin, excluding the constrained lid margins. */
  folds: ReadonlyMap<number, readonly number[]>;
  count: number;
  /** Three skin vertices and their weights for each root. */
  root: Uint32Array;
  weight: Float32Array;
  /** Six numbers each: the first direction, length, bend and radius. */
  shape: Float32Array;
  kind: Uint8Array;
}
export const BROW = 0;
export const UPPER_LASH = 1;
const LOWER_LASH = 2;

export interface Lid {
  upper: number[];
  lower: number[];
}

/** Spread boundary values through the orbital skin without crossing the slit. */
export function softenFolds(folds: Lashes["folds"], field: Float32Array) {
  const next = new Float32Array(field.length);
  for (let pass = 0; pass < 14; pass++) {
    for (const [v, adjacent] of folds) {
      let sum = 0;
      for (const u of adjacent) sum += field[u]!;
      next[v] = (0.93 * sum) / adjacent.length;
    }
    for (const v of folds.keys()) field[v] = next[v]!;
  }
}

/** Vertical correction in metres per unit of blink, relative to relaxed lids.
 * The shared GNM closure can leave a gap or overshoot on a fitted face.
 * Meet at the same horizontal position on the opposite lid, with the upper
 * lid doing most of the work. Ease the correction into the surrounding skin. */
export function fitBlink(model: BodyModel, skin: Float32Array, { lids, folds }: Lashes) {
  const { closed, skinCount } = model;
  const shut = (v: number, axis: number) =>
    skin[4 * v + axis]! + (1 - LIDS) * closed.values[3 * v + axis]! * closed.step;
  const x = (v: number) => Math.abs(shut(v, 0));
  const y = (v: number) => shut(v, 1);
  const correction = new Float32Array(skinCount);
  function meet(path: number[], opposite: number[], high: boolean) {
    for (let i = 1; i < path.length - 1; i++) {
      const v = path[i]!;
      let j = 1;
      while (j < opposite.length - 1 && x(opposite[j]!) < x(v)) j++;
      const a = opposite[j - 1]!,
        b = opposite[j]!;
      const w = clamp((x(v) - x(a)) / Math.max(1e-8, x(b) - x(a)), 0, 1);
      const target = (1 - w) * y(a) + w * y(b) + (high ? -0.00014 : 0.00014);
      correction[v] = (clamp(target - y(v), -0.004, 0.004) * (high ? 0.8 : 0.2)) / (1 - LIDS);
    }
  }
  for (const { upper, lower } of lids) {
    meet(upper, lower, true);
    meet(lower, upper, false);
  }
  softenFolds(folds, correction);
  return correction;
}

/** Ordered paths around the exterior cut of each GNM eye socket. */
function eyelids(model: BodyModel): Lid[] {
  const {
    template,
    skinQuads,
    facial: { vertices, lining },
  } = model;
  const inside = new Set<number>();
  const eye = inRegion(model, "eye_sockets");
  for (let i = 0; i < lining.length; i++)
    if (lining[i] && eye(vertices[i]!)) inside.add(vertices[i]!);
  const margin = new Set<number>();
  for (let i = 0; i < skinQuads.length; i++) {
    const a = skinQuads[i]!;
    const b = skinQuads[(i & ~3) + ((i + 1) & 3)]!;
    if (inside.has(a) && !inside.has(b)) margin.add(b);
    if (inside.has(b) && !inside.has(a)) margin.add(a);
  }
  const x = (v: number) => Math.abs(template[3 * v]!);
  const y = (v: number) => template[3 * v + 1]!;
  return [1, -1].map((side) => {
    const points = [...margin]
      .filter((v) => template[3 * v]! * side > 0)
      .sort((a, b) => x(a) - x(b));
    const inner = points[0]!,
      outer = points.at(-1)!;
    const upper = [inner],
      lower = [inner];
    for (const v of points.slice(1, -1)) {
      const t = (x(v) - x(inner)) / (x(outer) - x(inner));
      (y(v) > y(inner) + t * (y(outer) - y(inner)) ? upper : lower).push(v);
    }
    upper.push(outer);
    lower.push(outer);
    return { upper, lower };
  });
}

// Template millimetres. Use the same curve to seat the hair roots and
// to infer their four independent offsets from a portrait.
export const brow = {
  start: (gap: number) => 11.8 + 2.3 * gap,
  end: 52.3,
  height: 1616,
  lift: 2.6,
  arch: 5.7,
  bend: 1.9,
  drop: 4.2,
  tail: 3.75,
  balance: 1.2,
  crest: (s: number) => Math.sin(Math.PI * (s * 0.78 + 0.06)),
  outer: (s: number) => Math.max(0, s - 0.68) / 0.32,
};

/** Template centreline in metres, shared by hairs and piercings. */
export function browPoint(
  [inner, height, arch, tail]: Lashes["arch"],
  balance: number,
  side: number,
  s: number,
) {
  return [
    side * (inner + (brow.end * 0.001 - inner) * s),
    height + balance * side + arch * brow.crest(s) - brow.drop * 0.001 * brow.outer(s) + tail * s,
  ] as const;
}

export function lashes(
  model: BodyModel,
  person: Pick<FigureSpec, "seed" | "face" | "faceVariation">,
): Lashes {
  const traits = faceValues(person);
  const thickness = clamp(1 + 0.26 * traits.browThickness, 0.38, 1.74);
  const density = clamp(1 + 0.29 * traits.browDensity, 0.34, 1.5);
  const hairs = Math.round(610 * density * Math.sqrt(thickness));
  const inner = brow.start(traits.browGap);
  const arch = brow.arch + brow.bend * traits.browArch;
  const balance = brow.balance * traits.browBalance;
  // An extremely low, flat, asymmetric brow must still clear both lids.
  const height = Math.max(
    1614 + Math.abs(balance) - 0.8 * arch,
    brow.height + brow.lift * traits.browHeight,
  );
  const tail = Math.max(
    1608 + Math.abs(balance) + brow.drop - height - arch * brow.crest(1),
    brow.tail * traits.browTail,
  );
  const curve: Lashes["arch"] = [inner * 0.001, height * 0.001, arch * 0.001, tail * 0.001];
  const { template: T, skinQuads: Q } = model;
  const root: number[] = [];
  const weight: number[] = [];
  const shape: number[] = [];
  const kind: number[] = [];
  let next = random(person.seed);
  const spread = () => next() + next() - 1;
  const put = (
    hit: { v: readonly number[]; w: readonly number[] },
    direction: readonly [number, number, number],
    length: number,
    bend: number,
    radius: number,
    type: number,
  ) => {
    const l = Math.hypot(...direction);
    root.push(...hit.v);
    weight.push(...hit.w);
    shape.push(...direction.map((x) => x / l), length, bend, radius);
    kind.push(type);
  };

  const near = inRegion(
    model,
    "left_brow_region",
    "right_brow_region",
    "middle_brow_region",
    "left_orbital_region",
    "right_orbital_region",
  );
  const faces: number[] = [];
  for (let q = 0; q < Q.length; q += 4) {
    if ([0, 1, 2, 3].some((i) => near(Q[q + i]!))) faces.push(q);
  }
  // The triangles that face forward, six numbers each: a corner and the two edges from it, seen from the front.
  const corners: (readonly [number, number, number])[] = [];
  const flat: number[] = [];
  // The face is sampled at far more points than there are orbital triangles.
  // Bin in template space so changing the brow curve is cheap.
  const bins = new Map<number, number[]>();
  const cell = (x: number) => Math.floor(x * 200);
  const key = (x: number, y: number) => x + 128 * y;
  for (const q of faces) {
    for (let s = 0; s < 2; s++) {
      const [a, b, c] = [Q[q]!, Q[q + 1 + s]!, Q[q + 2 + s]!];
      const [ax, ay] = [T[3 * a]!, T[3 * a + 1]!];
      const [bx, by] = [T[3 * b]! - ax, T[3 * b + 1]! - ay];
      const [cx, cy] = [T[3 * c]! - ax, T[3 * c + 1]! - ay];
      if (bx * cy - cx * by <= 1e-10) continue;
      for (let x = cell(ax + Math.min(0, bx, cx)); x <= cell(ax + Math.max(0, bx, cx)); x++) {
        for (let y = cell(ay + Math.min(0, by, cy)); y <= cell(ay + Math.max(0, by, cy)); y++) {
          const bin = key(x, y);
          const list = bins.get(bin) ?? [];
          list.push(corners.length);
          bins.set(bin, list);
        }
      }
      corners.push([a, b, c]);
      flat.push(ax, ay, bx, by, cx, cy);
    }
  }
  const seen = Float64Array.from(flat);
  /** The skin straight behind a point of the face. */
  const behind = (x: number, y: number) => {
    for (const i of bins.get(key(cell(x), cell(y))) ?? []) {
      const o = 6 * i;
      const px = x - seen[o]!;
      const py = y - seen[o + 1]!;
      const bx = seen[o + 2]!;
      const by = seen[o + 3]!;
      const cx = seen[o + 4]!;
      const cy = seen[o + 5]!;
      const d = bx * cy - cx * by;
      const u = (px * cy - cx * py) / d;
      const v = (bx * py - px * by) / d;
      if (u >= 0 && v >= 0 && u + v <= 1) return { v: corners[i]!, w: [1 - u - v, u, v] };
    }
    return null;
  };
  for (const side of [1, -1]) {
    next = random(person.seed ^ (side * 0x38b293));
    for (let i = 0; i < hairs; i++) {
      const s = next() ** 0.9;
      const t = spread() * 0.92;
      const half = 0.0048 * (1 - s) ** 0.55 * (0.58 + 0.42 * Math.min(1, s * 7)) + 0.0009;
      const [x, y] = browPoint(curve, balance * 0.001, side, s);
      const hit = behind(x, y + t * half * thickness);
      if (hit === null) continue;
      // Softly feather inner brow heads with slightly shorter upright hairs.
      const innerFeather = 0.68 + 0.32 * Math.min(1, s * 5.5);
      const up = s < 0.22 ? 1.12 - 3 * s : 0.42 - 0.95 * (s - 0.22);
      put(
        hit,
        [
          side * (0.35 + Math.min(1, 2.6 * s)) + 0.16 * spread(),
          up - 0.55 * t + 0.16 * spread() + tail * 0.021 * s,
          0.3,
        ],
        (0.0058 + 0.0026 * Math.sin(Math.PI * s)) *
          innerFeather *
          (0.76 + 0.42 * next()) *
          (1 - 0.34 * s ** 5),
        0.44 + 0.13 * spread(),
        0.000048 * Math.sqrt(thickness),
        BROW,
      );
    }
  }

  // Lid margins: skin vertices that touch the inside of the socket.
  const socket = inRegion(model, "eye_sockets");
  const margin = new Set<number>();
  for (let i = 0; i < Q.length; i++) {
    const a = Q[i]!;
    const b = Q[(i & ~3) + ((i + 1) & 3)]!;
    if (socket(a) && !socket(b)) margin.add(b);
    if (socket(b) && !socket(a)) margin.add(a);
  }
  for (const side of [1, -1]) {
    next = random(person.seed ^ (side * 0x60ef14));
    const outward = (v: number) => T[3 * v]! * side;
    const rim = [...margin].filter((v) => outward(v) > 0).sort((a, b) => outward(a) - outward(b));
    const [first, last] = [rim[0]!, rim.at(-1)!];
    const [low, high] = [outward(first), outward(last)];
    const line = (x: number) =>
      T[3 * first + 1]! + ((T[3 * last + 1]! - T[3 * first + 1]!) * (x - low)) / (high - low);
    for (const upper of [true, false]) {
      const list = rim.filter(
        (v) =>
          outward(v) > low + 0.003 &&
          outward(v) < high - 0.0004 &&
          T[3 * v + 1]! > line(outward(v)) + 0.0004 === upper,
      );
      const count = upper ? 200 : 85;
      for (let i = 0; i < count; i++) {
        const uPos = (i + 0.25 + 0.5 * next()) / count;
        const at = (uPos * 0.98 + 0.01) * (list.length - 1);
        const j = Math.min(list.length - 2, Math.floor(at));
        const [p, q] = [list[j]!, list[j + 1]!];
        const s = (outward(p) - low) / (high - low) - 0.4;
        // Subtle natural tuft clumping & outer-corner sweep for lifelike lash definition.
        const tuft = Math.sin(uPos * Math.PI * 22) * 0.11;
        const curl = 0.83 + 0.17 * Math.sin(uPos * 21 + side) + 0.18 * spread();
        const outerBoost = upper ? 1 + 0.32 * Math.max(0, s + 0.2) : 1;
        put(
          { v: [p, q, q], w: [1 - at + j, at - j, 0] },
          [side * (s * 1.18 + tuft) + 0.08 * spread(), (upper ? -0.1 : -0.34) + 0.2 * spread(), 1],
          (upper ? 0.0065 + 0.002 * Math.max(0, s + 0.25) : 0.0039) *
            outerBoost *
            clamp(1 + 0.17 * traits.lashLength, 0.54, 1.58) *
            (0.66 + 0.56 * next()),
          upper ? 1.48 * curl : -0.32 * curl,
          (upper ? 0.000047 : 0.000035) * (1 + 0.18 * spread()),
          upper ? UPPER_LASH : LOWER_LASH,
        );
      }
    }
  }
  const lids = eyelids(model);
  const pinned = new Set(lids.flatMap(({ upper, lower }) => [...upper, ...lower]));
  const folds = new Map<number, number[]>();
  for (const q of faces)
    for (let j = 0; j < 4; j++) {
      const v = Q[q + j]!;
      if (pinned.has(v)) continue;
      const neighbours = folds.get(v) ?? [];
      neighbours.push(Q[q + ((j + 1) % 4)]!, Q[q + ((j + 3) % 4)]!);
      folds.set(v, neighbours);
    }
  return {
    lids,
    arch: curve,
    fullness: [thickness, density, balance * 0.001],
    folds,
    count: kind.length,
    root: Uint32Array.from(root),
    weight: Float32Array.from(weight),
    shape: Float32Array.from(shape),
    kind: Uint8Array.from(kind),
  };
}
