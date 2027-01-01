import { type BodyModel, clamp, inRegion, long, smooth } from "../body/model.ts";
import type { Vec } from "../body/pose.ts";
import { CONTACT_MODULUS } from "./contact.ts";
import { coloredCageOf, type DynamicRigData } from "./dynamic.ts";

export interface PadAxes {
  across: Vec;
  along: Vec;
}

/** This neighbourhood moves with the skin. Walking the actual surface keeps
 * the back of a hand, the far side of a fold and other limbs out of a grip.
 * Use chord length locally to avoid following the grid of the quads. */
function patch(
  model: BodyModel,
  skin: Float32Array,
  face: readonly number[],
  point: Vec,
  radius: number,
  distance: Float32Array,
) {
  const { adjOffset, adjIndex, adjWeight } = coloredCageOf(model).softMap;
  distance.fill(Infinity);
  const queue: number[] = [];
  const from = (v: number, [x, y, z]: Vec) =>
    long(skin[4 * v]! - x, skin[4 * v + 1]! - y, skin[4 * v + 2]! - z);
  for (const v of face) {
    distance[v] = from(v, point);
    queue.push(v);
  }
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i]!;
    const p: Vec = [skin[4 * v]!, skin[4 * v + 1]!, skin[4 * v + 2]!];
    for (let k = adjOffset[v]!; k < adjOffset[v + 1]!; k++) {
      if (!adjWeight[k]) continue;
      const next = adjIndex[k]!;
      const travel = distance[v]! + from(next, p);
      if (travel > radius || travel + 1e-5 >= distance[next]!) continue;
      distance[next] = travel;
      queue.push(next);
    }
  }
  for (let v = 0; v < distance.length; v++) {
    if (Number.isFinite(distance[v])) distance[v] = Math.max(from(v, point), 0.8 * distance[v]!);
  }
}

/** The columns and finer skin controls use the same pair of finger pads.
 * The second half of the buffer holds the closing and twisting directions
 * in the contact's tangent plane. A moving fingertip only uses the first. */
export function pressurePatch(
  model: BodyModel,
  rig: DynamicRigData,
  skin: Float32Array,
  face: readonly number[],
  point: Vec,
  out: Float32Array,
  distance: Float32Array,
  axes?: PadAxes,
): void {
  const { cage, skinCount } = model;
  const n = cage.nodes.length;
  const { vertexToSoft } = coloredCageOf(model).softMap;
  const depth = (i: number) => {
    const a = 3 * i,
      b = a + 6 * n,
      p = rig.settledCage;
    return long(p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!);
  };
  const interpolate = (v: number, sample: (column: number) => number, fallback = 0) => {
    const s = vertexToSoft[v]!;
    if (s === 0xffffffff) return fallback;
    let h = 0;
    for (let k = 3 * s; k < 3 * s + 3; k++) h += sample(cage.corner[k]!) * cage.bary[k]!;
    return h;
  };
  const thickness = (v: number) => interpolate(v, depth);
  const frequency = (i: number) => Math.sqrt(rig.relaxation[i]! * rig.nodeInvMass[i + 2 * n]!);
  const h = face.reduce((sum, v) => sum + thickness(v), 0) / face.length;
  const pad = clamp(0.015 + 0.08 * h, 0.015, 0.022);
  const grip = clamp(0.035 + 0.38 * h, 0.035, 0.071);
  patch(model, skin, face, point, 2.4 * grip, distance);
  out.fill(0, 0, axes ? out.length : 4 * (n + skinCount));
  const pads = (site: number, v: number) => {
    if (!axes) return;
    const x = skin[4 * v]! - point[0];
    const y = skin[4 * v + 1]! - point[1];
    const z = skin[4 * v + 2]! - point[2];
    const project = ([a, b, c]: Vec) => (a * x + b * y + c * z) / grip;
    const u = project(axes.across);
    const w = project(axes.along);
    const finger = Math.exp(-(((Math.abs(u) - 0.58) / 0.4) ** 2 + (w / 0.64) ** 2));
    const at = 4 * (n + skinCount + site);
    // Two opposed loads close over a raised centre. Angular travel is
    // perpendicular to the radius and falls off with the grip itself.
    out[at] = -0.46 * Math.tanh(4 * u) * finger;
    out[at + 1] = 0.31 * finger - 0.22 * Math.exp(-((u * u + w * w) * 7));
    out[at + 2] = -0.48 * w;
    out[at + 3] = 0.48 * u;
  };
  for (let i = 0; i < n; i++) {
    const v = cage.nodes[i]!,
      r = distance[v]!;
    const w = rig.nodeInvMass[i + 2 * n]!;
    if (!w || cage.border[i] || r >= grip * 1.65) continue;
    const d = depth(i);
    // Area times inverse mass gives compliant contact on a light skin
    // column and a slower response at a heavy free pole.
    const area = rig.restEdgeLen[v]! ** 2;
    const rate = clamp(Math.sqrt(CONTACT_MODULUS * area * w), 100, 470);
    const reach = clamp(0.34 * d + 0.0015, 0.002, 0.025);
    out[4 * i] = reach * Math.exp(-((r / (pad * 1.58)) ** 2));
    out[4 * i + 1] = Math.min(0.055, 0.002 + 0.56 * d) * smooth(1.65, 0, r / grip);
    out[4 * i + 2] = rate;
    out[4 * i + 3] = smooth(1.65, 0.42, r / grip);
    pads(i, v);
  }

  // The column solve supplies the travelling load and rebound. Resolve the
  // smaller compliant pad on top of it *before* strain, skin contact and
  // subdivision. A shallow displaced rim accompanies the central dent.
  const fixed = inRegion(
    model,
    "eye_sockets",
    "left_orbital_region",
    "right_orbital_region",
    "mouth_sock",
    "eye_interiors",
  );
  const cheek = inRegion(model, "left_cheek_region", "right_cheek_region");
  for (let v = 0; v < skinCount; v++) {
    const r = distance[v]!;
    if (r > grip * 1.6 || fixed(v)) continue;
    const d = thickness(v);
    const joint = model.jointNames[model.boneIndex[4 * v]!]!;
    const thin = cheek(v)
      ? 0.0034
      : joint === "head"
        ? 0.0012
        : joint.includes("foot") || joint.includes("toe")
          ? 0
          : 0.0018;
    const fine = Math.min(0.008, thin + 0.155 * d);
    if (!fine) continue;
    // Sample both the existing transient shear branch (sqrt(k/m)) and
    // the local loss. Bound the frequency of this finer mode; the coarse
    // volume already carries the long wavelengths and attachment damping.
    const rate = clamp(interpolate(v, frequency, 90), 26, 95);
    const loss = interpolate(v, (i) => rig.damping[i]!, 60);
    const t = r / pad;
    const at = 4 * (n + v);
    out[at] = fine * (Math.exp(-t * t) - 0.31 * Math.exp(-(((t - 1.55) / 0.59) ** 2)));
    out[at + 1] = fine * smooth(1.55, 0, r / grip);
    out[at + 2] = rate;
    out[at + 3] = clamp(0.19 + rate * 0.0024 + 0.0006 * loss, 0.28, 0.6);
    pads(n + v, v);
  }
}
