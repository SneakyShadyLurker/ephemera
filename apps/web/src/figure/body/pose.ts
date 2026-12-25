import type { BodyModel } from "./model.ts";

type Vec = readonly [number, number, number];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A turn about an axis, row by row. */
function turn(axis: Vec, angle: number): number[] {
  const length = Math.hypot(...axis) || 1;
  const [x, y, z] = axis.map((v) => v / length) as [number, number, number];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ];
}

/** One turn after another: `a` last. */
const both = (a: readonly number[], b: readonly number[]): number[] =>
  a.map((_, i) => {
    const row = i - (i % 3);
    const column = i % 3;
    return a[row]! * b[column]! + a[row + 1]! * b[3 + column]! + a[row + 2]! * b[6 + column]!;
  });

/** How far each joint of a resting hand's fingers bends, from the knuckle on, in radians. */
const CURL: Readonly<Record<string, readonly number[]>> = {
  thumb: [0.06, 0.12, 0.16],
  index: [0.2, 0.3, 0.2],
  middle: [0.27, 0.37, 0.25],
  ring: [0.33, 0.42, 0.28],
  pinky: [0.36, 0.44, 0.3],
};

/** Brings a body from the scan's spread arms and flat hands to standing at ease. */
export class Poser {
  private readonly model: BodyModel;

  constructor(model: BodyModel) {
    this.model = model;
  }

  /** Where the joints sit in a body of these shape weights. */
  joints(z: Float64Array): Float64Array {
    const { joints, jointBasis } = this.model;
    const J = Float64Array.from(joints);
    for (let i = 0; i < z.length; i++) {
      for (let j = 0; j < J.length; j++) J[j]! += z[i]! * jointBasis[i * J.length + j]!;
    }
    return J;
  }

  private at(J: Float64Array, name: string): Vec {
    const i = 3 * this.model.jointNames.indexOf(name);
    return [J[i]!, J[i + 1]!, J[i + 2]!];
  }

  /** How far the arms come down, in radians, so that the hands clear the hips. */
  private lowering(P: Float32Array, J: Float64Array): number {
    const { template: T, skinCount } = this.model;
    const shoulder = this.at(J, "left_arm");
    const elbow = this.at(J, "left_elbow");
    const hand = this.at(J, "left_hand");
    let hip = 0;
    for (let v = 0; v < skinCount; v++) {
      const y = T[3 * v + 1]!;
      if (y > 0.68 && y < 1 && Math.abs(T[3 * v]!) < 0.24) hip = Math.max(hip, P[3 * v]!);
    }
    const reach = Math.hypot(...sub(elbow, shoulder)) + Math.hypot(...sub(hand, elbow));
    const now = Math.atan2(elbow[0] - shoulder[0], shoulder[1] - elbow[1]);
    const clear = Math.asin(Math.min(0.75, (hip + 0.055 - shoulder[0]) / reach));
    return now - Math.min(now, Math.max(0.17, clear));
  }

  /** Each bent joint's own turn. */
  private bends(P: Float32Array, J: Float64Array): Map<string, number[]> {
    const bends = new Map<string, number[]>();
    const arms = this.lowering(P, J);
    const stance = 0.028;
    for (const [side, s] of [
      ["left", -1],
      ["right", 1],
    ] as const) {
      bends.set(`${side}_shoulder`, turn([0, 0, 1], s * arms * 0.14));
      // The scan stands with open palms; at ease they turn to the thighs.
      const upper = sub(this.at(J, `${side}_elbow`), this.at(J, `${side}_arm`));
      const fore = sub(this.at(J, `${side}_hand`), this.at(J, `${side}_elbow`));
      const lower = turn([0, 0, 1], s * arms * 0.86);
      bends.set(`${side}_arm`, both(lower, turn(upper, -s * 0.12)));
      const bent = turn([1, 0, 0], side === "left" ? -0.2 : -0.27);
      bends.set(`${side}_elbow`, both(bent, turn(fore, -s * 0.5)));
      bends.set(`${side}_hand`, turn(fore, -s * 0.5));
      bends.set(`${side}_leg`, turn([0, 0, 1], s * stance));
      bends.set(`${side}_foot`, turn([0, 0, 1], -s * stance));
      const joint = (name: string) => this.at(J, `${side}_hand${name}`);
      const forward = sub(joint("_middle_1"), joint(""));
      const across = sub(joint("_index_1"), joint("_pinky_1"));
      const out = cross(forward, across);
      const palm = (out[1] > 0 ? out.map((v) => -v) : out) as unknown as Vec;
      for (const [finger, angles] of Object.entries(CURL)) {
        angles.forEach((angle, i) => {
          const along = sub(joint(`_${finger}_${i + 2}`), joint(`_${finger}_${i + 1}`));
          const curl = turn(cross(along, palm), angle);
          // The scan spreads the thumb; at ease it lies closer to the fingers.
          const near = finger === "thumb" && i === 0 ? turn(cross(along, forward), 0.34) : null;
          bends.set(`${side}_hand_${finger}_${i + 1}`, near === null ? curl : both(near, curl));
        });
      }
    }
    return bends;
  }

  /** The posing itself, from one body's joints; the same one moves the skin and the core under it. */
  standing(P: Float32Array, J: Float64Array): (P: Float32Array) => Float32Array {
    const { model } = this;
    const { jointNames, parents, n, boneIndex, boneWeight } = model;
    const bends = this.bends(P, J);
    const still = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const G = new Float64Array(12 * jointNames.length);
    jointNames.forEach((name, j) => {
      const R = bends.get(name) ?? still;
      const parent = parents[j]!;
      const o = 12 * j;
      const L = [0, 1, 2].map(
        (r) =>
          J[3 * j + r]! -
          (R[3 * r]! * J[3 * j]! + R[3 * r + 1]! * J[3 * j + 1]! + R[3 * r + 2]! * J[3 * j + 2]!),
      );
      for (let r = 0; r < 3; r++) {
        const row = o + 4 * r;
        if (parent < 0) {
          for (let c = 0; c < 3; c++) G[row + c] = R[3 * r + c]!;
          G[row + 3] = L[r]!;
          continue;
        }
        const a = 12 * parent + 4 * r;
        for (let c = 0; c < 3; c++) {
          G[row + c] = G[a]! * R[c]! + G[a + 1]! * R[3 + c]! + G[a + 2]! * R[6 + c]!;
        }
        G[row + 3] = G[a]! * L[0]! + G[a + 1]! * L[1]! + G[a + 2]! * L[2]! + G[a + 3]!;
      }
    });
    return (points) => {
      const out = new Float32Array(points.length);
      for (let v = 0; v < n; v++) {
        const x = points[3 * v]!;
        const y = points[3 * v + 1]!;
        const z = points[3 * v + 2]!;
        for (let k = 0; k < 4; k++) {
          const w = boneWeight[4 * v + k]!;
          if (w === 0) continue;
          const o = 12 * boneIndex[4 * v + k]!;
          for (let r = 0; r < 3; r++) {
            const g = o + 4 * r;
            out[3 * v + r]! += w * (G[g]! * x + G[g + 1]! * y + G[g + 2]! * z + G[g + 3]!);
          }
        }
      }
      return out;
    };
  }
}
