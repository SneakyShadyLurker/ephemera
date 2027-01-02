import {
  FALL_LENGTH,
  type FigureHair,
  hairAtLength,
  individualBraids,
  isMultiBraid,
} from "@ephemera/core";
import { Collider } from "./collider.ts";
import { drop, type Styling, stylingOf } from "./cuts.ts";
import { random } from "./face.ts";
import { canPart, fibreOf, isWet, MECHANICS, mechanics } from "./fibre.ts";
import { type BodyModel, clamp, long, mix, smooth } from "./model.ts";
import { plant, type Root, type SkinSurfaceSource } from "./plant.ts";
import { type Dressing, dressingAt, looseSection, PIN_LENGTH, recipeFor } from "./recipes.ts";
import { bearing, CROWN, Head, margin, partAt, SKULL, WHORL } from "./scalp.ts";
import { LANE, PLAIT, PLAITS, ROWS, SIDE_PLAIT, tieOf } from "./ties.ts";
import { across, add, along, cross, dot, spline, sub, unit, type Vec } from "./vec.ts";
import type { Work } from "./work.ts";

/*
 * Grows guides from the fitted scalp and binds fibres to them. A guide leaves
 * the skin the way its cut is combed, lies over the hair beneath it, and falls
 * where gravity, the skull and the shoulders let it. WebGPU moves the guides
 * and expands the bindings after each pose.
 */

/** Every style uses the same compact rest pose. Distances are in metres. */
export interface GroomedHair {
  count: number;
  points: number;
  /** Coarse guide nodes. The fourth number holds two: its fraction is the mobility, where
   * zero anchors roots, ties and pins, and its whole part is how far the lock around the
   * node reaches, in tenths of a millimetre, which is what it keeps from the skin. */
  spines: Float32Array<ArrayBuffer>;
  /** Guide roots in template millimetres, independent of fit and pose. */
  sites: Int16Array;
  /** Material constants including the independent fine fibres. */
  mechanics: Float32Array<ArrayBuffer>;
  /** Rest lock centres including curl and weave, with the local spread in w. */
  locks: Float32Array<ArrayBuffer>;
  /** Four vec4s per follower: three guides and the cut, the root's offset and
   * flyaway, the weights of the second and third guide at the root and at the
   * tip, and its place in the lock at the root and at the tip. */
  bindings: Float32Array<ArrayBuffer>;
  own: Float32Array<ArrayBuffer>;
  /** Part location, recession, thinning, and 1 where the part runs on to the nape. */
  scalp: Scalp;
  /** Fraction of a lock over which individual roots gather. */
  release: number;
  /** Radians along a full fibre, before trimming. */
  frizz: number;
  twist: number;
  plait: number;
  bands: { at: Vec; axis: Vec; radius: number; clip?: boolean }[];
  /** The skin the hair was fitted to. */
  skull: Collider;
}

type Scalp = readonly [part: number, recession: number, thinning: number, twins: number];

export const GUIDE_POINTS = 24;
export const lockClearance = (spread: number) => 0.0008 + 0.6 * spread;
/** The most a node's fraction says of its mobility, so that it never rounds up. */
export const MOBILE = 0.99;
/** Numbers per strand in `bindings`. */
const BINDING = 16;
const LAST = GUIDE_POINTS - 1;
const TAU = 2 * Math.PI;
/** Share of a guide's length at a share of its nodes: closer together where hair rounds the skull. */
const reached = (t: number) => t ** 1.25;

export const isGathered = (hair: FigureHair) => hair.tie !== "loose" && !recipeFor(hair).section;

/** The nearest few of some places on the scalp, by a grid over the template. */
export class Near {
  /** What the last search found, nearest first, and how many. */
  readonly found = new Int32Array(3);
  readonly away = new Float64Array(3);
  count = 0;
  private readonly cells = new Map<number, number[]>();
  private readonly places: number[] = [];
  private readonly size: number;

  constructor(size: number, places: readonly Vec[] = []) {
    this.size = size;
    for (const t of places) this.put(t);
  }

  put([x, y, z]: Vec): void {
    const { size, places, cells } = this;
    const id = places.length / 3;
    const key = this.key(Math.floor(x / size), Math.floor(y / size), Math.floor(z / size));
    const cell = cells.get(key);
    if (cell) cell.push(id);
    else cells.set(key, [id]);
    places.push(x, y, z);
  }

  /** Looks for up to `most`, first close by and then `rings` cells away. Says how many there are. */
  find([x, y, z]: Vec, most: 1 | 3, rings: number, fits?: (i: number) => boolean): number {
    const { size, places, found, away } = this;
    const [cx, cy, cz] = [Math.floor(x / size), Math.floor(y / size), Math.floor(z / size)];
    for (let ring = 1; ring <= rings; ring++) {
      let count = 0;
      for (let k = -ring; k <= ring; k++)
        for (let j = -ring; j <= ring; j++)
          for (let i = -ring; i <= ring; i++) {
            const cell = this.cells.get(this.key(cx + i, cy + j, cz + k));
            if (cell === undefined) continue;
            for (const id of cell) {
              const o = 3 * id;
              const d =
                (places[o]! - x) ** 2 + (places[o + 1]! - y) ** 2 + (places[o + 2]! - z) ** 2;
              if (count === most && d >= away[most - 1]!) continue;
              if (fits !== undefined && !fits(id)) continue;
              let at = count < most ? count++ : most - 1;
              for (; at > 0 && away[at - 1]! > d; at--) {
                away[at] = away[at - 1]!;
                found[at] = found[at - 1]!;
              }
              away[at] = d;
              found[at] = id;
            }
          }
      this.count = count;
      if (count === most) break;
    }
    return this.count;
  }

  private key(x: number, y: number, z: number): number {
    return x + 512 + 1024 * (y + 512 + 1024 * (z + 512));
  }
}

/** Points along a line, read by the distance from its start. */
class Track {
  readonly points: readonly Vec[];
  readonly distances: number[] = [0];
  readonly length: number;

  constructor(points: readonly Vec[]) {
    this.points = points;
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      length += long(...sub(points[i]!, points[i - 1]!));
      this.distances.push(length);
    }
    this.length = length;
  }

  at(s: number): Vec {
    const { points, distances } = this;
    const end = points.length - 1;
    if (s >= this.length) return add(points[end]!, [0, -1, 0], s - this.length);
    let low = 0;
    let high = end - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (distances[middle]! <= s) low = middle;
      else high = middle - 1;
    }
    const span = Math.max(1e-7, distances[low + 1]! - distances[low]!);
    // Never spend more than the travelled arc. Smooth the resulting
    // guide only when tracing the final high-resolution fibres.
    return along(points[low]!, points[low + 1]!, clamp((s - distances[low]!) / span, 0, 1));
  }

  /** The guide's nodes along it. */
  nodes(length = this.length): Vec[] {
    return Array.from({ length: GUIDE_POINTS }, (_, j) => this.at(length * reached(j / LAST)));
  }
}

interface Guide {
  path: Vec[];
  pin: number;
  length: number;
  /** Braid crossing phase, if the guide is a member of a plait. */
  braid?: number;
  /** Where it lies in a wound bun, by the share of the winding. */
  coil?: (u: number) => Vec;
}

interface PlaitMember {
  guide: Guide;
  root: Root;
  at: Vec;
}

/** What one guide does in its own way. */
interface Habit {
  /** Which side of the part it grows on. */
  side: number;
  /** How far out it lies among its neighbours, 0 to 1. */
  depth: number;
  /** Before the shoulder at 1, behind it at -1. */
  front: number;
  /** Its height at the tip. */
  hem: number;
  lean: Vec;
  /** Radians it turns around the whorl before it runs outwards. */
  turn: number;
  /** The part of the hair it belongs to. */
  kind: number;
}

/** The parts of a head of hair that are worn in their own way. */
const PLAIN = 0;
const FRINGE = 1;
const TENDRIL = 2;
const CLIPPED = 3;
/** In front of the ear, where hair hangs down whatever is done with the rest. */
const SIDEBURN = 4;
/** Gathered on the right, and one more on the left. Cornrows count on from here. */
const TIED = 5;
/** Nodes of gathered hair that lie on the skull, with the tie at the last of them. */
const PIN = 8;

/** Whether a place on the template lies at the ear, seen from the side. */
const overEar = ([x, , z]: Vec): number =>
  smooth(0.064, 0.05, z) * smooth(-0.006, 0.01, z) * smooth(0.045, 0.06, Math.abs(x));

/** Unroll the scalp with an equal-area azimuthal projection. Each square
 * feeds a single loc or box braid with its anchor near the middle. */
