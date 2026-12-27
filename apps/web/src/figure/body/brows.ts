import { random } from "./face.ts";
import { type BodyModel, clamp, inRegion } from "./model.ts";

/** Brow hairs and lashes: where each one grows and which way it lies. */
export interface Lashes {
  lids: Lid[];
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
export const LOWER_LASH = 2;

export interface Lid {
  upper: number[];
  lower: number[];
}

/** Vertical correction in metres per unit of blink, relative to relaxed lids.
 * The shared GNM closure can leave a gap or overshoot on a fitted face.
 * Meet at the same horizontal position on the opposite lid, with the upper
 * lid doing most of the work. Ease the correction into the surrounding skin. */
export function fitBlink(model: BodyModel, skin: Float32Array, { lids, folds }: Lashes) {
  const { closed, skinCount } = model;
  const shut = (v: number, axis: number) =>
    skin[4 * v + axis]! + 0.87 * closed.values[3 * v + axis]! * closed.step;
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
      correction[v] = (clamp(target - y(v), -0.004, 0.004) * (high ? 0.8 : 0.2)) / 0.87;
    }
  }
  for (const { upper, lower } of lids) {
    meet(upper, lower, true);
    meet(lower, upper, false);
  }
  const next = new Float32Array(skinCount);
  for (let pass = 0; pass < 14; pass++) {
    for (const [v, adjacent] of folds) {
      let sum = 0;
      for (const u of adjacent) sum += correction[u]!;
      next[v] = (0.93 * sum) / adjacent.length;
    }
    for (const v of folds.keys()) correction[v] = next[v]!;
  }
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

export function lashes(model: BodyModel): Lashes {
  const { template: T, skinQuads: Q } = model;
  const root: number[] = [];
  const weight: number[] = [];
  const shape: number[] = [];
  const kind: number[] = [];
  const next = random(20261225);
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
  for (const q of faces) {
    for (let s = 0; s < 2; s++) {
      const [a, b, c] = [Q[q]!, Q[q + 1 + s]!, Q[q + 2 + s]!];
      const [ax, ay] = [T[3 * a]!, T[3 * a + 1]!];
      const [bx, by] = [T[3 * b]! - ax, T[3 * b + 1]! - ay];
      const [cx, cy] = [T[3 * c]! - ax, T[3 * c + 1]! - ay];
      if (bx * cy - cx * by <= 1e-10) continue;
      corners.push([a, b, c]);
      flat.push(ax, ay, bx, by, cx, cy);
    }
  }
  const seen = Float64Array.from(flat);
  /** The skin straight behind a point of the face. */
  const behind = (x: number, y: number) => {
    for (let i = 0, o = 0; i < corners.length; i++, o += 6) {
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
    for (let i = 0; i < 680; i++) {
      const s = next() ** 0.9;
      const t = spread() * 0.92;
      const half = 0.0048 * (1 - s) ** 0.55 * (0.58 + 0.42 * Math.min(1, s * 7)) + 0.0009;
      const y =
        1.6215 +
        0.0062 * Math.sin(Math.PI * Math.min(1, s * 0.78 + 0.06)) -
        (0.0042 * Math.max(0, s - 0.68)) / 0.32;
      const hit = behind(side * (0.0118 + 0.0405 * s), y + t * half);
      if (hit === null) continue;
      // Softly feather inner brow heads with slightly shorter upright hairs.
      const innerFeather = 0.68 + 0.32 * Math.min(1, s * 5.5);
      const up = s < 0.22 ? 1.12 - 3 * s : 0.42 - 0.95 * (s - 0.22);
      put(
        hit,
        [
          side * (0.35 + Math.min(1, 2.6 * s)) + 0.16 * spread(),
          up - 0.55 * t + 0.16 * spread(),
          0.3,
        ],
        (0.0064 + 0.0028 * Math.sin(Math.PI * s)) * innerFeather * (0.76 + 0.42 * next()),
        0.55,
        0.000048,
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
        const tuft = Math.sin(uPos * Math.PI * 22) * 0.08;
        const outerBoost = upper ? 1 + 0.32 * Math.max(0, s + 0.2) : 1;
        put(
          { v: [p, q, q], w: [1 - at + j, at - j, 0] },
          [
            side * (s * 1.18 + tuft) + 0.08 * spread(),
            (upper ? -0.06 : -0.34) + 0.14 * spread(),
            1,
          ],
          (upper ? 0.0065 + 0.002 * Math.max(0, s + 0.25) : 0.0039) *
            outerBoost *
            (0.66 + 0.56 * next()),
          upper ? 1.65 : -0.28,
          upper ? 0.000054 : 0.000034,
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
    folds,
    count: kind.length,
    root: Uint32Array.from(root),
    weight: Float32Array.from(weight),
    shape: Float32Array.from(shape),
    kind: Uint8Array.from(kind),
  };
}
