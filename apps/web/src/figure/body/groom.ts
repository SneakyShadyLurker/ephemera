import type { FigureBeard, FigureHair, FigurePubic } from "@ephemera/core";
import { Collider } from "./collider.ts";
import { random } from "./face.ts";
import { areaNormals, type BodyModel, clamp, inRegion, mix, smooth } from "./model.ts";
import type { Work } from "./work.ts";

/*
 * Hair, strand by strand: roots planted along a hairline, a few hundred
 * guides combed and dropped onto the head and the shoulders, then tens of
 * thousands of strands between them, drawn into locks and curled.
 */

export type Vec = [number, number, number];

export interface Strands {
  count: number;
  /** Points of every strand, from root to tip. */
  points: number;
  /** Four numbers per point: x, y, z in metres, and how far along it lies. */
  at: Float32Array<ArrayBuffer>;
  /** Four per strand: a shade of its own, its place in the hair from 0, inmost, to 1, its lock's shade, and its width in metres. */
  own: Float32Array<ArrayBuffer>;
}

/**
 * The hairline, as heights on the template by the angle around the head from
 * the front: over the forehead, the temples, around the ears, along the nape.
 */
export const HAIRLINE: readonly (readonly [angle: number, height: number])[] = [
  [0, 1.669],
  [20, 1.671],
  [36, 1.668],
  [50, 1.654],
  [62, 1.638],
  [72, 1.61],
  [80, 1.594],
  [90, 1.606],
  [104, 1.611],
  [116, 1.602],
  [128, 1.576],
  [142, 1.553],
  [180, 1.546],
];

/** How far inside the hairline a point of the template lies, in metres. */
function insideHair(x: number, y: number, z: number): number {
  const angle = (Math.atan2(Math.abs(x), z - 0.03) * 180) / Math.PI;
  const i = clamp(
    HAIRLINE.findIndex(([at]) => at > angle),
    1,
    HAIRLINE.length - 1,
  );
  const [from, low] = HAIRLINE[i - 1]!;
  const [to, high] = HAIRLINE[i]!;
  return y - mix(low, high, clamp((angle - from) / (to - from), 0, 1));
}

/** Where someone's head stands beside the template's: it is moved and scaled, never turned. */
class Head {
  readonly scale: number;
  private readonly own: Vec;
  private readonly template: Vec;

  constructor(model: BodyModel, skin: Float32Array) {
    const T = model.template;
    const own: Vec = [0, 0, 0];
    const template: Vec = [0, 0, 0];
    const skull: number[] = [];
    for (let v = 0; v < model.skinCount; v++) if (T[3 * v + 1]! > 1.56) skull.push(v);
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        own[k]! += skin[4 * v + k]! / skull.length;
        template[k]! += T[3 * v + k]! / skull.length;
      }
    }
    let both = 0;
    let alone = 0;
    for (const v of skull) {
      for (let k = 0; k < 3; k++) {
        const t = T[3 * v + k]! - template[k]!;
        both += t * (skin[4 * v + k]! - own[k]!);
        alone += t * t;
      }
    }
    this.scale = both / alone;
    this.own = own;
    this.template = template;
  }

  toBody(t: Vec): Vec {
    return t.map((v, k) => this.own[k]! + this.scale * (v - this.template[k]!)) as Vec;
  }

  toTemplate(p: Vec): Vec {
    return p.map((v, k) => this.template[k]! + (v - this.own[k]!) / this.scale) as Vec;
  }
}

interface Root {
  /** On the body, on the template, and the way the skin faces. */
  p: Vec;
  t: Vec;
  n: Vec;
}

