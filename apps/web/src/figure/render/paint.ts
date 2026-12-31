import { areaNormals, type BodyModel, inRegion, movedBy, smooth } from "../body/model.ts";

type Vec = readonly [number, number, number];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function unit(a: Vec): Vec {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** What is painted on the template once, four numbers per skin vertex. */
export function paintings(model: BodyModel) {
  const { template: T, skinCount } = model;
  const rest = new Float32Array(4 * skinCount);
  const reaching = movedBy(model, /arm|elbow|hand/);
  for (let v = 0; v < skinCount; v++) {
    rest.set(T.subarray(3 * v, 3 * v + 3), 4 * v);
    rest[4 * v + 3] = reaching(v) ? 1 : 0;
  }
  // Head and hand skin are disjoint. Share the existing attribute (and the
  // eighth WebGPU binding) rather than allocate a new array across the body.
  const finger = fingers(model);
  const { vertices, chart, lining } = model.facial;
  for (let i = 0; i < chart.length / 3; i++) {
    const v = vertices[i]!;
    finger[4 * v] = chart[3 * i]!;
    finger[4 * v + 1] = chart[3 * i + 1]!;
    finger[4 * v + 2] = chart[3 * i + 2]!;
    finger[4 * v + 3] = lining[i]! / 255;
  }
  return { rest, paint: colouring(model), finger };
}

/** Lips, where blood shows, palms and soles, and where the sun reaches. */
function colouring(model: BodyModel): Float32Array<ArrayBuffer> {
  const { template: T, skinCount } = model;
  const out = new Float32Array(4 * skinCount);
  const N = areaNormals(T, model.skinQuads, skinCount);
  const lips = inRegion(model, "upper_lip", "lower_lip");
  const nose = inRegion(model, "nose_region");
  const ears = inRegion(model, "ears");
  const cheeks = inRegion(model, "left_cheek_region", "right_cheek_region");
  const hands = inRegion(model, "left_hand", "right_hand");
  const forearm = inRegion(model, "left_forearm", "right_forearm");
  const inner = inRegion(model, "mouth_sock", "eye_sockets");
  const chin = inRegion(model, "chin_region");
  const neckJoint = movedBy(model, /\bneck\b/);
  const above = movedBy(model, /head|neck/);
  const jointOf = (name: string): Vec => {
    const i = 3 * model.jointNames.indexOf(name);
    return [model.joints[i]!, model.joints[i + 1]!, model.joints[i + 2]!];
  };
  const lElbow = jointOf("left_elbow");
  const lKnee = jointOf("left_knee");
  const lFoot = jointOf("left_foot");
  const bell = (d: number, width: number) => Math.exp(-((d / width) ** 2));
  for (let v = 0; v < skinCount; v++) {
    const x = Math.abs(T[3 * v]!);
    const y = T[3 * v + 1]!;
    const z = T[3 * v + 2]!;
    const down = -N[3 * v + 1]!;
    const face = y > 1.44 && above(v);
    const elbow =
      bell(Math.hypot(x - Math.abs(lElbow[0]), y - lElbow[1]), 0.032) *
      (z < lElbow[2] + 0.008 ? 1 : 0.2);
    const knee = bell(y - (lKnee[1] + 0.009), 0.03) * smooth(0, 0.05, z) * (x > 0.08 ? 1 : 0);
    const cheek = bell(x - 0.046, 0.031) * bell(y - 1.567, 0.023) * smooth(0.075, 0.115, z);
    const clavicle =
      bell(y - 1.365, 0.042) * smooth(0.19, 0.02, x) * smooth(0.015, 0.075, z) * 0.26;
    const ankle = bell(y - (lFoot[1] + 0.005), 0.032) * smooth(0.07, 0.14, x) * 0.32;
    const flush = Math.max(
      nose(v) ? 0.55 * smooth(0.13, 0.17, z) : 0,
      (cheeks(v) ? 0.16 : 0) + 0.47 * cheek,
      chin(v) ? 0.16 * smooth(0.09, 0.13, z) : 0,
      ears(v) ? 0.78 : 0,
      hands(v) ? 0.35 + 0.4 * smooth(0.6, 0.66, x) : 0,
      clavicle,
      ankle,
      0.55 * knee,
      0.5 * elbow,
      0.45 * (1 - smooth(0.02, 0.07, y)),
      inner(v) ? 1.6 : 0,
    );
    out[4 * v] = lips(v) ? 1 : 0;
    out[4 * v + 1] = flush;
    out[4 * v + 2] = Math.max(
      hands(v) ? smooth(0.1, 0.6, down) : 0,
      y < 0.05 ? smooth(0.2, 0.7, down) : 0,
    );
    // Long-term exposure follows orientation in the template. A change
    // of pose or lighting must never move pigment across the skin.
    const sky = smooth(0.75, -0.65, down);
    const facial = face ? (0.44 + 0.41 * sky + 0.15 * cheek) * smooth(1.44, 1.51, y) : 0;
    const neck =
      neckJoint(v) && y > 1.37 && y <= 1.5
        ? (0.22 + 0.42 * sky) * smooth(-0.08, 0.02, -z) * 0.72
        : 0;
    const arm =
      forearm(v) || hands(v)
        ? (0.32 + 0.68 * sky) * smooth(0.33, 0.435, x)
        : y > 1.15 && x > 0.17 && x <= 0.44
          ? (0.18 + 0.56 * sky) * smooth(0.17, 0.25, x)
          : 0;
    const shoulder = smooth(1.26, 1.4, y) * (0.22 + 0.52 * sky);
    const upperBack =
      y > 1.16 && y < 1.42 && z < -0.02 && x < 0.22
        ? (0.18 + 0.44 * sky) * smooth(1.16, 1.3, y)
        : 0;
    const leg =
      y > 0.12 && y < 0.78
        ? (0.12 + 0.36 * sky) * smooth(-0.02, 0.05, z) * smooth(0.06, 0.14, x)
        : 0;
    out[4 * v + 3] =
      inner(v) || lips(v) ? 0 : Math.max(facial, neck, arm, shoulder, upperBack, leg);
  }
  return out;
}

/** Outside the chart on the palm side. Remove its share after subdivision. */
export const OFF_NAIL = 9;

/** Nail coordinates in x and y, the way along the finger in z, the back of the hand in w. */
function fingers(model: BodyModel): Float32Array<ArrayBuffer> {
  const { template: T, joints: J, skinCount, jointNames, boneIndex } = model;
  const out = new Float32Array(4 * skinCount);
  for (let v = 0; v < skinCount; v++) out.set([OFF_NAIL, OFF_NAIL], 4 * v);
  const joint = (name: string): Vec => {
    const i = 3 * jointNames.indexOf(name);
    return [J[i]!, J[i + 1]!, J[i + 2]!];
  };
  const at = (v: number): Vec => [T[3 * v]!, T[3 * v + 1]!, T[3 * v + 2]!];
  for (const side of ["left", "right"]) {
    const hand = `${side}_hand`;
    const across = unit(sub(joint(`${hand}_index_1`), joint(`${hand}_pinky_1`)));
    const forward = unit(sub(joint(`${hand}_middle_1`), joint(hand)));
    const out0 = unit(cross(forward, across));
    const back = (out0[1] < 0 ? out0.map((x) => -x) : out0) as unknown as Vec;
    for (const finger of ["thumb", "index", "middle", "ring", "pinky"]) {
      const names = [1, 2, 3, 4].map((k) => `${hand}_${finger}_${k}`);
      const p = names.map(joint) as [Vec, Vec, Vec, Vec];
      const ids = new Set(names.map((name) => jointNames.indexOf(name)));
      const own: number[] = [];
      for (let v = 0; v < skinCount; v++) if (ids.has(boneIndex[4 * v]!)) own.push(v);
      const axis = unit(sub(p[3], p[2]));
      const raised: Vec =
        finger === "thumb"
          ? unit(back.map((x, i) => 0.45 * x + 0.9 * across[i]!) as unknown as Vec)
          : back;
      const d = dot(raised, axis);
      const up = unit(raised.map((x, i) => x - d * axis[i]!) as unknown as Vec);
      const wide = cross(axis, up);
      const tip = own.reduce((most, v) => Math.max(most, dot(sub(at(v), p[2]), axis)), -1);
      const half = own.reduce((most, v) => {
        const q = sub(at(v), p[2]);
        return dot(q, axis) > tip * 0.45 ? Math.max(most, Math.abs(dot(q, wide))) : most;
      }, 0);
      for (const v of own) {
        const q = sub(at(v), p[2]);
        const top = dot(q, up) > 0;
        let along = 0;
        for (const [k, start] of [p[0], p[1], p[2]].entries()) {
          const bone = sub(p[k + 1] ?? start, start);
          const t = dot(sub(at(v), start), bone) / dot(bone, bone);
          if (t > 0) along = k + Math.min(t, 1.6);
        }
        if (top) {
          out[4 * v] = dot(q, wide) / (half * 0.74);
          out[4 * v + 1] = (dot(q, axis) - tip * 0.71) / (tip * 0.25);
        }
        out[4 * v + 2] = along;
        out[4 * v + 3] = top ? 1 : -1;
      }
    }
  }
  return out;
}
