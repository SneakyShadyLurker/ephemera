import { PALM, palmSupport } from "../body/hand.ts";
import { type BodyModel, long, mix } from "../body/model.ts";
import type { EvaluatedPose } from "../body/pose.ts";
import { CONTACT_MODULUS, MAX_CONTACT_STEP, SKIN_FRICTION } from "./contact.ts";

/** Each moving hand has a centre, long axis, inward normal and lateral axis.
 * Their fourth lanes hold half width, half length and contact thickness. */
export const HAND_FLOATS = 4 * 4;
export const PALM_FLOATS = 2 * HAND_FLOATS;
export const PALM_DAMPING = 0.72; // twice the estimated damping ratio

/** Signed angular frequency sqrt(k/m). Sign selects the hand on that side.
 * The body supplies area and mass. Exclude the arms and fixed perimeter. */
export function palmRates(model: BodyModel, area: Float64Array, inverseMass: Float32Array) {
  const { nodes } = model.cage;
  const rates = new Float32Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const k = 3 * nodes[i]!;
    const x = model.template[k]!,
      y = model.template[k + 1]!;
    if (Math.abs(x) > 0.2 || y < 0.42 || y > 1.37) continue;
    rates[i] =
      Math.sign(x) * Math.sqrt(CONTACT_MODULUS * area[i]! * inverseMass[2 * nodes.length + i]!);
  }
  return rates;
}

/** The same two hand samples drive both solvers. A seek replaces both
 * samples, so resetting to a compressed pose cannot cause an impact. */
export class Palms {
  readonly frames = new Float32Array(2 * PALM_FLOATS);
  private readonly landmarks: number[];

  constructor(model: BodyModel) {
    this.landmarks = ["left", "right"].flatMap((side) =>
      ["hand", "hand_index_1", "hand_pinky_1"].map(
        (name) => 3 * model.jointNames.indexOf(`${side}_${name}`),
      ),
    );
  }

  update(pose: EvaluatedPose, reset: boolean): void {
    const p = pose.worldJoints;
    const a = this.frames;
    a.copyWithin(0, PALM_FLOATS);
    for (let side = 0; side < 2; side++) {
      const o = PALM_FLOATS + HAND_FLOATS * side;
      const wrist = this.landmarks[3 * side]!;
      const index = this.landmarks[3 * side + 1]!;
      const pinky = this.landmarks[3 * side + 2]!;
      const x = (p[index]! + p[pinky]!) * 0.5 - p[wrist]!;
      const y = (p[index + 1]! + p[pinky + 1]!) * 0.5 - p[wrist + 1]!;
      const z = (p[index + 2]! + p[pinky + 2]!) * 0.5 - p[wrist + 2]!;
      const u = p[index]! - p[pinky]!;
      const v = p[index + 1]! - p[pinky + 1]!;
      const w = p[index + 2]! - p[pinky + 2]!;
      const nx = y * w - z * v,
        ny = z * u - x * w,
        nz = x * v - y * u;
      const length = long(x, y, z);
      const width = long(u, v, w);
      const scale = (side === 0 ? 1 : -1) / long(nx, ny, nz);
      a[o] = p[wrist]! + PALM.centre * x;
      a[o + 1] = p[wrist + 1]! + PALM.centre * y;
      a[o + 2] = p[wrist + 2]! + PALM.centre * z;
      a[o + 3] = PALM.halfWidth * width;
      a[o + 4] = x / length;
      a[o + 5] = y / length;
      a[o + 6] = z / length;
      a[o + 7] = PALM.halfLength * length;
      a[o + 8] = nx * scale;
      a[o + 9] = ny * scale;
      a[o + 10] = nz * scale;
      a[o + 11] = PALM.thickness * width;
      a[o + 12] = ((ny * z - nz * y) * scale) / length;
      a[o + 13] = ((nz * x - nx * z) * scale) / length;
      a[o + 14] = ((nx * y - ny * x) * scale) / length;
    }
    if (reset) a.copyWithin(0, PALM_FLOATS);
  }

  /** A rounded, tapered pressure patch. Integrate the normal spring and
   * dashpot implicitly. Friction follows the material point on the moving
   * palm, including its rotation. A receding hand cannot pull the skin. */
  resolve(
    x: Float32Array,
    previous: Float32Array,
    wallNormal: Float32Array,
    rates: Float32Array,
    dt: number,
    alpha: number,
    fraction: number,
  ): void {
    const a = this.frames;
    for (let i = 0; i < rates.length; i++) {
      const rate = rates[i]!;
      if (!rate) continue;
      const o = rate > 0 ? 0 : HAND_FLOATS;
      const k = o + PALM_FLOATS;
      const j = 3 * (2 * rates.length + i);
      const dx = x[j]! - mix(a[o]!, a[k]!, alpha);
      const dy = x[j + 1]! - mix(a[o + 1]!, a[k + 1]!, alpha);
      const dz = x[j + 2]! - mix(a[o + 2]!, a[k + 2]!, alpha);
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 0.14 ** 2) continue;
      const nx = mix(a[o + 8]!, a[k + 8]!, alpha);
      const ny = mix(a[o + 9]!, a[k + 9]!, alpha);
      const nz = mix(a[o + 10]!, a[k + 10]!, alpha);
      const b = 3 * i;
      if (nx * wallNormal[b]! + ny * wallNormal[b + 1]! + nz * wallNormal[b + 2]! >= 0) continue;
      const gap = nx * dx + ny * dy + nz * dz;
      if (gap < -a[k + 3]! || gap > 1.4 * a[k + 11]!) continue;
      const ux = mix(a[o + 4]!, a[k + 4]!, alpha);
      const uy = mix(a[o + 5]!, a[k + 5]!, alpha);
      const uz = mix(a[o + 6]!, a[k + 6]!, alpha);
      const along = ux * dx + uy * dy + uz * dz;
      const u = along / a[k + 7]!;
      const across =
        mix(a[o + 12]!, a[k + 12]!, alpha) * dx +
        mix(a[o + 13]!, a[k + 13]!, alpha) * dy +
        mix(a[o + 14]!, a[k + 14]!, alpha) * dz;
      const support = palmSupport(u, (across / a[k + 3]!) ** 2);
      if (support <= 0) continue;
      const depth = a[k + 11]! * (1 - PALM.taper * u) * support - gap;
      if (depth <= 0) continue;
      const relative = (d: number) =>
        x[j + d]! -
        previous[j + d]! -
        fraction *
          (a[k + d]! -
            a[o + d]! +
            along * (a[k + d + 4]! - a[o + d + 4]!) +
            gap * (a[k + d + 8]! - a[o + d + 8]!) +
            across * (a[k + d + 12]! - a[o + d + 12]!));
      const vx = relative(0),
        vy = relative(1),
        vz = relative(2);
      const vn = vx * nx + vy * ny + vz * nz;
      const h = Math.abs(rate) * dt * support;
      const drag = PALM_DAMPING * h;
      const push = Math.min(
        depth,
        MAX_CONTACT_STEP,
        (h * h * depth - drag * vn) / (1 + h * h + drag),
      );
      if (push <= 0) continue;
      const tx = nx * vn - vx,
        ty = ny * vn - vy,
        tz = nz * vn - vz;
      const stick = Math.min(1, (SKIN_FRICTION * push) / Math.max(1e-8, long(tx, ty, tz)));
      x[j]! += nx * push + tx * stick;
      x[j + 1]! += ny * push + ty * stick;
      x[j + 2]! += nz * push + tz * stick;
    }
  }
}
