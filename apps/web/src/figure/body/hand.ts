import type { DynamicRigData } from "../sim/dynamic.ts";
import { type BodyModel, long } from "./model.ts";
import type { Vec } from "./pose.ts";

/** Fractions of the fitted wrist-to-knuckle length and index-to-pinky span.
 * Use the same rounded pad for reaching, contact on the CPU and WebGPU. */
export const PALM = {
  centre: 0.54,
  halfLength: 0.83,
  halfWidth: 0.76,
  thickness: 0.45,
  taper: 0.36,
} as const;

export function palmSupport(u: number, across2: number): number {
  return Math.sqrt(Math.max(0, 1 - u ** 4 - across2 * across2));
}

const unit = (x: number, y: number, z: number): Vec => {
  const d = long(x, y, z);
  return [x / d, y / d, z / d];
};

// Face the rounded back of the hip. The fingers lie diagonally across
// the cheek, tangent to the pad in hip rest space.
export const HIP_NORMAL = unit(0.37, 0.08, -0.93);
export const HIP_FINGERS = unit(-0.63, -1, (0.63 * HIP_NORMAL[0] + HIP_NORMAL[1]) / HIP_NORMAL[2]);

/** Fit the centre of the loaded palm once, after standing equilibrium. */
export function hipContact(
  model: BodyModel,
  rig: DynamicRigData,
  clearance: number,
  side: "left" | "right" = "left",
): Vec | undefined {
  const { nodes } = model.cage;
  const { joints, settledCage: skin, floorY } = rig;
  // Measure each side independently in the same outward-facing coordinates.
  const sign = side === "left" ? 1 : -1;
  const joint = (name: string) => 3 * model.jointNames.indexOf(name);
  const y = joints[joint("hips") + 1]! - 0.044 * rig.legLength;
  let best = -Infinity;
  let site = -1;
  for (let i = 0; i < nodes.length; i++) {
    const v = 3 * nodes[i]!;
    if (sign * model.template[v]! < 0.06 || model.template[v + 2]! > 0) continue;
    const k = 3 * (2 * nodes.length + i);
    const dy = skin[k + 1]! + floorY - y;
    if (Math.abs(dy) > 0.07) continue;
    // Keep the aim near the top of the thigh, even on a wider lower hip.
    const score = HIP_NORMAL[0] * sign * skin[k]! + HIP_NORMAL[2] * skin[k + 2]! - 12 * dy ** 2;
    if (score > best) {
      best = score;
      site = i;
    }
  }
  if (site < 0) return undefined;
  const w = joint(`${side}_hand`),
    a = joint(`${side}_hand_index_1`),
    b = joint(`${side}_hand_pinky_1`);
  const span = (d: number) => joints[a + d]! - joints[b + d]!;
  const reach = (d: number) => 0.5 * (joints[a + d]! + joints[b + d]!) - joints[w + d]!;
  const width = long(span(0), span(1), span(2));
  const length = long(reach(0), reach(1), reach(2));
  const h = 3 * (2 * nodes.length + site);
  const [nx, ny, nz] = HIP_NORMAL;
  const [ux, uy, uz] = HIP_FINGERS;
  // Set the heel of the palm high on the curve, with the pad centred
  // just below it. The arm can then open without locking at impact.
  const slide = 0.06 * length;
  // When the upper arm needs room, slide across the palm towards the
  // outer curve before fitting pressure. This leaves the shoulder open.
  const lateral = 0.8 * width * clearance;
  const x = sign * skin[h]! + slide * ux + lateral * (uy * nz - uz * ny),
    cy = skin[h + 1]! + slide * uy + lateral * (uz * nx - ux * nz),
    z = skin[h + 2]! + slide * uz + lateral * (ux * ny - uy * nx);
  // First touch occurs at the most prominent point under the rounded
  // pad. A plane through one sample misses the curvature at its heel.
  let touch = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (sign * rig.palmRate[i]! <= 0) continue;
    const k = 3 * (2 * nodes.length + i);
    const dx = sign * skin[k]! - x,
      dy = skin[k + 1]! - cy,
      dz = skin[k + 2]! - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > 0.14 ** 2) continue;
    const gap = nx * dx + ny * dy + nz * dz;
    const along = ux * dx + uy * dy + uz * dz;
    const u = along / (PALM.halfLength * length);
    const across2 = Math.max(0, d2 - gap * gap - along * along) / (PALM.halfWidth * width) ** 2;
    const support = palmSupport(u, across2);
    if (support > 0)
      touch = Math.max(touch, gap + PALM.thickness * width * (1 - PALM.taper * u) * support);
  }
  // Take up the heel pad and a fraction of the available soft depth.
  // Limit travel by hand size even on very deep columns.
  const k = 3 * site;
  const depth = long(skin[h]! - skin[k]!, skin[h + 1]! - skin[k + 1]!, skin[h + 2]! - skin[k + 2]!);
  const offset = touch - Math.min(0.225 * width, 0.145 * width + 0.11 * depth);
  return [sign * (x + nx * offset), cy + floorY + ny * offset, z + nz * offset];
}
