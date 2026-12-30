import { areaNormals, type BodyModel, inRegion, long } from "./model.ts";
import type { Work } from "./work.ts";

export const COLLIDER_CELL = 0.011;
/** Cells around each skin vertex that learn their distance to it. */
const REACH = 3;
/** Metres reported where no skin is near. */
export const COLLIDER_FAR = 0.06;

/** Distances to the skin at the corners of cubes, `cell` metres apart. */
export interface Grid {
  readonly low: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly cell: number;
  readonly distance: Float32Array<ArrayBuffer>;
}

/**
 * Distance to the skin of the head, the trunk and the arms on a grid, for
 * hair to rest on. Ears are pressed flat against the head: hair lies over
 * them, and their folds would tell the inside from the outside wrongly.
 */
export class Collider implements Grid {
  readonly cell = COLLIDER_CELL;
  readonly low: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly distance: Float32Array<ArrayBuffer>;
  /** The slope of the last distance read, a unit vector away from the skin. */
  readonly away = new Float32Array(3);

  private constructor(
    low: readonly [number, number, number],
    high: readonly [number, number, number],
  ) {
    this.low = low;
    this.size = [
      Math.ceil((high[0] - low[0]) / COLLIDER_CELL) + 1,
      Math.ceil((high[1] - low[1]) / COLLIDER_CELL) + 1,
      Math.ceil((high[2] - low[2]) / COLLIDER_CELL) + 1,
    ];
    this.distance = new Float32Array(this.size[0] * this.size[1] * this.size[2]).fill(COLLIDER_FAR);
  }

  /** `skin` holds four numbers per vertex; what lies below `bottom` is left out. */
  static *create(model: BodyModel, skin: Float32Array, bottom: number): Work<Collider> {
    const { skinCount, skinQuads } = model;
    const hidden = inRegion(model, "mouth_sock", "eye_sockets", "left_hand", "right_hand");
    const P = new Float32Array(3 * skinCount);
    for (let v = 0; v < skinCount; v++) {
      P[3 * v] = skin[4 * v]!;
      P[3 * v + 1] = skin[4 * v + 1]!;
      P[3 * v + 2] = skin[4 * v + 2]!;
    }
    const N = areaNormals(P, skinQuads, skinCount);
    const { template: T } = model;
    for (let v = 0; v < skinCount; v++) {
      const x = T[3 * v]!;
      const y = T[3 * v + 1]!;
      const z = T[3 * v + 2]!;
      if (Math.abs(x) < 0.05 || y < 1.525 || y > 1.625 || z < -0.012 || z > 0.066) continue;
      const side = Math.sign(x);
      P[3 * v] = side * Math.min(Math.abs(P[3 * v]!), 0.0765);
      N[3 * v] = side;
      N[3 * v + 1] = 0;
      N[3 * v + 2] = 0;
    }
    yield;
    let top = 0;
    for (let v = 0; v < skinCount; v++) {
      const py = P[3 * v + 1]!;
      if (py > top) top = py;
    }
    const grid = new Collider([-0.36, bottom, -0.3], [0.36, top + 0.1, 0.34]);
    const { low, size, distance } = grid;
    const [lowX, lowY, lowZ] = low;
    const [sizeX, sizeY, sizeZ] = size;
    const invCell = 1 / COLLIDER_CELL;
    const reach2Inv = 1 / (COLLIDER_CELL * REACH) ** 2;
    const nearest = new Float32Array(distance.length).fill(Infinity);
    for (let v = 0; v < skinCount; v++) {
      if (v % 1500 === 0) yield;
      const py = P[3 * v + 1]!;
      if (py < bottom - 0.04 || hidden(v)) continue;
      const px = P[3 * v]!;
      const pz = P[3 * v + 2]!;
      const nx = N[3 * v]!;
      const ny = N[3 * v + 1]!;
      const nz = N[3 * v + 2]!;
      const cx = Math.round((px - lowX) * invCell);
      const cy = Math.round((py - lowY) * invCell);
      const cz = Math.round((pz - lowZ) * invCell);
      const x0 = Math.max(0, cx - REACH);
      const y0 = Math.max(0, cy - REACH);
      const z0 = Math.max(0, cz - REACH);
      const x1 = Math.min(sizeX - 1, cx + REACH);
      const y1 = Math.min(sizeY - 1, cy + REACH);
      const z1 = Math.min(sizeZ - 1, cz + REACH);
      for (let z = z0; z <= z1; z++) {
        const dz = lowZ + z * COLLIDER_CELL - pz;
        const dz2 = dz * dz;
        const zOff = z * sizeY;
        for (let y = y0; y <= y1; y++) {
          const dy = lowY + y * COLLIDER_CELL - py;
          const dyz2 = dy * dy + dz2;
          const row = (zOff + y) * sizeX;
          for (let x = x0; x <= x1; x++) {
            const dx = lowX + x * COLLIDER_CELL - px;
            const d2 = dx * dx + dyz2;
            const idx = row + x;
            if (d2 >= nearest[idx]!) continue;
            nearest[idx] = d2;
            const out = dx * nx + dy * ny + dz * nz;
            // Level with the skin close by, round further away.
            const far = Math.min(1, d2 * reach2Inv);
            distance[idx] = out * (1 - far) + Math.sign(out) * Math.sqrt(d2) * far;
          }
        }
      }
    }
    return grid;
  }

  /** Metres outside the skin at a point, negative within; sets `away` where that is less than `near`. */
  read(px: number, py: number, pz: number, near = Infinity): number {
    const { low, size, distance, away } = this;
    const x = (px - low[0]) / COLLIDER_CELL;
    const y = (py - low[1]) / COLLIDER_CELL;
    const z = (pz - low[2]) / COLLIDER_CELL;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const k = Math.floor(z);
    if (i < 0 || j < 0 || k < 0 || i >= size[0] - 1 || j >= size[1] - 1 || k >= size[2] - 1) {
      away[0] = 0;
      away[1] = 0;
      away[2] = 0;
      return COLLIDER_FAR;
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
    const outside = y0 + (y1 - y0) * w;
    if (outside >= near) return outside;
    const gx = ((b - a) * (1 - v) + (d - c) * v) * (1 - w) + ((f - e) * (1 - v) + (h - g) * v) * w;
    const gy = (x10 - x00) * (1 - w) + (x11 - x01) * w;
    const gz = y1 - y0;
    const l = long(gx, gy, gz);
    if (l > 1e-9) {
      away[0] = gx / l;
      away[1] = gy / l;
      away[2] = gz / l;
    } else away.fill(0);
    return outside;
  }
}
