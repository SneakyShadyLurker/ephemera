import { areaNormals, type BodyModel, inRegion } from "./model.ts";
import type { Work } from "./work.ts";

const CELL = 0.011;
/** Cells around each skin vertex that learn their distance to it. */
const REACH = 3;
/** Metres reported where no skin is near. */
const FAR = 0.06;

/**
 * Distance to the skin of the head, the trunk and the arms on a grid, for
 * hair to rest on. Ears are pressed flat against the head: hair lies over
 * them, and their folds would tell the inside from the outside wrongly.
 */
export class Collider {
  private readonly low: readonly [number, number, number];
  private readonly size: readonly [number, number, number];
  private readonly distance: Float32Array;
  /** The slope of the last distance read, a unit vector away from the skin. */
  readonly away = new Float32Array(3);

  private constructor(
    low: readonly [number, number, number],
    high: readonly [number, number, number],
  ) {
    this.low = low;
    this.size = low.map((v, i) => Math.ceil((high[i]! - v) / CELL) + 1) as [number, number, number];
    this.distance = new Float32Array(this.size[0] * this.size[1] * this.size[2]).fill(FAR);
  }

  /** `skin` holds four numbers per vertex; what lies below `bottom` is left out. */
  static *create(model: BodyModel, skin: Float32Array, bottom: number): Work<Collider> {
    const { skinCount, skinQuads } = model;
    const hidden = inRegion(model, "mouth_sock", "eye_sockets", "left_hand", "right_hand");
    const P = Float32Array.from(
      { length: 3 * skinCount },
      (_, i) => skin[4 * Math.floor(i / 3) + (i % 3)]!,
    );
    const N = areaNormals(P, skinQuads, skinCount);
    const { template: T } = model;
    for (let v = 0; v < skinCount; v++) {
      const [x, y, z] = [T[3 * v]!, T[3 * v + 1]!, T[3 * v + 2]!];
      if (Math.abs(x) < 0.05 || y < 1.525 || y > 1.625 || z < -0.012 || z > 0.066) continue;
      const side = Math.sign(x);
      P[3 * v] = side * Math.min(Math.abs(P[3 * v]!), 0.0765);
      N.set([side, 0, 0], 3 * v);
    }
    yield;
    let top = 0;
    for (let v = 0; v < skinCount; v++) top = Math.max(top, P[3 * v + 1]!);
    const grid = new Collider([-0.36, bottom, -0.3], [0.36, top + 0.1, 0.34]);
    const { low, size, distance } = grid;
    const nearest = new Float32Array(distance.length).fill(Infinity);
    for (let v = 0; v < skinCount; v++) {
      if (v % 1500 === 0) yield;
      if (P[3 * v + 1]! < bottom - 0.04 || hidden(v)) continue;
      const at = [0, 1, 2].map((k) => Math.round((P[3 * v + k]! - low[k]!) / CELL));
      const from = at.map((c) => Math.max(0, c - REACH));
      const to = at.map((c, k) => Math.min(size[k]! - 1, c + REACH));
      for (let z = from[2]!; z <= to[2]!; z++) {
        const dz = low[2] + z * CELL - P[3 * v + 2]!;
        for (let y = from[1]!; y <= to[1]!; y++) {
          const dy = low[1] + y * CELL - P[3 * v + 1]!;
          const row = (z * size[1] + y) * size[0];
          for (let x = from[0]!; x <= to[0]!; x++) {
            const dx = low[0] + x * CELL - P[3 * v]!;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= nearest[row + x]!) continue;
            nearest[row + x] = d2;
            const out = dx * N[3 * v]! + dy * N[3 * v + 1]! + dz * N[3 * v + 2]!;
            // Level with the skin close by, round further away.
            const far = Math.min(1, d2 / (CELL * REACH) ** 2);
            distance[row + x] = out * (1 - far) + Math.sign(out) * Math.sqrt(d2) * far;
          }
        }
      }
    }
    return grid;
  }

  /** Metres outside the skin at a point, negative within; sets `away`. */
  read(px: number, py: number, pz: number): number {
    const { low, size, distance, away } = this;
    const x = (px - low[0]) / CELL;
    const y = (py - low[1]) / CELL;
    const z = (pz - low[2]) / CELL;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const k = Math.floor(z);
    if (i < 0 || j < 0 || k < 0 || i >= size[0] - 1 || j >= size[1] - 1 || k >= size[2] - 1) {
      away.fill(0);
      return FAR;
    }
    const u = x - i;
    const v = y - j;
    const w = z - k;
    const o = (k * size[1] + j) * size[0] + i;
    const up = size[0];
    const back = size[0] * size[1];
    const a = distance[o]!;
    const b = distance[o + 1]!;
    const c = distance[o + up]!;
    const d = distance[o + up + 1]!;
    const e = distance[o + back]!;
    const f = distance[o + back + 1]!;
    const g = distance[o + back + up]!;
    const h = distance[o + back + up + 1]!;
    const x00 = a + (b - a) * u;
    const x10 = c + (d - c) * u;
    const x01 = e + (f - e) * u;
    const x11 = g + (h - g) * u;
    const y0 = x00 + (x10 - x00) * v;
    const y1 = x01 + (x11 - x01) * v;
    const gx = ((b - a) * (1 - v) + (d - c) * v) * (1 - w) + ((f - e) * (1 - v) + (h - g) * v) * w;
    const gy = (x10 - x00) * (1 - w) + (x11 - x01) * w;
    const gz = y1 - y0;
    const l = Math.hypot(gx, gy, gz);
    if (l > 1e-9) {
      away[0] = gx / l;
      away[1] = gy / l;
      away[2] = gz / l;
    } else away.fill(0);
    return y0 + (y1 - y0) * w;
  }
}