/** Plants roots over the skin, `chance` of a template point at a time. */
function* plant(
  model: BodyModel,
  skin: Float32Array,
  count: number,
  chance: (t: Vec) => number,
  next: () => number,
  minY = 1.45,
): Work<Root[]> {
  const { template: T, skinQuads: Q, skinCount } = model;
  const hidden = inRegion(model, "ears", "mouth_sock", "eye_sockets");
  const P = Float32Array.from(
    { length: 3 * skinCount },
    (_, i) => skin[4 * Math.floor(i / 3) + (i % 3)]!,
  );
  const N = areaNormals(P, Q, skinCount);
  const patches: number[] = [];
  const sums: number[] = [];
  let total = 0;
  for (let q = 0; q < Q.length; q += 4) {
    const corners = [Q[q]!, Q[q + 1]!, Q[q + 2]!, Q[q + 3]!];
    if (corners.some(hidden)) continue;
    const some = corners.some(
      (v) => T[3 * v + 1]! > minY && chance([T[3 * v]!, T[3 * v + 1]!, T[3 * v + 2]!]) > 0,
    );
    if (!some) continue;
    const [a, b, c, d] = corners.map((v) => 3 * v) as [number, number, number, number];
    const u = [0, 1, 2].map((k) => P[c + k]! - P[a + k]!) as Vec;
    const w = [0, 1, 2].map((k) => P[d + k]! - P[b + k]!) as Vec;
    total += Math.hypot(...cross(u, w)) / 2;
    patches.push(q);
    sums.push(total);
  }
  yield;
  const roots: Root[] = [];
  for (let tries = 0; roots.length < count && tries < 6 * count; tries++) {
    if (tries % 4000 === 0) yield;
    const want = next() * total;
    let low = 0;
    let high = sums.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sums[middle]! < want) low = middle + 1;
      else high = middle;
    }
    const q = patches[low]!;
    const [u, w] = [next(), next()];
    const shares = [(1 - u) * (1 - w), u * (1 - w), u * w, (1 - u) * w];
    const blend = (F: Float32Array): Vec =>
      [0, 1, 2].map((k) => shares.reduce((sum, s, i) => sum + s * F[3 * Q[q + i]! + k]!, 0)) as Vec;
    const t = blend(T);
    if (next() > chance(t)) continue;
    roots.push({ p: blend(P), t, n: unit(blend(N)) });
  }
  return roots;
}

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function unit(a: Vec): Vec {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
const along = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

/** Hair that has begun to fall goes on falling: a strand it slides off never lifts it again. */
function falling(way: Vec): Vec {
  return way[1] < -0.12 ? way : unit([way[0], -0.12 - 0.5 * Math.hypot(way[0], way[2]), way[2]]);
}

/** Moves one coordinate towards a place, a few millimetres at most. */
function nudge(p: Vec, axis: 0 | 2, to: number): void {
  p[axis] += clamp(to - p[axis], -0.008, 0.008);
}

/** The way a piece of a strand goes, held to a bend from the piece before it: hair never folds. */
function unfolded(way: Vec, before: Vec): Vec {
  const straight = dot(way, before);
  return straight > 0.8 ? way : unit(along(way, before, clamp(0.8 - straight, 0, 0.75)));
}

/** A curve as x, y, z of each point in turn. */
type Curve = Float32Array;
const point = (c: Curve, i: number): Vec => [c[3 * i]!, c[3 * i + 1]!, c[3 * i + 2]!];

/** A few points in space, to find the nearest ones to another. */
class Near {
  private readonly cells = new Map<number, number[]>();
  private readonly at: readonly Vec[];
  private readonly cell: number;

  constructor(at: readonly Vec[], cell: number) {
    this.at = at;
    this.cell = cell;
    at.forEach((p, i) => {
      const key = this.key(p, 0, 0, 0);
      const list = this.cells.get(key);
      if (list) list.push(i);
      else this.cells.set(key, [i]);
    });
  }

  private key(p: Vec, x: number, y: number, z: number): number {
    const c = p.map((v) => Math.floor(v / this.cell) + 512);
    return ((c[0]! + x) * 1024 + c[1]! + y) * 1024 + c[2]! + z;
  }

  /** The `count` nearest that `fits` allows, with their squared distances, the closest first. */
  find(p: Vec, count: number, fits: (i: number) => boolean): [i: number, d2: number][] {
    const best: [number, number][] = [];
    for (let reach = 1; reach <= 4; reach++) {
      best.length = 0;
      for (let x = -reach; x <= reach; x++) {
        for (let y = -reach; y <= reach; y++) {
          for (let z = -reach; z <= reach; z++) {
            for (const i of this.cells.get(this.key(p, x, y, z)) ?? []) {
              if (!fits(i)) continue;
              const q = this.at[i]!;
              const d2 = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
              if (best.length === count && d2 >= best[count - 1]![1]) continue;
              best.push([i, d2]);
              best.sort((a, b) => a[1] - b[1]);
              if (best.length > count) best.pop();
            }
          }
        }
      }
      if (best.length === count) break;
    }
    return best;
  }
}

/** How a head of hair is cut, combed and drawn, from its description. */
interface Cut {
  points: number;
  count: number;
  /** Metres between scalp and the outermost strand, once clear of the roots. */
  body: number;
  /** 0 loose strands to 1 one tight lock. */
  clump: number;
  /** Strands to a lock. */
  lock: number;
  /** Metres a curl swings and the length of one turn. */
  swing: number;
  wave: number;
  frizz: number;
  /** 0 falls by its weight, 1 stands as combed. */
  stiff: number;
  /** Where the part runs, on the template; null for hair without one. */
  part: number | null;
}

function cutOf(hair: FigureHair): Cut {
  const { length, curl, volume, mess, tie, locks } = hair;
  const coily = curl > 0.85;
  const curly = curl > 0.5;
  const short = length < 0.14;
  const base = {
    body:
      (short ? Math.min(0.02, 0.24 * length + 0.002) : 0.0045 + 0.013 * volume) * (1 + 0.5 * curl),
    frizz: 0.0004 + 0.0014 * mess + (coily ? 0.0018 : 0),
    stiff: clamp(1 - (length - 0.03) / 0.14, 0, 1),
    part:
      hair.parting === "back" || coily || (short && curly)
        ? null
        : hair.parting === "side"
          ? 0.034
          : 0,
  };
  if (locks) {
    return {
      ...base,
      points: 34,
      count: 42_000,
      clump: 0.975,
      lock: 170,
      frizz: 0.0007,
      swing: 0.0014,
      wave: 0.045,
    };
  }
  if (length < 0.02) {
    return { ...base, points: 5, count: 90_000, clump: 0, lock: 60, swing: 0, wave: 1 };
  }
  if (coily) {
    return {
      ...base,
      body: base.body + 0.05 * length,
      stiff: 1,
      points: 34,
      count: 52_000,
      clump: 0.35,
      lock: 26,
      swing: 0.0042,
      wave: 0.0125,
    };
  }
  if (curly) {
    return {
      ...base,
      points: clamp(Math.round(length * 125), 22, 56),
      count: short ? 60_000 : 36_000,
      clump: 0.86,
      lock: 42,
      swing: short ? 0.005 : 0.0098,
      wave: short ? 0.024 : 0.036,
    };
  }
  const wavy = curl > 0.2;
  return {
    ...base,
    points: short ? 12 : tie !== "loose" ? 40 : wavy ? 44 : 30,
    count: short ? 84_000 : wavy ? 54_000 : 72_000,
    clump: wavy ? 0.5 : 0.3 + 0.1 * mess,
    lock: 46,
    swing: wavy ? 0.0062 * (curl / 0.36) : 0.0009 + 0.0022 * curl,
    wave: 0.088,
  };
}

/** Which guides a strand may lie between: those of its side of the part, or of the fringe. */
type Group = number;
const FRINGE = 3;

/** Where hair is gathered, on the template, by how it is worn. */
const TIES: Readonly<Record<Exclude<FigureHair["tie"], "loose">, readonly Vec[]>> = {
  ponytail: [[0, 1.638, -0.088]],
  bun: [[0, 1.652, -0.082]],
  braid: [[0, 1.578, -0.068]],
  twintails: [
    [0.088, 1.642, -0.014],
    [-0.088, 1.642, -0.014],
  ],
  braids: [
    [0.074, 1.566, -0.026],
    [-0.074, 1.566, -0.026],
  ],
};
/** Points of a tied strand that lie on the scalp, before the tie. */
const TO_TIE = 11;

class Groomer {
  private readonly head: Head;
  private readonly skin: Collider;
  private readonly hair: FigureHair;
  private readonly cut: Cut;
  private readonly next: () => number;

  constructor(head: Head, skin: Collider, hair: FigureHair, next: () => number) {
    this.head = head;
    this.skin = skin;
    this.hair = hair;
    this.cut = cutOf(hair);
    this.next = next;
  }

  /** The strand's length: shorter at the sides and the nape where the cut is. */
  private lengthAt({ t }: Root, group: Group): number {
    const { length, sides } = this.hair;
    if (group === FRINGE) return 0.056 + 1.5 * Math.max(0, insideHair(...t));
    return mix(sides, length, smooth(1.6, 1.685, t[1]));
  }

  groupOf({ t }: Root): Group {
    const [x, , z] = t;
    if (this.hair.fringe && z > 0.05 && Math.abs(x) < 0.056 && insideHair(...t) < 0.03)
      return FRINGE;
    if (this.cut.part === null || z < -0.03) return 0;
    return x > this.cut.part ? 1 : 2;
  }

  /** The way the comb leaves a root lying, along the skin. */
  private comb({ t, n }: Root, group: Group): Vec {
    const [x, , z] = t;
    const front = smooth(-0.06, 0.05, z);
    const side = group === 1 ? 1 : group === 2 ? -1 : 0;
    const raw: Vec =
      group === FRINGE
        ? [x, -0.3, 1]
        : this.cut.stiff > 0.35 && side !== 0
          ? [side * 0.55 * front, -0.15, 0.35 * front - 0.2]
          : side === 0
            ? this.hair.parting !== "back" && this.cut.part === null
              ? [x * 1.5, -0.2 - 0.4 * (1 - front), 0.7 * front - 0.2]
              : // Down where the head turns away behind: a comb straight back would point nowhere there.
                [x * 1.2, front - 1.1, -front]
            : [side * (0.25 + 0.95 * front), -0.3, -0.42];
    const out = dot(raw, n);
    return unit([raw[0] - out * n[0], raw[1] - out * n[1], raw[2] - out * n[2]]);
  }

  /** Keeps a point off the skin by `gap`. */
  private clear(p: Vec, gap: number): void {
    const d = this.skin.read(p[0], p[1], p[2]);
    if (d >= gap) return;
    const push = Math.min(0.03, gap - d);
    for (let k = 0; k < 3; k++) p[k]! += push * this.skin.away[k]!;
  }

  /**
   * Where long hair goes as it falls: beside the face, never over it, and
   * past the shoulders in front or behind, never lying across them. `free`
   * runs from 0 at the root to 1 once a strand is clear of it.
   */
  private steer(p: Vec, side: number, ahead: boolean, free: number): void {
    const { scale } = this.head;
    const [x, y, z] = this.head.toTemplate(p);
    const middle = p[0] - x * scale;
    const back = p[2] - z * scale;
    const up = (y - 1.55) / 0.165;
    const room = 1 - up * up;
    // Off the forehead and along the temples, back from the cheeks.
    if (z > 0.02 && room > 0) {
      const wide = 0.08 * Math.sqrt(room) * free * scale;
      if ((p[0] - middle) * side < wide) nudge(p, 0, middle + side * wide);
      const most = mix(mix(0.095, 0.066, smooth(1.5, 1.56, y)), 0.15, smooth(1.625, 1.68, y));
      if (z > most) nudge(p, 2, back + mix(z, most, free) * scale);
    }
    const most = mix(mix(0.13, 0.104, smooth(1.63, 1.56, y)), 0.084, smooth(1.52, 1.36, y)) * scale;
    nudge(p, 0, middle + clamp(p[0] - middle, -most, most));
    const low = smooth(1.66, 1.4, y);
    if (low === 0) return;
    if (ahead) nudge(p, 2, Math.max(p[2], back + mix(-0.1, 0.055, low) * scale));
    else nudge(p, 2, Math.min(p[2], back + mix(0.06, -0.108, low) * scale));
  }

  /** Bends the way a strand grows along the head, back to it where it would leave in a straight line. */
  private hug(d: Vec, at: Vec, body: number, hold: number): void {
    const { away } = this.skin;
    const far = this.skin.read(at[0], at[1], at[2]);
    if (far > 0.05) return;
    const out = d[0] * away[0]! + d[1] * away[1]! + d[2] * away[2]!;
    const back = Math.max(0, out) + 12 * clamp(far - body, 0, 0.05);
    for (let k = 0; k < 3; k++) d[k]! -= hold * back * away[k]!;
    d.splice(0, 3, ...unit(d));
  }

  /** One guide of loose hair: laid out from its root, then dropped to rest. */
  guide(root: Root, group: Group): Curve {
    if (group === FRINGE) return this.fringe(root);
    const { points, body, stiff } = this.cut;
    const curl = this.hair.curl;
    // Curls take up length: what is left hangs shorter.
    const length = this.lengthAt(root, group) * (1 - 0.32 * curl * (curl > 0.85 ? 1.5 : 1));
    const step = length / (points - 1);
    const comb = this.comb(root, group);
    const stand = curl > 0.85 ? 1.8 : mix(0.16 + 0.24 * this.hair.volume, 0.95, stiff);
    const lay = unit([0, 1, 2].map((k) => comb[k]! + stand * root.n[k]!) as Vec);
    const [x, , z] = root.t;
    const side = group === 1 ? 1 : group === 2 ? -1 : Math.sign(x || 1);
    const steered = stiff < 0.6;
    // Hair by the part crosses the head before it falls.
    const crossing =
      group === 0 || !steered
        ? 0
        : Math.max(0, 0.075 - Math.abs(x - (this.cut.part ?? 0))) * smooth(0, 0.08, z);
    // Hair from the crown lies over what grows below it.
    const layer = body * mix(0.3, 1, smooth(1.56, 1.69, root.t[1]));
    const settle = (p: Vec, i: number) => {
      const s = i * step;
      this.clear(p, 0.0015 + layer * smooth(0, 0.07, s));
      if (steered) this.steer(p, side, z > 0.052, smooth(0, 0.05 + 0.5 * crossing, s));
    };
    const falls = steered ? Math.ceil((0.06 + crossing) / step) : points;
    const curve = new Float32Array(3 * points);
    curve.set(root.p);
    let at = root.p;
    for (let i = 1; i < points; i++) {
      const s = i * step;
      const fall =
        (1 - stiff) * smooth(0.012 + crossing, 0.09 + crossing, s) +
        0.5 * stiff * (curl > 0.85 ? 0 : s / (length || 1));
      const lift = lay.map((v, k) => v + 0.8 * comb[k]! * smooth(0, 0.03, s)) as Vec;
      const d = unit(along(unit(lift), [0, -1, 0], fall));
      if (steered) this.hug(d, at, layer, smooth(0.006, 0.04, s));
      at = [at[0] + step * d[0], at[1] + step * d[1], at[2] + step * d[2]];
      settle(at, i);
      const last = point(curve, i - 1);
      const free = unit(sub(at, last));
      const way = i >= falls ? falling(free) : free;
      at = [last[0] + step * way[0], last[1] + step * way[1], last[2] + step * way[2]];
      curve.set(at, 3 * i);
    }
    if (stiff < 0.9) this.drop(curve, step, settle, falls, stiff);
    return curve;
  }

  /**
   * Lets a curve sink to rest, its root held, at an even step and off the skin;
   * from its point `falls` on it only goes down. It carries no speed from turn to turn, which would tangle it.
   */
  private drop(
    c: Curve,
    step: number,
    settle: (p: Vec, i: number) => void,
    falls: number,
    stiff: number,
  ): void {
    const points = c.length / 3;
    const laid = c.slice();
    const pull = 0.0014 * (1 - 0.8 * stiff);
    for (let turn = 0; turn < 28; turn++) {
      let way: Vec = unit(sub(point(c, 1), point(c, 0)));
      for (let i = 2; i < points; i++) {
        const a = point(c, i - 1);
        const p = point(c, i);
        const keep = stiff * 0.5 * (1 - i / points);
        p[1] -= pull;
        for (let k = 0; k < 3; k++) p[k]! += keep * (laid[3 * i + k]! - p[k]!);
        settle(p, i);
        way = unfolded(unit(sub(p, a)), way);
        if (i >= falls) way = falling(way);
        for (let k = 0; k < 3; k++) c[3 * i + k] = a[k]! + way[k]! * step;
      }
    }
  }

  /** From one point to another around the skull rather than through it, `gap` metres off the skin. */
  private across(from: Vec, to: Vec, points: number, gap: (u: number) => number): Vec[] {
    const centre = this.head.toBody([0, 1.61, 0.022]);
    const start = unit([from[0] - centre[0], from[1] - centre[1], from[2] - centre[2]]);
    const end = unit([to[0] - centre[0], to[1] - centre[1], to[2] - centre[2]]);
    const a = Math.hypot(from[0] - centre[0], from[1] - centre[1], from[2] - centre[2]);
    const b = Math.hypot(to[0] - centre[0], to[1] - centre[1], to[2] - centre[2]);
    const angle = Math.max(1e-3, Math.acos(clamp(dot(start, end), -1, 1)));
    return Array.from({ length: points }, (_, i) => {
      const u = i / (points - 1);
      const s = Math.sin((1 - u) * angle) / Math.sin(angle);
      const e = Math.sin(u * angle) / Math.sin(angle);
      const r = mix(a, b, u);
      const p = [0, 1, 2].map((k) => centre[k]! + r * (s * start[k]! + e * end[k]!)) as Vec;
      if (i > 0) this.clear(p, gap(u));
      return p;
    });
  }

  /** A strand of a fringe, combed straight down to the brows. */
  private fringe({ p, t }: Root): Curve {
    const { points, body } = this.cut;
    const x = t[0] * 1.12;
    const low = 1.6285 - 0.012 * smooth(0.036, 0.06, Math.abs(x)) + 0.004 * (this.next() - 0.5);
    const tip = this.head.toBody([x, low, 0.128 - 9 * x * x]);
    for (let i = 0; i < 5; i++) this.clear(tip, 0.004);
    const own = this.next();
    const line = this.across(
      p,
      tip,
      points,
      (u) => 0.001 + (0.002 + 0.7 * body * own) * smooth(0, 0.4, u),
    );
    return Float32Array.from(line.flat());
  }

  /** The middle line of gathered hair, hanging from its tie. */
  private tail(tie: Vec, points: number, length: number, radius: number): Curve {
    const side = Math.sign(tie[0]) * (Math.abs(tie[0]) > 0.03 ? 1 : 0);
    const curve = new Float32Array(3 * points);
    const step = length / (points - 1);
    const braid = this.hair.tie === "braid" || this.hair.tie === "braids";
    const out: Vec = unit(
      side === 0 ? [0, braid ? -0.6 : 0.25, -1] : [side, braid ? -0.8 : 0.1, braid ? 0.35 : -0.25],
    );
    const settle = (p: Vec, i: number) => this.clear(p, 0.003 + radius * smooth(0, 0.05, i * step));
    let at = tie;
    let way = out;
    for (let i = 0; i < points; i++) {
      curve.set(at, 3 * i);
      const last = at;
      const d = along(out, [0, -1, 0], smooth(0, 0.07, i * step));
      at = [0, 1, 2].map((k) => last[k]! + step * d[k]!) as Vec;
      settle(at, i + 1);
      way = unfolded(unit(sub(at, last)), way);
      at = [0, 1, 2].map((k) => last[k]! + step * way[k]!) as Vec;
    }
    this.drop(curve, step, settle, Math.ceil(0.07 / step), 0);
    return curve;
  }

  /** Every strand, gathered at its nearest tie and going on as tail, bun or braid. */
  *tied(roots: readonly Root[]): Work<Strands> {
    const { tie, length, volume } = this.hair;
    if (tie === "loose") throw new Error("Loose hair has no tie");
    const { points, count, frizz, swing, wave } = this.cut;
    const left = points - TO_TIE;
    const rest = Math.max(0.09, length - 0.13);
    const thick = 0.017 + 0.012 * volume;
    const ties = TIES[tie].map((t) => this.head.toBody(t));
    const share = 1 / Math.sqrt(ties.length);
    const tails = ties.map((t) => {
      const curve = this.tail(t, 64, rest, thick * share);
      return { curve, frames: frames(curve) };
    });
    const out = empty(roots.length, points, 90_000 / count);
    for (const [i, root] of roots.entries()) {
      if (i % 300 === 0) yield;
      const at = ties.length === 1 || root.p[0] > this.head.toBody([0, 0, 0])[0] ? 0 : 1;
      const depth = Math.sqrt(this.next());
      const group = this.groupOf(root);
      const own = this.next();
      let line: Vec[];
      if (group === FRINGE) {
        const curve = this.guide(root, group);
        line = Array.from({ length: points }, (_, p) => point(curve, p));
      } else {
        const { curve, frames: turned } = tails[at]!;
        const angle = 2 * Math.PI * this.next();
        const reach = Math.sqrt(this.next());
        const cut = 1 - 0.16 * this.next() ** 2;
        const strand = Math.floor(3 * this.next());
        const phase = 2 * Math.PI * own;
        line = this.across(root.p, ties[at]!, TO_TIE, (u) =>
          u === 1 ? 0 : 0.0012 + (0.003 + 0.0085 * depth) * smooth(0, 0.35, u),
        );
        for (let p = 0; p < left; p++) {
          const s = ((p + 1) / left) * cut;
          if (tie === "bun") {
            line.push(this.coil(ties[at]!, s, angle, reach, thick));
            continue;
          }
          const f = s * (curve.length / 3 - 1);
          const j = Math.min(curve.length / 3 - 2, Math.floor(f));
          const middle = along(point(curve, j), point(curve, j + 1), f - j);
          const u = turned[j]![0];
          const w = turned[j]![1];
          const m = s * rest;
          let [a, b] = [0, 0];
          let r = thick * share * reach;
          if (tie === "braid" || tie === "braids") {
            // Three bundles crossing, tied off before the end.
            const turn = (2 * Math.PI * m) / 0.062 + (2 * Math.PI * strand) / 3;
            const tuft = smooth(rest - 0.055, rest - 0.045, m);
            const slim = 1 - 0.45 * s;
            a = 0.0125 * Math.sin(turn) * (1 - tuft) * slim * (thick / 0.023);
            b = 0.0072 * Math.sin(2 * turn) * (1 - tuft) * slim * (thick / 0.023);
            r =
              mix(0.0098 * reach * slim * (thick / 0.023), 0.011 * reach, tuft) *
              smooth(0, 0.012, m);
          } else {
            r *= smooth(-0.02, 0.09, m) * (1 - 0.72 * smooth(0.45, 1, s));
            const turn = (2 * Math.PI * m) / wave + phase * 0.25 + 4 * at;
            const grown = smooth(0.02, 0.1, m);
            a = swing * Math.sin(turn + 3 * Math.floor(angle * 3)) * grown;
            b = 0.6 * swing * Math.cos(turn + 3 * Math.floor(angle * 3)) * grown;
          }
          a += r * Math.cos(angle) + frizz * Math.sin(m * 45 + phase);
          b += r * Math.sin(angle) + frizz * Math.cos(m * 52 + 2 * phase);
          line.push([0, 1, 2].map((k) => middle[k]! + a * u[k]! + b * w[k]!) as Vec);
        }
      }
      for (let p = 0; p < points; p++)
        out.at.set([...line[p]!, p / (points - 1)], 4 * (i * points + p));
      out.own.set([own, mix(0.45, 1, depth), (i * 0.618) % 1], 4 * i);
    }
    return out;
  }

  /** A point of hair wound into a bun behind the tie. */
  private coil(tie: Vec, s: number, angle: number, reach: number, thick: number): Vec {
    const back: Vec = unit([0, 0.35, -1]);
    const right: Vec = [1, 0, 0];
    const up = cross(right, back);
    const ring = 0.0205 + 0.25 * thick;
    const tube = (0.013 + 0.3 * thick) * (0.35 + 0.65 * reach);
    const turn = angle + s * 2 * Math.PI * 1.35;
    const twist = 2.4 * angle + s * 5;
    const r = (ring + tube * Math.cos(twist)) * smooth(-0.03, 0.12, s);
    const lift = 0.018 + 0.9 * tube * Math.sin(twist);
    return [0, 1, 2].map(
      (k) => tie[k]! + r * (Math.cos(turn) * right[k]! + Math.sin(turn) * up[k]!) + lift * back[k]!,
    ) as Vec;
  }

  /** Every strand of loose hair, between its nearest guides and drawn into its lock. */
  *loose(roots: readonly Root[]): Work<Strands> {
    const { points, count, body, clump, lock, swing, wave, frizz, stiff } = this.cut;
    const { next } = this;
    const guideRoots = roots.slice(0, 900);
    const groups = guideRoots.map((root) => this.groupOf(root));
    const guides: Curve[] = [];
    for (const [i, root] of guideRoots.entries()) {
      if (i % 12 === 0) yield;
      guides.push(this.guide(root, groups[i]!));
    }
    const near = new Near(
      guideRoots.map(({ p }) => p),
      0.014,
    );
    /** The curve hair at a root follows, by the three guides around it. */
    const follow = (root: Root): Curve => {
      const group = this.groupOf(root);
      const found = near.find(root.p, 3, (g) => groups[g] === group);
      const curve = new Float32Array(3 * points);
      if (found.length === 0) return this.guide(root, group);
      const shares = found.map(([, d2]) => 1 / (d2 + 4e-6));
      const sum = shares.reduce((a, b) => a + b, 0);
      found.forEach(([g], j) => {
        const guide = guides[g]!;
        const w = shares[j]! / sum;
        for (let k = 0; k < curve.length; k++) curve[k]! += w * guide[k]!;
      });
      for (let k = curve.length - 1; k >= 0; k--) curve[k]! += root.p[k % 3]! - curve[k % 3]!;
      return curve;
    };

    const lockCount = Math.ceil(roots.length / lock);
    const lockRoots = roots.slice(900, 900 + lockCount);
    const locks: {
      curve: Curve;
      frames: [Vec, Vec][];
      group: Group;
      phase: number;
      shade: number;
    }[] = [];
    for (const [i, root] of lockRoots.entries()) {
      if (i % 60 === 0) yield;
      const curve = follow(root);
      locks.push({
        curve,
        frames: frames(curve),
        group: this.groupOf(root),
        phase: 2 * Math.PI * next(),
        shade: next(),
      });
    }
    const nearLock = new Near(
      lockRoots.map(({ p }) => p),
      0.008,
    );
    const out = empty(roots.length, points, 90_000 / count);
    for (const [i, root] of roots.entries()) {
      if (i % 120 === 0) yield;
      const group = this.groupOf(root);
      const curve = follow(root);
      const mine = locks[nearLock.find(root.p, 1, (l) => locks[l]!.group === group)[0]?.[0] ?? -1];
      const depth = Math.sqrt(next());
      const own = next();
      const stray = own > 0.975 ? 1 + 2.5 * next() : 1;
      const cut = 1 - (group === FRINGE ? 0.12 : 0.17) * next() ** 1.6;
      const swirl = 2 * Math.PI * own;
      const phase = (mine?.phase ?? 0) + (1 - clump) * 1.6 * (own - 0.5);
      const total = this.lengthAt(root, group);
      const [dx, dy] = [next() - 0.5, next() - 0.5];
      for (let p = 0; p < points; p++) {
        const s = (p / (points - 1)) * cut;
        const f = s * (points - 1);
        const j = Math.min(points - 2, Math.floor(f));
        const at = along(point(curve, j), point(curve, j + 1), f - j);
        const m = s * total;
        // Inner strands lie closer to the skin.
        const sunk = (1 - depth) * body * smooth(0, 0.07, m);
        if (sunk > 0) {
          const d = this.skin.read(at[0], at[1], at[2]);
          if (d < 0.055)
            for (let k = 0; k < 3; k++)
              at[k]! -= Math.min(sunk, Math.max(0, d - 0.001)) * this.skin.away[k]!;
        }
        if (mine) {
          const together = clump * smooth(0.02, clump > 0.9 ? 0.12 : 0.75, clump > 0.9 ? m : s);
          const spread = clump > 0.9 ? 0.0036 : 0.0025 + 0.004 * (1 - clump);
          const [u, w] = mine.frames[j]!;
          const middle = along(point(mine.curve, j), point(mine.curve, j + 1), f - j);
          const grown = smooth(0.006, stiff > 0.5 ? 0.02 : 0.075, m);
          const turn = (2 * Math.PI * m) / wave + phase;
          const wild = frizz * stray * smooth(0.004, 0.05, m);
          const a =
            swing * grown * Math.sin(turn) +
            wild * (Math.sin(m * 38 + swirl) + 0.5 * Math.sin(m * 85 + 3 * swirl));
          const b =
            swing * grown * (this.hair.curl > 0.5 ? Math.cos(turn) : 0.35 * Math.cos(turn)) +
            wild * (Math.cos(m * 45 + 2 * swirl) + 0.5 * Math.cos(m * 78 + swirl));
          for (let k = 0; k < 3; k++) {
            const gathered = middle[k]! + 2 * spread * (dx * u[k]! + dy * w[k]!);
            at[k] = mix(at[k]!, gathered, together) + a * w[k]! + b * u[k]!;
          }
        }
        out.at.set([...at, p / (points - 1)], 4 * (i * points + p));
      }
      out.own.set([own, mix(0.35, 1, depth), mine?.shade ?? 0.5], 4 * i);
    }
    return out;
  }
}

/** Two directions across a curve at each of its points, turning no more than it does. */
function frames(curve: Curve): [Vec, Vec][] {
  const points = curve.length / 3;
  let across: Vec = [1, 0, 0];
  return Array.from({ length: points }, (_, i) => {
    const a = point(curve, Math.max(0, i - 1));
    const b = point(curve, Math.min(points - 1, i + 1));
    const t = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const lean = dot(across, t);
    const flat: Vec = [across[0] - lean * t[0], across[1] - lean * t[1], across[2] - lean * t[2]];
    across = Math.hypot(...flat) < 0.05 ? unit(cross(t, [0, 0, 1])) : unit(flat);
    return [across, cross(t, across)];
  });
}

function empty(count: number, points: number, thicker: number): Strands {
  const own = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) own[4 * i + 3] = 0.000088 * thicker;
  return { count, points, at: new Float32Array(4 * count * points), own };
}

