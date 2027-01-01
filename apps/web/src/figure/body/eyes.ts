import { fitBlink, type Lashes, softenFolds } from "./brows.ts";
import { type BodyModel, clamp, LIDS, smooth } from "./model.ts";

export type EyeExpression = "natural" | "squint" | "wide" | "watery" | "cry";
export type EyeSide = "left" | "right";

interface Margin {
  /** Position along the rest ribbon and in the material chart, in millimetres. */
  s: number;
  u: number;
  v: number;
  x: number;
  y: number;
  z: number;
}

interface Orbit {
  nx: number;
  nz: number;
  height: number;
  angle: number;
  lower: Margin[];
}

export interface EyeFit {
  closure: Float32Array;
  /** Sparse rows of upper and lower influence, vertical and radial coordinates. */
  arc: Float32Array;
  row: Uint32Array;
  sockets: Orbit[];
}

/** Intersect the fitted globe with planes perpendicular to the line between
 * the corners. The strand at each sample has its own radius and its own two
 * measured endpoints. An asymmetric or hooded lid keeps its original outline. */
export function fitEyes(
  model: BodyModel,
  skin: Float32Array,
  lashes: Lashes,
  joints: ArrayLike<number>,
): EyeFit {
  const { skinCount, closed, template } = model;
  const closure = fitBlink(model, skin, lashes);
  const upper = new Float32Array(skinCount);
  const lower = new Float32Array(skinCount);
  const sockets = lashes.lids.map((lid, i) => {
    const start = lid.upper[0]!,
      end = lid.upper.at(-1)!;
    const dx = skin[4 * end]! - skin[4 * start]!;
    const dz = skin[4 * end + 2]! - skin[4 * start + 2]!;
    const width = Math.hypot(dx, dz) || 1;
    const nx = (-Math.sign(dx) * dz) / width,
      nz = Math.abs(dx) / width;
    const pivot = 3 * model.jointNames.indexOf(i === 0 ? "left_eye" : "right_eye");
    const cx = joints[pivot]!,
      cy = joints[pivot + 1]!,
      cz = joints[pivot + 2]!;
    const depth = (v: number) => (skin[4 * v]! - cx) * nx + (skin[4 * v + 2]! - cz) * nz;
    const along = (v: number) =>
      clamp(
        ((skin[4 * v]! - skin[4 * start]!) * dx + (skin[4 * v + 2]! - skin[4 * start + 2]!) * dz) /
          (width * width),
        0,
        1,
      );
    let angle = 0;
    for (const [path, field] of [
      [lid.upper, upper],
      [lid.lower, lower],
    ] as const) {
      for (const v of path) {
        const s = along(v);
        field[v] = 4 * s * (1 - s);
        if (field !== upper) continue;
        const y = skin[4 * v + 1]! - cy;
        const travel = (closed.values[3 * v + 1]! * closed.step + closure[v]!) * (1 - LIDS);
        const z = Math.max(0.007, depth(v));
        angle = Math.max(angle, Math.atan2(y, z) - Math.atan2(y + travel, z));
      }
    }
    const mid = (path: number[]) => skin[4 * path[Math.floor(path.length / 2)]! + 1]!;
    const height = clamp(mid(lid.upper) - mid(lid.lower), 0.0045, 0.013);
    const rim = lid.lower.map((v) => ({
      s: (template[3 * v]! - template[3 * start]!) / (template[3 * end]! - template[3 * start]!),
      u: Math.abs(template[3 * v]!) * 1000,
      v: template[3 * v + 1]! * 1000,
      x: skin[4 * v]!,
      y: skin[4 * v + 1]!,
      z: skin[4 * v + 2]!,
    }));
    return { nx, nz, height, angle: clamp(angle, 0.38, 1.04), lower: rim, depth, cy };
  });
  softenFolds(lashes.folds, upper);
  softenFolds(lashes.folds, lower);
  // Row zero is a stationary sentinel. Keep a single sparse appendage to
  // the existing skin binding, even on machines limited to eight buffers.
  const row = new Uint32Array(skinCount);
  const arc = [0, 0, 0, 0];
  for (let v = 0; v < skinCount; v++) {
    if (
      !upper[v] &&
      !lower[v] &&
      !closure[v] &&
      !closed.values[3 * v] &&
      !closed.values[3 * v + 1] &&
      !closed.values[3 * v + 2]
    )
      continue;
    const eye = sockets[template[3 * v]! > 0 ? 0 : 1]!;
    row[v] = arc.length / 4;
    arc.push(
      upper[v]!,
      lower[v]!,
      clamp(skin[4 * v + 1]! - eye.cy, -0.009, 0.009),
      clamp(eye.depth(v), 0.007, 0.02),
    );
  }
  return {
    closure,
    arc: Float32Array.from(arc),
    row,
    // Drop the temporary accessors and their reference to the fitted skin.
    sockets: sockets.map(({ nx, nz, height, angle, lower }) => ({ nx, nz, height, angle, lower })),
  };
}