function squares(roots: readonly Root[], size: number, sections: readonly number[]) {
  const centres: Root[] = [];
  const cells = new Map<number, number>();
  const best: number[] = [];
  const counts: number[] = [];
  const owner = new Uint16Array(roots.length);
  for (const [i, r] of roots.entries()) {
    if (sections[i] === CLIPPED) continue;
    const [x, y, z] = sub(r.t, SKULL);
    const k = Math.sqrt(2 / (1 + y / long(x, y, z))) / size;
    const [u, v] = [x * k, z * k];
    const key = Math.floor(u) + 64 * Math.floor(v);
    const id = cells.get(key) ?? centres.length;
    const d = (u - Math.floor(u) - 0.5) ** 2 + (v - Math.floor(v) - 0.5) ** 2;
    if (d < (best[id] ?? Infinity)) {
      cells.set(key, id);
      centres[id] = r;
      best[id] = d;
    }
    owner[i] = id;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  // Partial squares along the hairline feed a neighbouring braid. Letting
  // them form their own leaves a handful of long isolated wires at the face.
  const guides = centres.filter((_, i) => counts[i]! >= roots.length * 0.003);
  const near = new Near(
    size,
    guides.map(({ t }) => t),
  );
  const remap = centres.map(({ t }) => (near.find(t, 1, 3) > 0 ? near.found[0]! : 0));
  return { guides, owner: owner.map((id) => remap[id]!) };
}

class Groomer {
  private readonly head: Head;
  private readonly skin: Collider;
  private readonly hair: FigureHair;
  private readonly styling: Styling;
  private next: () => number;
  private readonly seed: number;
  private readonly recipe;
  private readonly fibre;
  private readonly wet: boolean;
  private readonly top: number;
  private readonly bands = new Map<number, GroomedHair["bands"][number]>();
  private readonly tails = new Map<number, { at: Vec; axis: Vec; line: Track }>();
  private readonly plaits = new Map<number, { skull: number; track: Track }>();
  /** Offsets of the slow noise that neighbouring locks share. */
  private readonly drift: Vec;
  readonly scalp: Scalp;

  constructor(
    head: Head,
    skin: Collider,
    hair: FigureHair,
    next: () => number,
    hairline: number,
    seed: number,
  ) {
    this.seed = seed;
    this.recipe = recipeFor(hair);
    this.fibre = fibreOf(hair);
    this.head = head;
    this.skin = skin;
    this.hair = hair;
    this.styling = stylingOf(hair);
    if (hair.dressing?.part !== undefined) this.styling.flow = "part";
    this.next = next;
    this.wet = isWet(hair);
    this.top = head.toBody([0, CROWN, 0])[1];
    this.drift = [TAU * next(), TAU * next(), TAU * next()];
    const parted = this.styling.flow === "part" && canPart(hair);
    const natural = (hair.parting === "side" ? 0.034 : 0) + (parted ? (next() - 0.5) * 0.006 : 0);
    this.scalp = [
      parted ? (hair.dressing?.part !== undefined ? hair.dressing.part * 0.001 : natural) : 1,
      clamp((hair.style === "Receding hairline" ? 0.018 : 0) + 0.004 * hairline, -0.009, 0.024),
      hair.style === "Thinning" ? 0.87 : 0,
      parted && this.twins ? 1 : 0,
    ];
  }

  private get parted(): boolean {
    return this.scalp[0] !== 1;
  }

  density(t: Vec): number {
    const [x, y, z] = t;
    const [, recession, thin] = this.scalp;
    const d = margin(t, recession);
    if (d < -0.004) return 0;
    const hairline = 0.2 * smooth(-0.004, 0.001, d) + 0.8 * smooth(-0.001, 0.007, d);
    const split = this.parted
      ? smooth(0.0011, 0, Math.abs(x - this.middle(z))) * (this.twins ? 1 : smooth(-0.012, 0.02, z))
      : 0;
    // Hair that turns away on all sides of the whorl hides little there, so more of it grows.
    const [wx, wy, wz] = WHORL;
    const whorl = smooth(0.034, 0.006, long(x - wx, y - wy, z - wz));
    return hairline * mix(0.68, 1, whorl) * (1 - 0.9 * split) * (1 - thin * smooth(1.65, 1.7, y));
  }

  private clear(p: Vec, gap: number): void {
    const d = this.skin.read(p[0], p[1], p[2], gap);
    if (d >= gap) return;
    const push = Math.min(0.03, gap - d);
    for (let k = 0; k < 3; k++) p[k]! += push * this.skin.away[k]!;
  }

  /** Slow noise from -1 to 1 over the scalp. */
  private wander([x, y, z]: Vec, rate: number, channel: number): number {
    const [a, b, c] = this.drift;
    return (
      Math.sin(rate * (x + 0.61 * y) + a + channel) *
      Math.sin(rate * (0.83 * z - 0.52 * y) + b + 2.1 * channel) *
      (0.72 + 0.28 * Math.sin(2.3 * rate * (z - x) + c))
    );
  }

  /** Two tails or braids divide the hair all the way to the nape. */
  private get twins(): boolean {
    return (
      this.hair.tie === "twintails" || this.hair.tie === "braids" || this.recipe.gather === "twins"
    );
  }

  private middle(z: number): number {
    if (z >= WHORL[2]) return partAt(this.scalp[0], z);
    return this.twins ? partAt(0, WHORL[2]) * smooth(-0.05, WHORL[2], z) : WHORL[0];
  }

  private sideOf(t: Vec): number {
    // Without a part, hair near the middle falls to either side.
    if (!this.parted) return t[0] + 0.016 * this.wander(t, 150, 7) > WHORL[0] ? 1 : -1;
    return t[0] > this.middle(t[2]) ? 1 : -1;
  }

  /** The way hair is combed where a point of it lies, not yet along the skin. */
  private comb([x, y, z]: Vec, { side, lean, turn: curl, kind }: Habit, s: number): Vec {
    const { flow, sweep, aside, curtain } = this.styling;
    if (kind === SIDEBURN) return add([0.05 * side, -1, 0.1], lean, 0.5);
    // The short panels start by the temples, combed forward to meet the
    // fringe instead of following the long part behind the ears.
    if (kind === TENDRIL && this.hair.style === "Hime cut")
      return add([0, -0.5, smooth(1.595, 1.65, y)], lean);
    if (kind === FRINGE) {
      const way: Vec = curtain
        ? [0.95 * side, 0, 0.42]
        : [this.hair.style === "Hime cut" ? 9 * x : 5 * x + 0.16, 0, 1];
      return add(unit(way), lean);
    }
    const [wx, , wz] = WHORL;
    const out = unit([x - wx, 0, z - wz]);
    const turn = curl * Math.exp(-s / 0.012);
    const radial: Vec = [
      out[0] * Math.cos(turn) - out[2] * Math.sin(turn),
      0,
      out[2] * Math.cos(turn) + out[0] * Math.sin(turn),
    ];
    let way: Vec;
    if (flow === "back") {
      // Straight back over the top, back and down along the sides.
      const flank = smooth(1.69, 1.63, y);
      way = along([4 * x + aside, 0, -1], [0, -0.55, -1], flank);
      way = along(way, [2.5 * x, -1, -0.2], smooth(0.015, -0.03, z));
    } else if (flow === "part") {
      way = along(radial, [side, 0, -sweep * smooth(0.0, 0.1, z)], smooth(wz, wz + 0.035, z));
    } else {
      way = [radial[0] + aside * smooth(0, 0.08, z), 0, radial[2]];
    }
    // Below the crown everything is combed down, and a little back in front of the ear.
    if (flow !== "back")
      way = along(way, [0.12 * side, -1, -0.3 * smooth(0.03, 0.08, z)], smooth(1.69, 1.635, y));
    return add(unit(way), lean);
  }

  /** How far from the skin hair rides that has come `s` metres from its root over other hair. */
  private ride(s: number, depth: number): number {
    const { body, lift, liftAt } = this.styling;
    const press = this.wet ? 0.45 : 1;
    return (
      0.0014 +
      press * body * (0.22 + 0.78 * depth) * smooth(0, 0.11, s) +
      press * lift * (0.55 + 0.45 * depth) * (s / liftAt) * Math.exp(1 - s / liftAt)
    );
  }

  private get mullet() {
    return this.hair.style === "Wispy mullet" || this.hair.style === "Sleek mullet";
  }

  /** How long hair is cut at a height, beside the length on top. */
  private local([, y, z]: Vec): number {
    if (this.mullet && z < 0.009) return 1;
    const { sides, length } = this.hair;
    return mix(Math.min(1, sides / length), 1, smooth(1.6, 1.675, y));
  }

  private habit(t: Vec, kind: number): Habit {
    const { styling, hair, next, head } = this;
    const mess = hair.mess;
    const front = bearing(t[0], t[2]) + 14 * (next() - 0.5) < styling.front;
    const towardsCrown = smooth(1.6, 1.69, t[1]);
    const face = smooth(0.05, 0.11, t[2]);
    const fall = drop(hair);
    const shorter =
      this.local(t) -
      styling.layer * towardsCrown * (0.35 + 0.65 * next()) -
      styling.frame * face * (0.25 + 0.4 * next());
    const jag = styling.jag * (this.wander(t, 90, 3) + next() - 0.7);
    let hem = this.top - Math.max(0.03, fall * shorter) + jag;
    if (hair.style === "Angled bob") hem += fall * 0.39 * smooth(0.091, -0.035, t[2]);
    if (this.mullet) hem += fall * 0.46 * smooth(-0.02, 0.076, t[2]);
    if (kind === FRINGE) {
      // To the brows, or parted and out to the cheekbones.
      const away = styling.curtain ? smooth(0.004, 0.045, Math.abs(t[0] - this.middle(t[2]))) : 0;
      hem = Math.max(this.top - fall, head.toBody([0, mix(1.627, 1.575, away) + 0.5 * jag, 0])[1]);
    } else if (kind === TENDRIL) {
      // The blunt side panels of a Hime cut end together at the jaw.
      const jaw = hair.style === "Hime cut" ? 1.522 + jag : 1.545 - 0.05 * next();
      hem = Math.max(this.top - fall, head.toBody([0, jaw, 0])[1]);
    }
    return {
      kind,
      // Long hair is heavy enough to lie down past the whorl.
      turn:
        (hair.length < FALL_LENGTH ? 1.5 : 0.35) *
        smooth(0.05, 0.004, Math.hypot(t[0] - WHORL[0], t[2] - WHORL[2])),
      side: this.sideOf(t),
      depth: next(),
      front: front ? 1 : -1,
      hem,
      lean: [
        (0.1 + 0.32 * mess) * (0.6 * this.wander(t, 70, 0) + 0.5 * (next() - 0.5)),
        0,
        (0.1 + 0.32 * mess) * (0.6 * this.wander(t, 70, 1) + 0.5 * (next() - 0.5)),
      ],
    };
  }

  /** Long hair. It is combed away from its root, rides on the hair below it, and gives in to
   * gravity as it leaves the skull. The hem is cut level, whatever way the hair took. */
  private fall({ p, t, n }: Root, kind: number, available?: number): Guide {
    const { skin, head, styling } = this;
    const habit = this.habit(t, kind);
    if (available !== undefined) habit.hem = p[1] - available;
    const { hold, bend, tuck, lift } = styling;
    const { depth, hem, front } = habit;
    const panel =
      kind === TENDRIL && this.hair.style === "Hime cut" ? smooth(0.053, 0.079, t[2]) : undefined;
    const total = Math.max(0.03, p[1] - hem);
    const ds = clamp(total / 70, 0.0018, 0.006);
    // Only what reaches below the shoulder has to make way for it.
    const passes = smooth(0.0, 0.09, head.toBody([0, 1.455, 0])[1] - hem);
    const rise = 0.35 + 18 * lift;
    let d = unit(add(unit(across(this.comb(t, habit, 0), n)), n, rise * (0.6 + 0.6 * depth)));
    let at: Vec = [...p];
    const path: Vec[] = [at];
    // Hair that comes to rest on the shoulder is no longer than it was cut to fall.
    let spare = Infinity;
    for (let s = ds; path.length < 230; s += ds) {
      if ((at[1] <= hem && s > 0.02) || spare < 0) break;
      spare -= ds;
      const near = skin.read(at[0], at[1], at[2]);
      const g: Vec = [skin.away[0]!, skin.away[1]!, skin.away[2]!];
      const here = head.toTemplate(at);
      const height = this.ride(s, depth);
      const touching = smooth(height + 0.026, height + 0.006, near);
      const held = mix(smooth(0.12, 0.03, s), 1, hold);
      let v: Vec = add(
        [0, -1.3 * smooth(0, 0.055, s), 0],
        across(this.comb(here, habit, s), g),
        touching * held,
      );
      // The hair beneath carries it. What lies on top of the skull sinks onto that.
      const short = (height - near) / 0.008;
      if (short > 0) {
        v = add(v, g, -Math.min(0, dot(v, g)) + Math.min(1.4, short));
      } else v = add(v, g, Math.max(-1, short) * touching * (0.15 + Math.max(0, g[1])));
      // It divides at the neck, and slides off the shoulder to the front or to the back.
      if (spare === Infinity && here[1] < 1.5 && g[1] > 0.35 && near < height + 0.006)
        spare = at[1] - hem + 0.004;
      const neck = passes * smooth(1.6, 1.5, here[1]) * smooth(1.36, 1.4, here[1]);
      if (neck > 0) {
        const level = neck * Math.max(0, g[1]) * smooth(height + 0.05, height + 0.015, near);
        v = add(v, [-0.2 * Math.sign(here[0]), 0.35, 1.9 * front], level);
        v[2] +=
          (front > 0
            ? 0.3
            : (-0.24 - 0.42 * smooth(0.02, 0.07, Math.abs(here[0]))) *
              smooth(-0.095, -0.055, here[2])) * neck;
        v[0] -= 1.6 * neck * Math.sign(here[0]) * smooth(0.1, 0.15, Math.abs(here[0]));
      }
      // Beside the face, however broad it is.
      const face = smooth(0.074, 0.09, here[2]) * smooth(1.45, 1.5, here[1]);
      if (kind === PLAIN && face > 0) {
        const over = face * smooth(1.645, 1.625, here[1]);
        v = add(v, [1.1 * habit.side, 0, -0.7], over * smooth(0.082, 0.055, Math.abs(here[0])));
      }
      if (panel !== undefined) {
        // Keep the full width of the panel from the ear to the cheek.
        const weight = smooth(1.675, 1.595, here[1]);
        v[0] += 30 * (habit.side * mix(0.082, 0.069, panel) - here[0]) * weight;
        v[2] += 32 * (mix(0.061, 0.108, panel) - here[2]) * weight;
      }
      const left = at[1] - hem;
      if (tuck !== 0 && left < 0.1 && kind === PLAIN) {
        const inward = unit([-here[0], 0, 0.012 - here[2]]);
        const bow = tuck * smooth(0.1, 0.01, left);
        v = add(v, inward, 1.5 * bow);
        if (bow < 0) v[1] -= 0.9 * bow;
      }
      const turn = 1 - Math.exp(-ds / (bend * (1 + 1.3 * (1 - touching))));
      d = unit(along(d, unit(v), turn));
      at = add(at, d, ds);
      this.clear(at, Math.min(0.0035, 0.0006 + 0.05 * s));
      path.push(at);
    }
    const track = new Track(path);
    const length = Math.min(track.length, available ?? Infinity);
    return { path: track.nodes(length), pin: 0, length };
  }

  /** Short hair holds the angle it grows at and turns towards the way it is combed. */
  private crop({ p, t, n }: Root, kind: number): Guide {
    const { skin, head, styling, hair, next } = this;
    const habit = this.habit(t, kind);
    const { top, side, crest, bend, blendLine, flanks, lie } = styling;
    const rear = styling.graduated ? smooth(0.03, -0.015, t[2]) : 0;
    const up =
      kind === CLIPPED || kind === SIDEBURN
        ? 0
        : mix(smooth(...blendLine, t[1]), smooth(1.575, 1.7, t[1]), rear);
    const brow = smooth(0.045, 0.1, t[2]) * smooth(1.645, 1.668, t[1]);
    // The length on top runs out towards the back of the head.
    const behind = mix(1, styling.behind, smooth(0.045, -0.035, t[2]));
    // A cut can add fullness to short sides, but even after styling a
    // cropped guide must fit the length used for its strand budget.
    const flank = Math.min(
      hair.length,
      kind === SIDEBURN ? Math.min(0.019, hair.sides) : hair.sides * flanks,
    );
    const mine =
      mix(flank, Math.max(flank, hair.length * behind), up) *
      (1 - (0.05 + 0.22 * hair.mess) * next());
    // Barbers taper towards the hairline.
    const edge = margin(t, this.scalp[1]);
    const flat = hair.style === "High top" && styling.flow === "up";
    const ceiling = flat ? Math.max(0.001, this.top + 0.79 * hair.length - p[1]) : Infinity;
    const total = Math.min(
      ceiling,
      Math.max(0.001, mine * mix(1, 0.5 + 0.5 * smooth(0, 0.035, edge), 1 - up)),
    );
    const steps = Math.max(6, Math.ceil(total / 0.0025));
    const ds = total / steps;
    const scatter =
      (0.1 + 0.42 * hair.mess) * (0.6 * this.wander(t, 130, 2) + 0.6 * (next() - 0.5));
    // Hair stands on top of the head, and hangs where the skull turns down.
    const stand = mix(1, mix(0.45, 1, smooth(0.25, 0.8, n[1])), lie * up);
    const from = Math.min(1.5, mix(side[0], top[0], up) * stand + crest * brow + scatter);
    const to = mix(side[1], top[1], up) - 0.3 * crest * brow + 0.6 * scatter;
    const way = (angle: number, at: Vec, g: Vec, s: number): Vec => {
      const c = across(this.comb(at, habit, s), g);
      return add(
        [c[0] * Math.cos(angle), c[1] * Math.cos(angle), c[2] * Math.cos(angle)],
        g,
        Math.sin(angle),
      );
    };
    const roof =
      styling.body * (0.35 + 0.65 * habit.depth) +
      0.75 * total * Math.sin(Math.max(0, from)) * mix(0.24, 0.75, brow * crest);
    let d = unit(way(from, t, n, 0));
    let at: Vec = [...p];
    const path: Vec[] = [at];
    for (let i = 0; i < steps; i++) {
      const s = (i + 1) * ds;
      const u = s / total;
      const near = skin.read(at[0], at[1], at[2]);
      const g: Vec = near < 0.055 ? [skin.away[0]!, skin.away[1]!, skin.away[2]!] : n;
      const here = head.toTemplate(at);
      let v = way(mix(from, to, smooth(0, 0.8, u)), here, g, s);
      if (flat) v = along(v, [n[0] * 0.065, 1, n[2] * 0.06], up);
      else v[1] -= smooth(0.03, 0.12, s) * 0.7;
      if (styling.flow === "back" && kind === PLAIN)
        v[1] += 2.4 * overEar(here) * smooth(1.628, 1.612, here[1]);
      const floor = 0.0005 + 0.1 * Math.min(s, 0.04) * (0.4 + habit.depth);
      // What stands further off than the cut has body is brushed down onto the rest.
      const above = near - roof * smooth(0, 0.03, s) - 0.002;
      if (above > 0 && near < 0.055) v = add(v, g, -1.3 * lie * Math.min(1, above / 0.012));
      d = unit(along(d, unit(v), 1 - Math.exp(-ds / Math.min(bend, 0.35 * total))));
      at = add(at, d, ds);
      this.clear(at, floor);
      path.push(at);
    }
    const track = new Track(path);
    return { path: track.nodes(), pin: 0, length: track.length };
  }

  /** Coils that hold each other up stand away from the skull on all sides. */
  private burst({ p, t }: Root): Guide {
    const { hair, head, next } = this;
    const middle = head.toBody([0, 1.622, 0.016]);
    const out = unit(sub(p, middle));
    // Round off towards the face and the neck, as it is shaped with the shears.
    const edge = 0.5 + 0.5 * smooth(0, 0.036, margin(t, 0));
    const size =
      long(...sub(p, middle)) +
      coilReach(hair.length * this.local(t)) * edge * (0.97 + 0.07 * this.wander(t, 60, 4));
    const goal = add(middle, unit([1.03 * out[0], out[1] + 0.16 * edge, out[2]]), size);
    const reach = 1 - 0.36 * next() ** 1.5;
    const bow: Vec = [0.012 * (next() - 0.5), 0.012 * (next() - 0.5), 0.012 * (next() - 0.5)];
    const path = Array.from({ length: GUIDE_POINTS }, (_, j) => {
      const u = reached(j / LAST) * reach;
      return add(along(p, goal, u), bow, Math.sin(Math.PI * u));
    });
    return { path, pin: 0, length: new Track(path).length };
  }

  /** Where a line from the middle of the skull leaves it. */
  private surface(towards: Vec, off: number): Vec {
    const from = this.head.toBody(SKULL);
    const way = unit(towards);
    let s = 0.05;
    for (let i = 0; i < 24; i++) {
      const p = add(from, way, s);
      const left = off - this.skin.read(...p);
      s += clamp(left, -0.01, 0.01);
      if (Math.abs(left) < 0.0002) break;
    }
    return add(from, way, s);
  }

  /** How a bundle as thick as `gap` hangs from a place, given a push. */
  private hang(from: Vec, way: Vec, length: number, gap: number, bend: number): Vec[] {
    const ds = 0.006;
    let d = unit(way);
    let at = from;
    const path = [at];
    for (let s = ds; s < length + ds; s += ds) {
      d = unit(along(d, [0, -1, 0], 1 - Math.exp(-ds / bend)));
      at = add(at, d, ds);
      const before = at;
      at = [...at];
      this.clear(at, gap * smooth(0, 0.03, s));
      // It slides along what it meets.
      if (at[0] !== before[0] || at[1] !== before[1] || at[2] !== before[2])
        d = unit(along(d, unit(sub(at, path.at(-1)!)), 0.6));
      path.push(at);
    }
    // A bundle is stiffer than the corner of a shoulder.
    for (let pass = 0; pass < 14; pass++) {
      for (let i = 2; i < path.length - 1; i++) {
        const middle = along(path[i - 1]!, path[i + 1]!, 0.5);
        this.clear(middle, gap);
        path[i] = along(path[i]!, middle, 0.7);
      }
    }
    return path;
  }

  /** The tie and the line of the tail that hangs from it. Everyone in the tail shares it. */
  private tail(side: number) {
    const known = this.tails.get(side);
    if (known) return known;
    const { hair, head } = this;
    const { towards, rise } = tieOf(hair, side);
    const at = this.surface(towards, 0.013 * head.scale);
    this.skin.read(...at);
    const out = unit([this.skin.away[0]!, this.skin.away[1]!, this.skin.away[2]!]);
    const axis = unit(add(out, [0, 1, 0], rise));
    const twins = this.twins;
    const pinned = this.recipe.section === "temples";
    const line = new Track(
      this.hang(
        at,
        pinned ? add(axis, [0, -1, 0], 2.7) : axis,
        hair.length + 0.01,
        pinned ? 0.008 : twins ? 0.012 : 0.016,
        pinned ? 0.012 : 0.034,
      ),
    );
    const made = { at, axis, line };
    this.tails.set(side, made);
    return made;
  }

  /** Over the skull towards a place on it, on top of the hair that is combed the same way. */
  private sweep({ p, t }: Root, goal: Vec, nodes: number, height: number): Vec[] {
    const centre = this.head.toBody(SKULL);
    const [d0, d1] = [sub(p, centre), sub(goal, centre)];
    const [r0, r1] = [long(...d0), long(...d1)];
    const [start, axis] = [unit(d0), unit(d1)];
    // At a low tie the forehead and nape can be antipodes. Bias the
    // bisector over the crown so the arc cannot take a shortcut down the face.
    let middle = add(start, axis);
    if (axis[1] < 0 && start[2] > 0) {
      const chord = unit(sub(start, axis));
      middle = add(middle, add([0, 1, 0], chord, -chord[1]), 0.48 * smooth(0, 0.8, start[2]));
    }
    middle = unit(middle);
    const { hair, head } = this;
    const sag =
      0.0035 * hair.mess * this.wander(t, 85, 6) +
      (this.recipe.section ? 0.009 : this.recipe.gather === "loose" ? 0.006 : 0);
    const path: Vec[] = [p];
    for (let i = 1; i < nodes; i++) {
      const u = i / nodes;
      const way = unit(along(along(start, middle, u), along(middle, axis, u), u));
      const q = add(centre, way, mix(r0, r1, u));
      if (this.parted && hair.dressing?.part !== undefined) {
        const divide =
          smooth(-0.02, 0.04, t[2]) * smooth(0.06, 0, Math.abs(t[0] - this.middle(t[2])));
        q[0] += 0.018 * this.sideOf(t) * divide * Math.sin(Math.PI * u) * (1 - u);
      }
      const twist = this.recipe.twist ?? 0;
      q[1] += twist * 0.014 * Math.sin(Math.PI * u) * (t[0] > 0 ? 1 : 0.4);
      q[0] += twist * 0.01 * Math.sin(Math.PI * u) * smooth(0.04, -0.03, t[2]);
      q[1] -= sag * Math.sin(Math.PI * u);
      // Over the ear, not across it.
      const here = head.toTemplate(q);
      q[1] += overEar(here) * Math.max(0, 1.613 - here[1]) * head.scale;
      path.push(q);
    }
    path.push(goal);
    for (let i = 2; i < nodes; i++)
      path[i] = along(path[i]!, along(path[i - 1]!, path[i + 1]!, 0.5), 0.5);
    path.pop();
    for (let i = 1; i < nodes; i++) {
      const q = path[i]!;
      const near = this.skin.read(...q);
      const ride = 0.0016 + height * smooth(0, 0.5, i / nodes);
      // Follow the skull both ways: down onto it as well as out of it.
      for (let k = 0; k < 3; k++) q[k]! += clamp(ride - near, -0.012, 0.03) * this.skin.away[k]!;
    }
    return path;
  }

  /** A lock that almost reaches the tie slips off its own swept path.
   * End the supported section progressively so the ends fan out instead
   * of forming a second, blunt tail beside the ear. */
  private slip(root: Root, budget: number, sweep: Vec[]): Guide {
    if (budget < 0.1) return this.escape(root, budget);
    const path = new Track(sweep);
    const drift = this.wander(root.t, 79, 3);
    const loose = clamp(
      0.026 + 0.45 * (path.length - budget) + 0.019 * drift + this.next() * 0.015,
      0.017,
      Math.min(0.093, budget * 0.38),
    );
    const s = budget - loose;
    const at = path.at(s);
    const tangent = unit(sub(at, path.at(s - 0.007)));
    const out = unit(sub(at, this.head.toBody(SKULL)));
    const rest = this.hang(
      at,
      add(tangent, out, 0.16 + 0.1 * drift),
      loose,
      0.004,
      0.022 + 0.008 * drift,
    );
    const guided = path.points.filter((_, i) => path.distances[i]! < s);
    const route = new Track([...guided, ...rest]);
    const length = Math.min(route.length, budget);
    return { path: route.nodes(length), length, pin: 0 };
  }

  /** Fine and very short hairs leave the sweep near the temple. */
  private escape(root: Root, budget: number): Guide {
    const side = this.sideOf(root.t);
    // Brush nape hairs back along the neck. Just in front of the ear
    // they follow the temple instead of hanging straight over the face.
    if (root.t[2] < SKULL[2] - 0.019 && root.t[1] < SKULL[1] + 0.02) {
      const way = add([-side * 0.36, -0.75, -0.72], root.n, 0.45);
      const line = new Track(this.hang(root.p, way, budget, 0.002, 0.036));
      const length = Math.min(line.length, budget);
      return { path: line.nodes(length), length, pin: 0 };
    }
    const drift = this.wander(root.t, 88, 4);
    const depth = smooth(0, 0.064, Math.abs(root.t[0]));
    const temple = this.surface(
      [side * 0.082, 0.025 + 0.012 * drift, -0.058 + 0.029 * depth + 0.022 * drift],
      0.005 + 0.005 * this.next(),
    );
    const section = [...this.sweep(root, temple, 12, 0.003 + 0.006 * this.next()), temple];
    const over = new Track(section);
    if (budget > over.length) {
      const hanging = this.hang(
        temple,
        [-side * (0.25 + 0.2 * drift), -0.63 + 0.13 * depth, -0.95],
        budget - over.length,
        0.004,
        0.044 + 0.016 * drift,
      );
      section.push(...hanging.slice(1));
    }
    const route = new Track(section);
    const length = Math.min(route.length, budget);
    return { path: route.nodes(length), length, pin: 0 };
  }

  /** A French roll takes up hair at successive heights along the back
   * of the fitted skull. Each layer wraps the seam and tucks inwards. */
  private fold(root: Root, budget: number): Guide {
    const { towards } = tieOf(this.hair, 1);
    const height = clamp((root.t[1] - 1.56) / 0.146 + 0.08 * (this.next() - 0.5), 0, 1);
    const y = clamp(towards[1] + 0.107 * height - 0.025, -0.064, 0.09);
    const x = towards[0] + 0.023 * height;
    const axis = unit([x, y, towards[2]]);
    const at = this.surface(axis, 0.014 + 0.006 * this.next());
    const across = unit(cross(axis, [0, 1, 0]));
    const up = cross(across, axis);
    const side = root.t[0] > 0 ? 1 : -1;
    const radius = 0.011 + 0.008 * Math.sin(Math.PI * height) + 0.004 * this.next();
    const start = add(at, across, side * 0.77 * radius);
    const path = this.sweep(root, start, PIN, 0.003 + 0.007 * this.next());
    const swept = [...path, start];
    const free = budget - new Track(swept).length;
    if (free < 0.014) return this.slip(root, budget, swept);
    return this.wind(path, start, free, (u) => {
      const phase = u * TAU * (side > 0 ? 1.32 : 0.93);
      const width = radius * (1 - 0.72 * u);
      const point = add(at, across, side * width * Math.cos(phase));
      const out = width * (Math.sin(phase) + 0.48);
      return add(add(point, axis, out), up, Math.sin(u * Math.PI) * 0.024 * (1 - 0.76 * height));
    });
  }

  /** Gathered into a tail or a bun. */
  private tied(root: Root, side: number, budget: number): Guide {
    const { hair, next } = this;
    const { style, volume, mess } = hair;
    if (this.recipe.gather === "fold") return this.fold(root, budget);
    const { at, axis, line } = this.tail(side);
    const twins = this.twins;
    const depth = next();
    // Hair keeps the side of the bundle that it comes from.
    const across1 = unit(cross(axis, Math.abs(axis[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0]));
    const across2 = cross(axis, across1);
    const from = sub(root.p, at);
    const angle =
      Math.atan2(dot(from, across2), dot(from, across1)) + (0.5 + mess) * (next() - 0.5);
    const place = Math.sqrt(0.08 + 0.92 * next());
    // Locs are ropes, and a bundle of them is thicker by far.
    const thick = hair.locks ? 1.7 : 1;
    const neck = (twins ? 0.0052 : 0.0068) * thick;
    const around = (radius: number, turn: number): Vec =>
      add(
        add([0, 0, 0], across1, radius * place * Math.cos(turn)),
        across2,
        radius * place * Math.sin(turn),
      );
    const path = this.sweep(root, at, PIN, 0.002 + (0.004 + 0.012 * volume) * depth);
    const near = around(neck, angle);
    for (let i = 4; i < path.length; i++) path[i] = add(path[i]!, near, smooth(3, PIN, i));
    const tie = add(at, near);
    const swept = [...path, tie];
    const free = budget - new Track(swept).length;
    if (free < 0.014) return this.slip(root, budget, swept);
    if (hair.tie === "bun")
      return this.coil(path, tie, axis, across1, across2, place, free, root.t);
    const band = { at: add(at, axis, 0.004), axis, radius: (twins ? 0.0085 : 0.0105) * thick };
    if (this.recipe.wrap && depth < 0.045 && free > 0.11) {
      // A narrow lock hides the elastic in a turn and tucks under itself.
      return this.wind(path, tie, free, (u) =>
        add(add(at, axis, 0.001 + u * 0.009), around(0.011 / place, angle + TAU * 1.22 * u)),
      );
    }
    if (this.recipe.section === "temples") {
      this.bands.set(side, { at: add(at, axis, 0.006), axis, radius: 0.012, clip: true });
    } else if (!this.recipe.wrap) this.bands.set(side, band);
    const length = free / Math.hypot(1, (TAU * this.fibre.radius) / this.fibre.period);
    const full =
      (twins ? 0.019 : 0.027) *
      (hair.locks ? 1.3 : 1) *
      (0.62 + 0.76 * volume) *
      (style === "Half-up"
        ? 0.8
        : this.recipe.section === "temples"
          ? 0.47
          : this.recipe.gather === "cascade"
            ? 1.08
            : 1);
    let frame = across1;
    for (let i = PIN; i <= LAST; i++) {
      const u = (i - PIN) / (LAST - PIN);
      const s = u ** 1.15 * length;
      if (i === PIN) {
        path.push(tie);
        continue;
      }
      const q = line.at(s);
      const way = unit(sub(line.at(s + 0.006), q));
      frame = unit(across(frame, way));
      const other = cross(way, frame);
      // Tight at the band, fullest a hand below it, thin at the ends.
      const radius =
        mix(neck, full, smooth(0, 0.085, s)) * mix(1, 0.42, smooth(0.35, 1, s / length));
      const turn = angle + 0.5 * u + 0.5 * mess * Math.sin(3 * angle + 5 * u);
      const p = add(
        add(q, frame, radius * place * Math.cos(turn)),
        other,
        radius * place * Math.sin(turn),
      );
      this.clear(p, 0.004);
      path.push(p);
    }
    return this.finishTail(path, free);
  }

  /** Trim by the distance actually travelled. Turns around the bundle and
   * shoulder contact can spend more than the centreline alone. */
  private finishTail(path: Vec[], budget: number, braid?: number): Guide {
    const track = new Track(path.slice(PIN));
    const length = Math.min(budget, track.length);
    if (track.length > length) {
      for (let j = PIN + 1; j <= LAST; j++) path[j] = track.at((length * (j - PIN)) / (LAST - PIN));
    }
    return { path, pin: PIN, length, ...(braid === undefined ? {} : { braid }) };
  }

  /** Wind and pin an arc-length-limited section. Sample the curve again for
   * the visible fibres so a tightly wound lock has no polygonal corners. */
  private wind(path: Vec[], start: Vec, budget: number, curve: (t: number) => Vec): Guide {
    const points = [start];
    for (let i = 1; i <= 72; i++) {
      const p = along(start, curve(i / 72), smooth(0, 0.09, i / 72));
      this.clear(p, 0.0025);
      points.push(p);
    }
    const track = new Track(points);
    const length = Math.min(budget, track.length);
    const coil = (u: number) => track.at(u * length);
    for (let i = PIN; i <= LAST; i++) path.push(coil((i - PIN) / (LAST - PIN)));
    return { path, pin: LAST, length, coil };
  }

  /** A twisted rope of hair wound around its tie, from the middle out and under. */
  private coil(
    path: Vec[],
    at: Vec,
    axis: Vec,
    x: Vec,
    y: Vec,
    place: number,
    budget: number,
    root: Vec,
  ): Guide {
    const { hair, next } = this;
    const { mess, volume, style } = hair;
    const size = (0.84 + 0.4 * volume) * (0.86 + 0.42 * clamp(hair.length - 0.3, 0, 0.5));
    const { gather } = this.recipe;
    const rope = (gather === "loose" ? 0.015 : gather === "twins" ? 0.009 : 0.0118) * size;
    const turns = style === "Chignon" ? 1.6 : gather === "rosettes" ? 2.42 : 1.9;
    const loose = mess > 0.7 ? next() ** 2.5 : 0;
    const angle = TAU * next();
    const slip = 0.35 * mess * (next() - 0.5);
    const lobe = root[0] < -0.032 ? -1 : root[0] > 0.032 ? 1 : 0;
    const centre =
      gather === "rosettes"
        ? add(add(at, x, 0.027 * lobe), y, 0.012 * Math.abs(lobe) + 0.006 * lobe)
        : at;
    return this.wind(path, at, budget, (u) => {
      const wound = 0.6 + slip + TAU * turns * u * (gather === "rosettes" && lobe < 0 ? -1 : 1);
      const wobble = mess * 0.0034 * Math.sin(2.7 * wound + 1.3);
      const out = (0.006 + 0.0225 * u ** 0.8) * size + wobble;
      const up = mix(0.033, 0.0105, u ** 1.5) * size + 0.6 * wobble;
      const radial = add(add([0, 0, 0], x, Math.cos(wound)), y, Math.sin(wound));
      // Three crossing bundles share a coiled centreline and take turns
      // passing over one another. Keep the lanes coherent across roots.
      const woven = gather === "braided";
      const strand = 3.05 * wound + (TAU / 3) * Math.floor((3 * angle) / TAU);
      const twist = angle + 1.05 * wound;
      const radius = rope * place * (1 + 1.5 * loose * smooth(0.25, 1, u));
      const crosswise = woven
        ? 0.009 * Math.cos(strand) + 0.44 * radius * Math.cos(angle)
        : radius * Math.cos(twist);
      const height = woven
        ? 0.005 * Math.sin(2 * strand) + 0.44 * radius * Math.sin(angle)
        : radius * Math.sin(twist);
      return add(
        add(
          centre,
          radial,
          (out + crosswise) * (gather === "rosettes" ? 0.92 - 0.18 * Math.abs(lobe) : 1),
        ),
        axis,
        Math.max(0.002, up + height - (gather === "rosettes" ? 0.014 * Math.abs(lobe) : 0)),
      );
    });
  }

  /** Drawn into a braid that starts on the skull. All bundles follow one line. */
  private braided(root: Root, lane: number, side: number, budget: number): Guide {
    const { hair, next } = this;
    const { style, tie } = hair;
    const rows = style === "Cornrows";
    const woven = style === "Dutch braid" || style === "French braid";
    const key = lane * 2 + (side > 0 ? 1 : 0);
    let line = this.plaits.get(key);
    if (!line) {
      const marks = rows
        ? ROWS[lane]!
        : style === "Side braid"
          ? SIDE_PLAIT
          : tie === "braids"
            ? PLAITS
            : PLAIT;
      const off = rows ? 0.0055 : style === "Dutch braid" ? 0.013 : 0.009;
      const over = marks.map(([x, y, z]) => {
        const p = this.head.toBody([side * Math.abs(x), y, z]);
        const near = this.skin.read(...p);
        for (let k = 0; k < 3; k++) p[k]! += clamp(off - near, -0.03, 0.03) * this.skin.away[k]!;
        return p;
      });
      const skull = new Track(over);
      const end = over.at(-1)!;
      const way = unit(sub(end, over.at(-2)!));
      const free = hair.length;
      const slack = rows ? 1 - 0.03 * lane + 0.03 * (next() - 0.5) : 1;
      const rest = this.hang(end, way, free * slack, rows ? 0.007 : 0.013, 0.05);
      line = { skull: skull.length, track: new Track([...over, ...rest.slice(1)]) };
      this.plaits.set(key, line);
    }
    const { skull, track } = line;
    const onSkull = (i: number) => (skull * i) / PIN;
    const { t } = root;
    const arc = Math.atan2(t[2] - SKULL[2], t[1] - SKULL[1]);
    // A side braid must gather behind the ear before coming forwards.
    // The shortcut to the final mark would drape the opposite temple over the eyes.
    const join = rows
      ? Math.round(clamp(0.9 + (PIN * (1.05 - Math.min(arc, 1))) / 3.1, 1, PIN))
      : style === "Side braid"
        ? PIN - 3
        : woven
          ? Math.round(PIN * clamp(0.5 - arc / 2.95, 0.25, 1))
          : PIN;
    const goal = track.at(onSkull(join));
    const spread = Math.sqrt(next());
    const path = this.sweep(
      root,
      goal,
      join,
      rows ? 0.0015 * spread : 0.002 + 0.008 * spread * hair.volume,
    );
    for (let i = join; i <= PIN; i++) path.push(track.at(onSkull(i)));
    const free = budget - new Track(path).length;
    if (free < 0.014) return this.slip(root, budget, path);
    const length = Math.min(track.length - skull, free / (rows ? 1.14 : 1.22));
    for (let i = PIN + 1; i <= LAST; i++)
      path.push(track.at(skull + (length * (i - PIN)) / (LAST - PIN)));
    return this.finishTail(path, free, join);
  }

  /** Render the curl around a minimally turning frame. The dynamics solver sees
   * only the smoother centreline, so small helices do not jack up its stiffness. */
  private trace(
    guide: Guide,
    { t: place }: Root,
    style: Curl,
    locks: Float32Array,
    start: number,
    undercut: boolean,
    dressing: Dressing,
    fine: boolean,
  ): number {
    const { next, hair } = this;
    const { path, length, pin, braid } = guide;
    const { points } = style;
    const period =
      braid !== undefined || hair.locks ? style.period : mix(style.period, 0.064, dressing.curl);
    const radius = mix(style.radius, 0.008, dressing.curl) * (1 - 0.84 * dressing.comb);
    const water = this.wet ? 1 : dressing.mist;
    const { locks: matted } = hair;
    const rows = hair.style === "Cornrows";
    const boxed = individualBraids(hair.style);
    const phase = matted
      ? TAU * next()
      : Math.PI * (2.2 * this.wander(place, 45, 5) + 0.35 * next());
    const direction = next() < 0.5 ? -1 : 1;
    const pitch = (TAU * (0.9 + 0.2 * next())) / period;
    const bundle = (Math.floor(next() * 3) * TAU) / 3;
    const radial = Math.sqrt(next());
    const size =
      radius * (0.75 + 0.45 * next()) * (1 - 0.28 * water) * smooth(0.012, 0.055, length);
    const width =
      (boxed ? 0.0031 : matted && !rows ? 0.0056 : 0.0022 + 0.0022 * hair.mess) *
      (matted ? 1 : 1 - 0.45 * water) *
      (fine ? 0.035 : 1) *
      (1 - 0.22 * dressing.comb);
    let frame: Vec = [1, 0, 0];
    for (let i = 0; i < points; i++) {
      const t = i / (points - 1);
      const f = t * LAST;
      const a = Math.min(LAST - 1, Math.floor(f));
      const q =
        guide.coil && f > PIN ? guide.coil((f - PIN) / (LAST - PIN)) : spline(path, a, f - a);
      if (undercut) {
        // Zero spread leaves these fibres outside the twist or plait.
        locks.set([...q, 0], start + 4 * i);
        continue;
      }
      const tangent = unit(sub(path[a + 1]!, path[a]!));
      if (braid !== undefined && f >= braid) frame = [1, 0, 0];
      const normal = across(frame, tangent);
      frame = long(...normal) > 0.05 ? unit(normal) : unit(cross(tangent, [0, 0, 1]));
      const other = cross(tangent, frame);
      // Metres along the hair, or along the tail below its tie.
      const s = pin > 0 ? (length * Math.max(0, f - PIN)) / (LAST - PIN) : length * reached(t);
      let spread = width * (pin > 0 ? smooth(0, 3, f) : smooth(0, matted ? 0.02 : 0.045, s));
      let u = 0;
      let v = 0;
      if (braid !== undefined && f >= braid) {
        const travel = f < PIN ? (f - PIN) * 0.034 : s;
        const weave = (TAU * travel) / period + bundle;
        const taper = rows ? 1 - 0.82 * smooth(length - 0.061, length, travel) : 1;
        const r =
          (rows ? 0.0042 : hair.tie === "braids" ? 0.0095 : 0.0135) *
          taper *
          (1 - 0.36 * t) *
          // It grows with the hair it takes up on its way.
          mix(rows ? 0.7 : 0.55, 1, smooth(1, PIN, f)) *
          smooth(braid - 0.6, braid + 0.36, f);
        const loop = r * smooth(length - 0.005, length - (rows ? 0.019 : 0.046), travel);
        const depth = r * 0.58 * radial;
        u = loop * Math.sin(weave) + depth * Math.sin(phase);
        v =
          (hair.style === "Dutch braid" ? -1 : 1) * 0.58 * loop * Math.sin(2 * weave) +
          depth * Math.cos(phase);
        spread = rows
          ? 0.0015 * taper
          : 0.0016 * (1 + 1.2 * smooth(length - 0.025, length, travel));
      } else if (boxed) {
        spread *= 1 - 0.38 * smooth(0.82, 1, t);
      } else if (matted) {
        spread *= (0.88 + 0.38 * radial) * (1 - 0.22 * smooth(0.91, 1, t));
        const turn = phase + direction * pitch * s;
        u = 0.0016 * Math.sin(turn) * smooth(0, 0.05, s);
        v = 0.0016 * Math.cos(turn) * smooth(0, 0.05, s);
      } else if (braid === undefined && pin !== LAST) {
        const turn = phase + direction * pitch * s + 0.14 * Math.sin(phase + s * 41);
        const grown = smooth(0, Math.min(length * 0.6, period * 0.75, 0.075), s);
        u = grown * size * Math.sin(turn);
        v = grown * size * (hair.curl > 0.42 || dressing.curl > 0.3 ? 1 : 0.42) * Math.cos(turn);
      } else if (pin === LAST) spread *= mix(1, 0.72, smooth(PIN - 1, PIN + 1, f));
      const lock = add(add(q, frame, u), other, v);
      if (i > 0 && length > 0.02) this.clear(lock, lockClearance(spread));
      locks.set([...lock, spread], start + 4 * i);
    }
    // How far its hair reaches from its centre.
    if (undercut) return 0;
    if (braid !== undefined) return rows ? 0.006 : hair.tie === "braids" ? 0.012 : 0.016;
    return 1.1 * (matted ? 0.0016 : hair.curl > 0.2 ? size : 0) + 0.8 * width;
  }

  private section(t: Vec, edge: number): number {
    const { hair } = this;
    const [x, y, z] = t;
    const wide = Math.abs(x);
    // Locs are drawn up from the temple with the rest.
    const swept =
      hair.tie !== "loose" || (hair.length < FALL_LENGTH && this.styling.flow === "back");
    if (swept && !hair.locks && z > 0.046 && y < 1.605 + 0.004 * this.wander(t, 190, 10))
      return SIDEBURN;
    if (hair.style === "Cornrows")
      return TIED + 2 * Math.min(ROWS.length - 1, Math.floor(wide / LANE)) + (x < 0 ? 1 : 0);
    if (hair.fringe && z > 0.07 && wide < 0.058 + 0.004 * this.wander(t, 200, 8) && edge < 0.026)
      return FRINGE;
    if (hair.style === "Hime cut" && z > 0.053 && wide > 0.042 && edge < 0.043) return TENDRIL;
    if (hair.tie === "loose") {
      // Sides cut short under long hair are cropped, as they are under a tail.
      const under = hair.length >= FALL_LENGTH && hair.sides < FALL_LENGTH;
      if (this.mullet) return under && y < 1.663 && z > 0.009 ? CLIPPED : PLAIN;
      return under && y < 1.65 ? CLIPPED : PLAIN;
    }
    if (looseSection(this.recipe, t, this.wander(t, 164, 9))) return PLAIN;
    const tendrils = this.recipe.tendrils ?? (hair.mess >= 0.8 ? 0.007 : 0);
    if (tendrils > 0 && wide > 0.04 && z > 0.06 && edge < tendrils && this.wander(t, 260, 9) > -0.1)
      return TENDRIL;
    if (hair.sides < 0.02 && y < 1.65) return CLIPPED;
    return TIED + ((this.twins || this.recipe.section === "temples") && this.sideOf(t) < 0 ? 1 : 0);
  }

  /** A hand pin holds a small section against the skull. A local tie
   * gathers it a little farther out and leaves the free end mobile. */
  private pin(root: Root, dressing: Dressing, budget: number): Guide {
    const stroke = dressing.pin!;
    const tied = stroke.tool === "tie";
    const direction = add(stroke.root, stroke.pull);
    if (long(...direction) < 1) direction[2] = -1;
    if (direction[2] > 0) direction[1] = Math.max(46, direction[1]);
    const goal = this.surface(direction, tied ? 0.014 : 0.005);
    const path = this.sweep(root, goal, PIN, 0.004);
    path.push(goal);
    this.fair(path, 0, 0.0025, path.slice());
    const left = budget - new Track(path).length;
    if (left < 0.009) return this.slip(root, budget, path);
    const axis = unit(add(unit(direction), [0, -1, 0], tied ? 0.36 : 1.55));
    const trail = new Track(this.hang(goal, axis, left, 0.006, 0.024));
    this.bands.set(
      10 + this.hair.dressing!.strokes!.indexOf(stroke),
      tied
        ? {
            at: goal,
            axis,
            radius: 0.0054,
          }
        : {
            at: add(goal, unit(direction), 0.0045),
            axis: unit(direction),
            radius: 0.011,
            clip: true,
          },
    );
    for (let i = PIN + 1; i <= LAST; i++) {
      const s = (left * (i - PIN)) / (LAST - PIN);
      const q = add(trail.at(Math.min(s, trail.length)), root.n, 0.005 * smooth(0, 0.04, s));
      this.clear(q, 0.0025);
      path.push(q);
    }
    return this.finishTail(path, left);
  }

  private grow(root: Root, kind: number, dressing: Dressing, fine: boolean): Guide {
    const { hair } = this;
    const available = Math.max(0.001, hair.length * this.local(root.t) * dressing.trim);
    // A soft edge to the cut comes from neighbouring locks sharing the
    // same variation. No route gets to borrow length from the other side.
    const budget =
      available * (1 - (0.018 + 0.096 * hair.mess) * Math.abs(this.wander(root.t, 72, 5)));
    const clipped = kind === CLIPPED || kind === SIDEBURN;
    if (dressing.pin && !clipped && budget > PIN_LENGTH) return this.pin(root, dressing, budget);
    if (kind >= TIED) {
      if (fine) return this.escape(root, Math.min(budget, 0.023 + 0.067 * this.next() ** 1.5));
      if (dressing.released) return this.fall(root, PLAIN, budget);
      const place = kind - TIED;
      const side = place % 2 === 0 ? 1 : -1;
      if (hair.style === "Cornrows" || hair.tie === "braid" || hair.tie === "braids")
        return this.braided(root, place >> 1, side, budget);
      return this.tied(root, side, budget);
    }
    // Loose and cropped hair use their existing hem, including any
    // earlier trim, even if a later stroke released a pin or missed it.
    const guide =
      !clipped && hair.style === "Afro" && hair.length >= 0.02
        ? this.burst(root)
        : clipped || hair.length < FALL_LENGTH
          ? this.crop(root, kind)
          : this.fall(root, kind);
    if (dressing.trim < 1) {
      const line = new Track(guide.path);
      guide.length = line.length * dressing.trim;
      guide.path = line.nodes(guide.length);
    }
    return guide;
  }

  /** Fair just the worked section, holding both ends. The distance-weighted
   * chord respects the shorter root segments. Ease abrupt changes of curvature
   * more than a sustained curl, then put each interior point back outside skin. */
  private fair(path: Vec[], begin: number, gap: number, source: readonly Vec[]) {
    const length = new Track(source).length;
    const valid = (points: Vec[]) => {
      const after = new Track(points).length;
      if (after < length * 0.965 || after > length * 1.002) return false;
      for (let i = 1; i < points.length - 1; i++) {
        const a = sub(points[i]!, points[i - 1]!),
          b = sub(points[i + 1]!, points[i]!);
        if (dot(a, b) < -0.5 * long(...a) * long(...b)) return false;
      }
      return true;
    };
    let section = path.slice(begin);
    const last = section.length - 1;
    for (let pass = 0; pass < 3; pass++) {
      const bend = section.map((p, i): Vec => {
        if (i === 0 || i === last) return [0, 0, 0];
        const a = section[i - 1]!,
          b = section[i + 1]!;
        const left = long(...sub(p, a)),
          right = long(...sub(b, p));
        return sub(along(a, b, left / Math.max(1e-8, left + right)), p);
      });
      const next = section.slice();
      for (let i = 1; i < last; i++) {
        const change = sub(bend[i]!, along(bend[i - 1]!, bend[i + 1]!, 0.5));
        const p = add(add(section[i]!, bend[i]!, 0.13), change, 0.19);
        this.clear(p, gap);
        next[i] = p;
      }
      if (!valid(next)) break;
      section = next;
    }
    // A hard stroke back into its own roots can fold the tip. Reduce
    // just that stroke until the free length can accommodate it.
    for (let attempt = 0; attempt < 4 && !valid(section); attempt++) {
      section = section.map((p, i) => {
        if (!i) return p;
        const q = along(source[i]!, p, 0.5);
        this.clear(q, gap);
        return q;
      });
    }
    const result = valid(section) ? section : source;
    for (let i = 1; i <= last; i++) path[begin + i] = result[i]!;
  }

  /** Brush the free length. Preserve the rooted and gathered sections
   * and stop at skin contact even when brushing towards the head. */
  private finish(guide: Guide, root: Root, dressing: Dressing, fine: boolean) {
    const { pull } = dressing;
    if (guide.pin === LAST) return;
    const begin = guide.pin;
    const air = fine
      ? (0.003 + (0.008 + 0.014 * this.fibre.charge) * this.next()) *
        (1 - this.fibre.moisture) *
        (1 - dressing.mist)
      : 0;
    const distance = Math.min(1, guide.length / 0.11);
    // Turn a braid or a loc as one rope. Ordinary hair takes the curl
    // around its guide in trace() instead. Keep at least seven samples
    // per turn and pay for bending out of the free length.
    const curl = this.hair.locks || guide.braid !== undefined ? dressing.curl : 0;
    const worked = dressing.pin || dressing.curl || dressing.comb || long(...pull);
    if (air > 0 || worked) {
      const gap =
        guide.braid === undefined ? 0.001 : this.hair.style === "Cornrows" ? 0.007 : 0.013;
      const source = guide.path.slice(begin);
      const initial = new Track(source).length;
      const turns = Math.min(initial / 0.084, (LAST - begin) / 7);
      for (let j = begin + 1; j <= LAST; j++) {
        const s = (j - begin) / (LAST - begin);
        const point = add(
          add(guide.path[j]!, pull, smooth(0, 0.94, s) * distance),
          root.n,
          air * Math.sin(2.5 * s) * distance,
        );
        if (curl > 0) {
          const radius = 0.008 * curl * smooth(0, 0.055, s * initial);
          point[0] += radius * Math.sin(s * TAU * turns);
          point[2] += radius * Math.cos(s * TAU * turns);
        }
        this.clear(point, gap);
        guide.path[j] = point;
      }
      const moved = new Track(guide.path.slice(begin));
      if (moved.length > initial)
        for (let j = begin + 1; j <= LAST; j++)
          guide.path[j] = moved.at((initial * moved.distances[j - begin]!) / moved.length);
      if (worked) this.fair(guide.path, begin, gap, source);
    }
  }

  /** Bend one centreline per plait. Shorter strands leave the same
   * weave at their own arc length, even when the brush hit only one root. */
  private finishPlait(members: PlaitMember[]) {
    const end = members.reduce((a, b) => (a.guide.length > b.guide.length ? a : b));
    const bend = dressingAt(
      this.hair,
      end.root.t,
      members.map(({ at }) => at),
    );
    if (!bend.curl && !bend.comb && !long(...bend.pull)) return;
    const free = end.guide.length;
    this.finish(end.guide, end.root, bend, false);
    const tail = new Track(end.guide.path.slice(PIN));
    for (const { guide } of members) {
      guide.length *= Math.min(1, tail.length / free);
      for (let j = PIN + 1; j <= LAST; j++)
        guide.path[j] = tail.at((guide.length * (j - PIN)) / (LAST - PIN));
    }
  }

  /** An even scatter of the roots that guides grow from. */
  private *scatter(roots: readonly Root[], count: number): Work<number[]> {
    const reach = Math.sqrt((0.7 * 0.065) / count);
    const taken: number[] = [];
    const near = new Near(reach);
    for (const [i, root] of roots.entries()) {
      if (i % 4096 === 0) yield;
      if (near.find(root.t, 1, 1) > 0 && near.away[0]! < reach * reach) continue;
      near.put(root.t);
      taken.push(i);
    }
    return taken;
  }

  *plan(roots: readonly Root[], style: Curl): Work<GroomedHair> {
    const { hair, next, scalp, styling } = this;
    const { points } = style;
    const count = roots.length;
    const short = hair.length < FALL_LENGTH;
    const edges = roots.map(({ t }) => margin(t, scalp[1]));
    const sections = roots.map(({ t }, i) => this.section(t, edges[i]!));
    const matted = hair.locks && hair.style !== "Cornrows";
    const bundles = matted
      ? squares(roots, individualBraids(hair.style) ? 0.021 : 0.024, sections)
      : null;
    // The short undercut follows its own fine guides, outside the braid grid.
    if (bundles && sections.includes(CLIPPED)) {
      const cropped = roots.filter((_, i) => sections[i] === CLIPPED);
      const picks = yield* this.scatter(cropped, 600);
      for (const i of picks) bundles.guides.push(cropped[i]!);
    }
    const picked = bundles
      ? null
      : yield* this.scatter(
          roots,
          hair.style === "Afro" ? 2600 : hair.tie === "loose" || short ? 1500 : 1200,
        );
    const guides = bundles?.guides ?? picked!.map((i) => roots[i]!);
    const kinds =
      picked?.map((i) => sections[i]!) ??
      guides.map(({ t }) => this.section(t, margin(t, scalp[1])));
    // Reserve a small part of the existing budget for independently
    // solved strands. No ordinary follower may bind to these guides.
    const singles = new Map<number, number>();
    const fine = new Set<number>();
    if (picked && !hair.locks && hair.length >= 0.045) {
      const limit = Math.min(124, Math.floor(picked.length * 0.085));
      for (let i = 0; i < picked.length && fine.size < limit; i++) {
        const r = picked[i]!;
        if (kinds[i] === CLIPPED || kinds[i] === SIDEBURN) continue;
        if (edges[r]! < 0.009 || i % 23 === 0 || (roots[r]!.t[1] > 1.69 && i % 5 === 0)) {
          singles.set(r, i);
          fine.add(i);
        }
      }
    }
    const lines: Guide[] = [];
    const finishes: { dressing: Dressing; next: () => number }[] = [];
    const woven = new Map<number, PlaitMember[]>();
    const sites = new Int16Array(guides.length * 3);
    const constants = new Float32Array(MECHANICS * guides.length);
    const spines = new Float32Array(guides.length * GUIDE_POINTS * 4);
    const locks = new Float32Array(guides.length * points * 4);
    const tones = new Float32Array(guides.length);
    const spray = new Float32Array(guides.length);
    for (const [i, root] of guides.entries()) {
      if (i % 32 === 0) yield;
      // The random choices in one edited lock cannot reshuffle another.
      this.next = random(this.seed ^ Math.imul(i + 1, 0x520141));
      const dressing = dressingAt(hair, root.t);
      const single = fine.has(i);
      const guide = this.grow(root, kinds[i]!, dressing, single);
      if (guide.braid === undefined) {
        this.finish(guide, root, dressing, single);
      } else if (hair.dressing?.strokes?.length) {
        const lane = kinds[i]!;
        const members = woven.get(lane) ?? [];
        members.push({ guide, root, at: dressing.at });
        woven.set(lane, members);
      }
      lines.push(guide);
      finishes.push({ dressing, next: this.next });
    }
    for (const members of woven.values()) this.finishPlait(members);
    for (const [i, root] of guides.entries()) {
      if (i % 32 === 0) yield;
      const { dressing, next: resume } = finishes[i]!;
      this.next = resume;
      const guide = lines[i]!;
      const single = fine.has(i);
      sites.set(dressing.at, i * 3);
      spray[i] = dressing.mist;
      mechanics(hair, fibreOf(hair, dressing.mist, single), single, constants, i * MECHANICS);
      // A sideburn is too short to swing, and must not wake the solver for a pinned bun.
      const strength = kinds[i] === SIDEBURN ? 0 : smooth(0.01, 0.2, guide.length);
      const reach = this.trace(
        guide,
        root,
        style,
        locks,
        i * points * 4,
        matted && kinds[i] === CLIPPED,
        dressing,
        single,
      );
      const layer = single ? 0.0007 : 0.002 + 0.3 * styling.body * next();
      for (let j = 0; j < GUIDE_POINTS; j++) {
        const node = guide.path[j]!;
        const mobility = strength * smooth(guide.pin, guide.pin + 4, j);
        // Never further than it lies at rest, or it would be pushed out of the cut.
        const gap = clamp(
          Math.min(reach * smooth(0, 5, j) + layer, 0.92 * this.skin.read(...node)),
          0.001,
          0.025,
        );
        spines.set(
          [...node, Math.round(gap * 1e4) + MOBILE * mobility],
          4 * (i * GUIDE_POINTS + j),
        );
      }
      tones[i] = next();
    }
    // Hair on two sides of a part, or that parts at the shoulder, shares no guide.
    const sides = guides.map(({ t }) => this.sideOf(t));
    const apart = (a: number, b: number) => {
      if (lines[a]!.pin !== lines[b]!.pin) return 0;
      let most = 0;
      for (const j of [9, 16, LAST])
        most = Math.max(most, long(...sub(lines[a]!.path[j]!, lines[b]!.path[j]!)));
      return smooth(0.055, 0.03, most - long(...sub(guides[a]!.p, guides[b]!.p)));
    };
    const joined = new Map<number, number>();
    const together = (a: number, b: number) => {
      const key = a < b ? a * guides.length + b : b * guides.length + a;
      let share = joined.get(key);
      if (share === undefined) {
        share = apart(a, b);
        joined.set(key, share);
      }
      return share;
    };
    const near = new Near(
      0.011,
      guides.map(({ t }) => t),
    );
    const fallback = guides.findIndex((_, i) => !fine.has(i));
    /** The guides a strand follows, where it leaves the scalp. */
    const follow = (i: number) => {
      const kind = sections[i]!;
      if (bundles && kind !== CLIPPED)
        return [bundles.owner[i]!, bundles.owner[i]!, bundles.owner[i]!] as const;
      const { t } = roots[i]!;
      const side = this.sideOf(t);
      const parts = this.parted && (this.twins || t[2] > WHORL[2]);
      const fits = (g: number) =>
        !fine.has(g) &&
        kinds[g] === kind &&
        (!parts || sides[g] === side || (!this.twins && guides[g]!.t[2] < WHORL[2]));
      const count = near.find(t, 3, 3, fits) || near.find(t, 3, 5, (g) => !fine.has(g));
      const [a, b, c] = near.found;
      const first = count > 0 ? a! : fallback;
      return [first, count > 1 ? b! : first, count > 2 ? c! : first] as const;
    };
    const weigh = ([a, b, c]: readonly [number, number, number], t: Vec) => {
      const w = [a, b, c].map((g) => {
        const d = sub(guides[g]!.t, t);
        return 1 / (dot(d, d) + 5e-6);
      });
      if (b === a) w[1] = 0;
      if (c === a || c === b) w[2] = 0;
      const sum = w[0]! + w[1]! + w[2]!;
      // Bundles cross in a braid and turn in a bun, where a mean of two belongs to neither.
      const share =
        (kinds[a]! < TIED ? styling.blend : hair.tie === "bun" || lines[a]!.braid ? 0 : 0.4) / sum;
      return [share * together(a, b) * w[1]!, share * together(a, c) * w[2]!] as const;
    };

    // Wisps: strands that come together towards their tips around one of them.
    const wisping = !bundles && styling.cling > 0;
    const leaders = wisping ? Math.max(1, Math.floor(count / styling.wisp)) : 0;
    const led: {
      guides: readonly [number, number, number];
      weights: readonly [number, number];
      place: readonly [number, number];
      kind: number;
      side: number;
    }[] = [];
    const disc = () => {
      const angle = TAU * next();
      const reach = Math.sqrt(next());
      return [reach * Math.cos(angle), reach * Math.sin(angle)] as const;
    };
    for (let i = 0; i < leaders; i++) {
      if (i % 1024 === 0) yield;
      const ids = follow(i);
      led.push({
        guides: ids,
        weights: weigh(ids, roots[i]!.t),
        place: disc(),
        kind: sections[i]!,
        side: this.sideOf(roots[i]!.t),
      });
    }
    const wisps = new Near(
      0.005,
      roots.slice(0, leaders).map(({ t }) => t),
    );
    const own = new Float32Array(4 * count);
    const bindings = new Float32Array(BINDING * count);
    const width =
      0.000081 *
      (82_000 / style.count) ** 0.78 *
      (1 - scalp[2] * 0.49) *
      Math.sqrt(this.fibre.diameter / 70);
    for (let i = 0; i < count; i++) {
      if (i % 2048 === 0) yield;
      const r = roots[i]!;
      const kind = sections[i]!;
      const side = this.sideOf(r.t);
      const parts = this.parted && (this.twins || r.t[2] > WHORL[2]);
      const mine =
        !wisping ||
        wisps.find(r.t, 1, 2, (w) => led[w]!.kind === kind && (!parts || led[w]!.side === side)) ===
          0
          ? undefined
          : wisps.found[0]!;
      const single = singles.get(i);
      const wisp = mine === undefined || single !== undefined ? undefined : led[mine]!;
      const ids =
        single === undefined ? (wisp?.guides ?? follow(i)) : ([single, single, single] as const);
      const [a, b, c] = ids;
      const [wb, wc] = weigh(ids, r.t);
      const origin = add(
        add(add([0, 0, 0], guides[a]!.p, 1 - wb - wc), guides[b]!.p, wb),
        guides[c]!.p,
        wc,
      );
      // A wisp has its shade from its lock, and some of its own.
      const wispTone = clamp(0.5 * tones[a]! + 0.5 * (((mine ?? i) * 0.618034) % 1), 0, 1);
      const edge = edges[i]!;
      const line = lines[a]!.length;
      const fine = next() < (kind === SIDEBURN ? 0.3 : 0.7) * smooth(0.006, 0, edge);
      const stray = !fine && next() < (matted ? 0.012 : 0.015 + 0.035 * hair.mess);
      const cut =
        single !== undefined
          ? 1
          : fine
            ? clamp((0.008 + 0.03 * next()) / line, 0.02, 1)
            : 1 - (short ? 0.16 : 0.05) * next() ** 2;
      const [x, z] = disc();
      const cling =
        kind >= TIED
          ? 0.3
          : kind === SIDEBURN
            ? 0.25
            : clamp(styling.cling + 0.25 * (this.fibre.cohesion - 0.18), 0, 1);
      const mist = this.wet ? 0 : spray[a]!;
      const hold = (stray || fine ? 0.15 : 1) * mix(cling, 1, 0.7 * mist) * (0.6 + 0.4 * next());
      const [lx, lz] = wisp?.place ?? [x, z];
      const [lb, lc] = wisp?.weights ?? [wb, wc];
      const grown = smooth(0, 0.06, line);
      const wild =
        grown *
        (1 - 0.68 * mist) *
        (single !== undefined
          ? 0.065
          : this.wet
            ? 0.32
            : 1 + this.fibre.charge * 0.32 - this.fibre.oil * 0.34) *
        (stray ? 0.0015 + 0.0045 * next() ** 2 : 0.0002 + hair.mess * 0.0009);
      const reach = stray ? (matted ? 1.16 : 1.8) : 1;
      bindings.set(
        [
          a,
          b,
          c,
          cut,
          ...sub(r.p, origin),
          wild,
          wb,
          wc,
          mix(wb, lb, hold),
          mix(wc, lc, hold),
          reach * x,
          reach * z,
          reach * mix(x, lx + 0.14 * x, hold),
          reach * mix(z, lz + 0.14 * z, hold),
        ],
        BINDING * i,
      );
      own.set(
        [
          next(),
          // Keep the clipped fibres at their own roots instead of gathering them into a lock.
          matted && kind === CLIPPED ? 0 : grown,
          // Magnitude holds tone and moisture, with a gap between steps.
          // A single flyaway cannot stand in for a bundle in the shadow map.
          (wispTone + 2 * Math.round(127 * mist)) * (single === undefined ? 1 : -1),
          // The skin's own shading stands for hair that is shaved to less than this.
          width *
            smooth(0.0012, 0.004, kind === CLIPPED ? Math.min(line, hair.sides) : line) *
            (single !== undefined
              ? 0.55
              : fine
                ? 0.34
                : mix(kind === SIDEBURN ? 1 : 0.62, 1, smooth(0, 0.009, edge)) *
                  (0.71 + 0.55 * next())),
        ],
        4 * i,
      );
    }
    const locs = matted && !individualBraids(hair.style);
    return {
      count,
      points,
      spines,
      sites,
      mechanics: constants,
      locks,
      bindings,
      own,
      scalp,
      bands: [...this.bands.values()],
      skull: this.skin,
      release: matted
        ? 0.022 / hair.length
        : isGathered(hair) || hair.style === "Cornrows"
          ? PIN / LAST
          : clamp(0.05 / hair.length, 0.1, 0.6),
      frizz: locs
        ? 0.79 * points
        : (TAU * hair.length) / mix(0.2, 0.075, smooth(0.3, 0.9, hair.curl)),
      twist: locs ? 0.51 * points : 0,
      plait: individualBraids(hair.style) ? (TAU * hair.length) / style.period : 0,
    };
  }
}

// Longer coils pack together. Beyond a short Afro, grow the volume in
// proportion to strand length, joining the initial radius and slope smoothly.
export function coilReach(length: number) {
  return length <= 0.25 ? 0.4 * length : 0.1 * Math.cbrt(1 + 12 * (length - 0.25));
}

interface Curl {
  points: number;
  count: number;
  period: number;
  radius: number;
}

/** At least nine samples around a tight curl. Bound total ribbon vertices, rather
 * than folding multi-turn curls into the same few segments as straight hair. */
function curlOf(hair: FigureHair): Curl {
  const { length, locks, tie, style } = hair;
  const braid = tie === "braids" || tie === "braid" || isMultiBraid(style);
  const fibre = fibreOf(hair);
  const period = braid
    ? style === "Cornrows"
      ? 0.033
      : individualBraids(style)
        ? 0.049
        : 0.074
    : fibre.period;
  const radius = fibre.radius;
  // Sample the length of the coiled guides, allowing for their bow and
  // uneven tips. The uncoiled measurement can be several times longer.
  const span =
    style === "Afro" && tie === "loose" && !locks
      ? Math.min(length, Math.max(0.19, 1.2 * coilReach(length) + 0.04))
      : length;
  // A local curl must not change the root distribution or move other locks.
  const samples = Math.ceil((span / period) * (braid ? 16 : 10.5));
  const points =
    length < 0.02
      ? 5
      : tie === "bun"
        ? 64
        : Math.max(18, Math.ceil(length * 74) + 16, samples + (tie === "loose" ? 1 : 12));
  // Tied fibres overlap along the same narrow path, especially at a band.
  const wanted =
    isGathered(hair) || style === "Cornrows"
      ? 39_000
      : locks
        ? 48_000
        : length < 0.02
          ? 110_000
          : length < FALL_LENGTH
            ? 96_000
            : 58_000;
  const count = Math.floor(
    Math.min(wanted, 4_200_000 / points) * (style === "Thinning" ? 0.58 : 1),
  );
  return { points, count, period, radius };
}

/** Fit one scalp to the same standing body used by the skin and the motion rig. */
export function* prepareHair(
  model: BodyModel,
  skin: Float32Array,
  source: FigureHair,
  seed: number,
  surface?: SkinSurfaceSource,
  hairline = 0,
  fitted?: Collider,
): Work<GroomedHair | null> {
  if (source.length <= 0) return null;
  // A direct card reading can reach the renderer without a saved profile.
  const hair = hairAtLength(source);
  const next = random(seed ^ 0x9e3779b9);
  const head = new Head(model, skin);
  const top = head.toBody([0, CROWN, 0])[1];
  const collider =
    fitted ??
    (yield* Collider.create(model, skin, Math.max(0.5, top - Math.max(0.2, hair.length) - 0.12)));
  const groomer = new Groomer(head, collider, hair, next, hairline, seed);
  const curl = curlOf(hair);
  const roots = yield* plant(
    model,
    skin,
    curl.count,
    (t) => groomer.density(t),
    next,
    1.45,
    Infinity,
    surface,
  );
  return roots.length === 0 ? null : yield* groomer.plan(roots, curl);
}