/** Combs the hair of someone's head; null for a bald one. */
export function* groom(
  model: BodyModel,
  skin: Float32Array,
  hair: FigureHair,
  seed: number,
): Work<Strands | null> {
  if (hair.length <= 0) return null;
  const next = random(seed ^ 0x9e3779b9);
  const head = new Head(model, skin);
  const crown = head.toBody([0, 1.708, 0])[1];
  const collider = yield* Collider.create(model, skin, Math.max(0.5, crown - hair.length - 0.12));
  const roots = yield* plant(
    model,
    skin,
    cutOf(hair).count,
    (t) => smooth(-0.0015, 0.007, insideHair(...t)),
    next,
  );
  const groomer = new Groomer(head, collider, hair, next);
  return yield* hair.tie === "loose" ? groomer.loose(roots) : groomer.tied(roots);
}

/** How much beard grows at a point of the template, by its cut. */
const BEARD_AREAS: Partial<
  Record<FigureBeard, { length: number; area: (x: number, y: number) => number }>
> = {
  moustache: { length: 0.013, area: (x, y) => (y > 1.543 && y < 1.555 && x < 0.03 ? 1 : 0) },
  goatee: {
    length: 0.02,
    area: (x, y) =>
      x < 0.028 && (y < 1.519 || y > 1.543) && y > 1.482 && y < 1.555
        ? 1
        : x < 0.034 && x > 0.027 && y > 1.5 && y < 1.545
          ? 0.8
          : 0,
  },
  short: { length: 0.0062, area: () => 1 },
  full: { length: 0.032, area: () => 1 },
};