/** Runoff follows the low part of the actual lower rim. Once a bead leaves
 * the rim its origin and the path already wetted stay in skin coordinates. */
export class TearFlow {
  pool = 0;
  along = 0.45;
  originX = 0;
  originY = 0;
  distance = 0;
  drop = 0;
  wet = 0;
  readonly drift = [0, 0, 0, 0];
  private speed = 0;
  private lastBlink = 0;
  private readonly side: number;
  constructor(side: number) {
    this.side = side;
  }

  advance(
    rim: readonly Margin[],
    expression: EyeExpression,
    blink: number,
    up: ArrayLike<number>,
    dt: number,
  ) {
    if (expression === "natural" && this.pool === 0 && this.wet === 0) return;
    const gx = up[1]!,
      gy = up[5]!,
      gz = up[9]!;
    let low = Infinity;
    for (const p of rim) low = Math.min(low, p.x * gx + p.y * gy + p.z * gz);
    let sum = 0,
      at = 0;
    for (const p of rim) {
      const w = Math.exp((low - (p.x * gx + p.y * gy + p.z * gz)) * 1600) * Math.sin(Math.PI * p.s);
      sum += w;
      at += p.s * w;
    }
    this.along +=
      (clamp(at / Math.max(sum, 1e-8), 0.14, 0.86) - this.along) * (1 - Math.exp(-dt * 6));
    const squeeze = Math.max(0, blink - this.lastBlink);
    this.lastBlink = blink;
    const rate = this.side > 0 ? 0.34 : 0.4;
    this.pool =
      expression === "cry"
        ? Math.min(1, this.pool + dt * rate + 0.12 * squeeze)
        : expression === "watery"
          ? this.pool + (0.76 - this.pool) * (1 - Math.exp(-dt * 2.7))
          : Math.max(0, this.pool - dt * 0.52);
    if (this.pool >= 1 && this.wet <= 0 && gy > 0.15) {
      let j = 1;
      while (j < rim.length - 1 && rim[j]!.s < this.along) j++;
      const a = rim[j - 1]!,
        b = rim[j]!,
        k = (this.along - a.s) / Math.max(1e-6, b.s - a.s);
      this.originX = a.u + (b.u - a.u) * k;
      this.originY = a.v + (b.v - a.v) * k;
      this.drift.fill(0);
      this.speed = 0;
      this.distance = 0;
      this.wet = this.drop = 1;
      this.pool = 0.28;
    }
    if (this.wet === 0) return;
    if (this.drop > 0) {
      this.speed += (Math.max(0, gy) * 43 - this.speed) * (1 - Math.exp(-dt * 3.4));
      const d = Math.min(72 - this.distance, dt * this.speed);
      const segment = Math.min(3, Math.floor(this.distance / 18));
      const slope =
        clamp((-this.side * gx) / Math.max(0.4, gy), -0.44, 0.44) + 0.085 - 0.05 * segment;
      const offset = clamp(this.drift[segment]! + slope * d, 19 - this.originX, 49 - this.originX);
      this.drift.fill(offset, segment);
      this.distance += d;
      this.drop = Math.max(0, this.drop - dt * (0.14 + smooth(55, 72, this.distance) * 1.75));
    } else this.wet = Math.max(0, this.wet - dt * 0.39);
  }
}