/** Grows a man's beard; null for a shave or stubble, which the skin itself shows. */
export function* growBeard(
  model: BodyModel,
  skin: Float32Array,
  beard: FigureBeard,
  seed: number,
): Work<Strands | null> {
  const cut = BEARD_AREAS[beard];
  if (cut === undefined) return null;
  const next = random(seed ^ 0x51f15e);
  const lips = (x: number, y: number) => x < 0.027 && y > 1.5235 && y < 1.5435;
  const roots = yield* plant(
    model,
    skin,
    beard === "full" ? 26_000 : beard === "short" ? 22_000 : 7000,
    ([x0, y, z]) => {
      const x = Math.abs(x0);
      if (z < 0.022 || lips(x, y)) return 0;
      const cheek = 1.549 + 0.1 * Math.max(0, x - 0.03) + 0.5 * Math.max(0, 0.045 - z);
      // Along the jaw, and only a little way down the throat.
      const jaw = 1.47 + 0.6 * Math.max(0, 0.1 - z);
      return cut.area(x, y) * smooth(cheek + 0.006, cheek - 0.012, y) * smooth(jaw, jaw + 0.02, y);
    },
    next,
  );
  const points = 8;
  const out = empty(roots.length, points, 1.15);
  for (const [i, { p, n, t }] of roots.entries()) {
    if (i % 500 === 0) yield;
    const length = cut.length * (0.65 + 0.45 * next()) * (t[1] > 1.543 ? 0.55 : 1);
    const own = next();
    let at: Vec = [...p];
    for (let s = 0; s < points; s++) {
      out.at.set([...at, s / (points - 1)], 4 * (i * points + s));
      const f = s / (points - 1);
      const swirl = 0.35 * Math.sin(own * 40 + f * (6 + 20 * cut.length * 10));
      const d = unit([
        n[0] * 0.5 + swirl * 0.4 + 0.25 * Math.sign(t[0]) * (t[1] > 1.543 ? 1 : 0),
        n[1] * 0.6 - 0.75 - 0.4 * f,
        n[2] * 0.5 + 0.3 * Math.cos(own * 60 + 5 * f) * 0.4,
      ]);
      const step = length / (points - 1);
      at = [at[0] + step * d[0], at[1] + step * d[1], at[2] + step * d[2]];
    }
    out.own.set([own, 0.6 + 0.4 * own, next()], 4 * i);
  }
  return out;
}

/** Outer female vulva relief parameters matched 1:1 with `surface.ts`. */
export interface VulvaOuterRelief {
  majoraFullness: number;
  majoraSpread: number;
  monsFullness: number;
  cleftLength: number;
}

/** Grows naturally curled strand-based pubic hair; null when shaved. */
export function* growPubic(
  model: BodyModel,
  skin: Float32Array,
  pubic: FigurePubic,
  anatomy: "male" | "female",
  vulvaOuter: VulvaOuterRelief,
  seed: number,
): Work<Strands | null> {
  if (pubic === "none") return null;
  const trimmed = pubic === "trimmed";
  const next = random(seed ^ 0x7a31c9);
  const isMale = anatomy === "male";
  const count = trimmed ? 1450 : 2250;
  const spread01 = clamp((vulvaOuter.majoraSpread - 0.55) / 0.9, 0, 1);
  const cleftClearInner = 0.0125 + 0.0055 * spread01;
  const cleftClearOuter = cleftClearInner + 0.01;
  const pubicDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.04 || y < 0.76 || y > 0.92) return 0;
    // Gently domed organic upper hairline (never a ruler-straight horizontal cut).
    const arch = 0.01 * Math.cos(clamp(x / 0.055, 0, 1) * Math.PI * 0.5) - 0.006 * (x / 0.06) ** 2;
    const top = (isMale ? (trimmed ? 0.854 : 0.868) : trimmed ? 0.842 : 0.852) + arch;
    const bot = isMale ? 0.785 : 0.768;
    const tY = smooth(bot, top - 0.008, y);
    // Softly rounded shield/teardrop outline instead of sharp triangle corners.
    const roundTop = 1 - 0.22 * smooth(top - 0.022, top + 0.006, y);
    const halfW = mix(trimmed ? 0.02 : 0.025, trimmed ? 0.045 : 0.06, tY) * roundTop;
    const tri =
      smooth(halfW + 0.022, halfW - 0.02, x) *
      smooth(bot - 0.008, bot + 0.016, y) *
      smooth(top + 0.024, top - 0.024, y) *
      smooth(0.045, 0.095, z);
    // Subtle sparse lower-belly midline trail on natural male builds.
    const trail =
      isMale && !trimmed
        ? 0.26 *
          smooth(0.017, 0.002, x) *
          smooth(0.94, 0.855, y) *
          smooth(0.84, 0.875, y) *
          smooth(0.11, 0.135, z)
        : 0;
    // Keep roots cleanly off the penile root emergence socket (male) and hairless inner pudendal cleft (female).
    const clear = isMale
      ? smooth(0.021, 0.032, Math.hypot(x, y - 0.802))
      : 1 - (1 - smooth(cleftClearInner, cleftClearOuter, x)) * smooth(0.812, 0.798, y);
    return clamp((tri + trail) * clear, 0, 1);
  };
  const roots = yield* plant(model, skin, count, pubicDensityAt, next, 0.72);
  if (roots.length === 0) return null;
  const points = trimmed ? 5 : 7;
  const baseLen = trimmed ? 0.0088 : 0.019;
  const out = empty(roots.length, points, 1.18);
  const femalePelvis = isMale ? 0 : 1;
  const zLo = 0.012 - (vulvaOuter.cleftLength - 1) * 0.008;
  const zHi = 0.118 + (vulvaOuter.cleftLength - 1) * 0.012;
  const majWidth = 0.0108 + clamp(vulvaOuter.majoraFullness - 0.75, 0, 0.8) * 0.0038;
  const cleftDepth = 0.0064 + spread01 * 0.0048;
  for (const [i, { p, n, t }] of roots.entries()) {
    if (i % 400 === 0) yield;
    const own = next();
    const curlPhase = 2 * Math.PI * next();
    const edgeFade = 0.42 + 0.58 * pubicDensityAt(t);
    const len = baseLen * edgeFade * (0.65 + 0.52 * next());
    // Tangent frame on the pelvic skin so tightly curled strands hug the mons without poking through it.
    const up0: Vec = [0, 1, 0];
    const proj = dot(up0, n);
    const down: Vec = unit([-up0[0] + proj * n[0], -up0[1] + proj * n[1], -up0[2] + proj * n[2]]);
    const across: Vec = unit(cross(down, n));
    const step = len / (points - 1);
    // Exact closed-form match to the sculpted female mons/majora/cleft relief in surface.ts.
    const vulvaZone =
      smooth(zLo, zLo + 0.018, t[2]) * smooth(zHi, zHi - 0.019, t[2]) * smooth(0.814, 0.79, t[1]);
    const upperPart = smooth(0.062, 0.108, t[2]) * Math.max(0, vulvaOuter.majoraSpread - 0.98);
    const majCenterX = 0.0112 + spread01 * 0.0084 + upperPart * 0.0042;
    const cleftWidth = 0.0038 + spread01 * 0.0054 + upperPart * 0.0028;
    const femaleLift =
      femalePelvis *
      (0.0046 *
        vulvaOuter.monsFullness *
        Math.exp(-((t[0] / 0.048) ** 2 + ((t[1] - 0.828) / 0.035) ** 2)) *
        smooth(0.085, 0.118, t[2]) +
        0.0056 *
          vulvaOuter.majoraFullness *
          Math.exp(-(((Math.abs(t[0]) - majCenterX) / majWidth) ** 2)) *
          vulvaZone -
        cleftDepth * Math.exp(-((t[0] / cleftWidth) ** 2)) * vulvaZone);
    const lift0 = 0.0004 + femaleLift;
    let at: Vec = [p[0] + lift0 * n[0], p[1] + lift0 * n[1], p[2] + lift0 * n[2]];
    const inward = -Math.sign(t[0] || 1) * 0.25;
    for (let s = 0; s < points; s++) {
      out.at.set([...at, s / (points - 1)], 4 * (i * points + s));
      const f = s / (points - 1);
      const angle = curlPhase + f * (trimmed ? 3.2 : 7.5);
      const lift = (trimmed ? 0.46 : 0.32) * (1 - 0.74 * f) + 0.12 * Math.sin(angle);
      const sweep = (trimmed ? 0.45 : 0.78) * Math.cos(angle) + inward * (1 - f);
      const fall = 0.65 + 0.45 * Math.sin(angle * 0.75 + own * 5);
      const d = unit([
        lift * n[0] + fall * down[0] + sweep * across[0],
        lift * n[1] + fall * down[1] + sweep * across[1],
        lift * n[2] + fall * down[2] + sweep * across[2],
      ]);
      at = [at[0] + step * d[0], at[1] + step * d[1], at[2] + step * d[2]];
    }
    out.own.set([own, 0.48 + 0.52 * own, next()], 4 * i);
  }
  return out;
}
