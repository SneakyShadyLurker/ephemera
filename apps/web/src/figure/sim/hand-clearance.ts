import { Box3, Matrix4, Triangle, Vector3 } from "three/webgpu";
import { PALM } from "../body/hand.ts";
import type { BodyModel } from "../body/model.ts";
import type { EvaluatedPose } from "../body/pose.ts";
import type { DynamicRigData } from "./dynamic.ts";

interface Cell {
  bounds: Box3;
  faces: number[];
}

const SKIN_GAP = 0.001;

export const onArm = (name: string, side: string) =>
  name.startsWith(side) && /_(shoulder|arm|elbow|hand)/.test(name);

/** Keep the fitted, gravity-loaded contact surface from the pick. Group
 * nearby faces by their moving bone. A bin is only a broad phase: even
 * very fine fingers meet continuous triangles, including on rigid skin. */
export function handSupports(model: BodyModel, pose: EvaluatedPose, vertices: Float32Array) {
  const segments = model.jointNames.map((name, joint) => {
    const bind = new Matrix4().fromArray(pose.boneMatrices, 16 * joint);
    return {
      name,
      joint,
      bind,
      inverse: bind.clone().invert(),
      bounds: new Box3(),
      bins: new Map<number, Cell>(),
    };
  });
  const q = model.skinQuads,
    p = new Vector3();
  for (let f = 0; f < q.length; f += 4) {
    const i = q[f]!;
    const part = segments[model.boneIndex[4 * i]!]!;
    p.fromArray(vertices, 4 * i);
    // Five centimetre bins within the captured figure.
    const key = Math.floor(20 * p.x) + 256 * (Math.floor(20 * p.y) + 256 * Math.floor(20 * p.z));
    let cell = part.bins.get(key);
    if (!cell) {
      cell = { bounds: new Box3(), faces: [] };
      part.bins.set(key, cell);
    }
    cell.faces.push(f);
    for (let k = 0; k < 4; k++) cell.bounds.expandByPoint(p.fromArray(vertices, 4 * q[f + k]!));
  }
  for (const part of segments)
    for (const cell of part.bins.values()) part.bounds.union(cell.bounds);
  // A terminal joint can lie right at the nail. Fit the pads to the
  // moving skin, instead of treating those joints as sphere centres.
  const pads = [];
  for (const { joint, inverse, name, bins } of segments) {
    if (!name.includes("_hand_") || !bins.size) continue;
    const next = model.parents.indexOf(joint);
    if (next < 0) continue;
    const base = new Vector3().fromArray(pose.worldJoints, 3 * joint);
    const axis = new Vector3().fromArray(pose.worldJoints, 3 * next).sub(base);
    const middle = 0.5 * axis.lengthSq();
    const slices: Vector3[][] = [[], []];
    for (const { faces } of bins.values())
      for (const f of faces) {
        const site = new Vector3().fromArray(vertices, 4 * q[f]!);
        slices[p.copy(site).sub(base).dot(axis) < middle ? 0 : 1]!.push(site);
      }
    for (const slice of slices) {
      if (!slice.length) continue;
      const local = new Box3().setFromPoints(slice).getCenter(new Vector3()).applyMatrix4(inverse);
      let size = 0;
      for (const v of slice) size = Math.max(size, v.applyMatrix4(inverse).sub(local).lengthSq());
      pads.push({
        name,
        joint,
        local,
        offsets: slice,
        radius: Math.sqrt(size) + SKIN_GAP,
      });
    }
  }
  return { segments, vertices, pads };
}

/** Sweep the last accepted arm to its next pose in each moving support's
 * frame. Only oppose the inward component of the reach. A fingertip grazing
 * the hip must leave both the sliding motion and the trunk springs alone. */
export function slideArm(
  model: BodyModel,
  rig: DynamicRigData,
  surface: ReturnType<typeof handSupports>,
  side: string,
  from: EvaluatedPose,
  to: EvaluatedPose,
  rest: EvaluatedPose,
  pivot: number,
  velocity: Vector3,
  hinge?: { velocity: Vector3; min: number; max: number },
  contact = 0,
) {
  const scale = rig.radii.arm;
  const transform = new Matrix4();
  const sample = (
    at: (pose: EvaluatedPose) => Vector3,
    radius: number,
    pad?: (typeof surface.pads)[number],
  ) => ({
    start: at(from),
    end: at(to),
    rest: at(rest),
    radius,
    pad,
    separation: 0,
    nearest: Infinity,
    push: 0,
    normal: new Vector3(),
  });
  const point = (name: string, radius: number, other = name, t = 0) => {
    const i = 3 * model.jointNames.indexOf(`${side}_${name}`);
    const j = 3 * model.jointNames.indexOf(`${side}_${other}`);
    return sample(
      (pose) =>
        new Vector3()
          .fromArray(pose.worldJoints, i)
          .lerp(new Vector3().fromArray(pose.worldJoints, j), t),
      radius,
    );
  };
  const wrist = point("hand", 0.74 * scale);
  const index = point("hand_index_1", 0.42 * scale);
  const pinky = point("hand_pinky_1", 0.42 * scale);
  // As the hand turns flat, use the fitted palm pad's thickness. A
  // round forearm clearance here would hold the palm off the surface.
  wrist.radius += (PALM.thickness * index.end.distanceTo(pinky.end) - wrist.radius) * contact;
  const points = [point("elbow", 0.86 * scale), wrist, index, pinky];
  for (const t of [0.25, 0.5, 0.75]) points.push(point("elbow", (1 - 0.28 * t) * scale, "hand", t));
  for (const pad of surface.pads) {
    const { name, joint, local, radius } = pad;
    if (name.startsWith(side))
      points.push(
        sample(
          (pose) => local.clone().applyMatrix4(transform.fromArray(pose.boneMatrices, 16 * joint)),
          radius,
          pad,
        ),
      );
  }

  const a = new Matrix4(),
    b = new Matrix4(),
    forward = new Matrix4();
  const origin = new Vector3(),
    end = new Vector3(),
    authored = new Vector3(),
    near = new Vector3(),
    delta = new Vector3(),
    normal = new Vector3(),
    bounds = new Box3(),
    tri = new Triangle();
  const { vertices, segments } = surface;
  const q = model.skinQuads;
  for (const { joint, bind, name, bins, bounds: extent } of segments) {
    if (!bins.size || onArm(name, side)) continue;
    a.fromArray(from.boneMatrices, 16 * joint)
      .invert()
      .premultiply(bind);
    b.fromArray(to.boneMatrices, 16 * joint)
      .invert()
      .premultiply(bind);
    forward.copy(b).invert().setPosition(0, 0, 0);
    for (const p of points) {
      origin.copy(p.start).applyMatrix4(a);
      end.copy(p.end).applyMatrix4(b);
      bounds.makeEmpty().expandByPoint(origin).expandByPoint(end).expandByScalar(p.radius);
      if (!bounds.intersectsBox(extent)) continue;
      authored.copy(p.rest).applyMatrix4(b);
      const reach = p.radius + origin.distanceTo(end);
      let nearest = Math.min(p.nearest, reach * reach);
      for (const cell of bins.values()) {
        if (!bounds.intersectsBox(cell.bounds)) continue;
        for (const f of cell.faces) {
          tri.a.fromArray(vertices, 4 * q[f]!);
          tri.b.fromArray(vertices, 4 * q[f + 1]!);
          for (let k = 2; k < 4; k++) {
            tri.c.fromArray(vertices, 4 * q[f + k]!);
            tri.closestPointToPoint(origin, near);
            const d2 = delta.copy(origin).sub(near).lengthSq();
            if (d2 < nearest) {
              p.nearest = nearest = d2;
              tri.getNormal(normal);
              if (delta.dot(normal) > 0) normal.copy(delta).normalize();
              // Sweep against the tangent at the closest point. Close any
              // residual penetration gradually, leaving authored contacts
              // (such as a resting hand on the hip) free to return.
              const stop = Math.min(p.radius, authored.distanceTo(near), delta.dot(normal) + 0.004);
              p.separation = delta.copy(end).sub(near).dot(normal);
              p.push = stop - p.separation;
              p.normal.copy(normal).applyMatrix4(forward);
            }
            tri.b.copy(tri.c);
          }
        }
      }
    }
  }
  const arm = new Vector3().fromArray(to.worldJoints, 3 * pivot);
  const back = new Matrix4()
    .fromArray(to.boneMatrices, 16 * model.parents[pivot]!)
    .invert()
    .setPosition(0, 0, 0);
  const axis = new Vector3(),
    correction = new Vector3();
  const elbow = model.jointNames.indexOf(`${side}_elbow`);
  const centre = new Vector3().fromArray(to.worldJoints, 3 * elbow);
  const hingeAxis = new Vector3().fromArray(to.boneMatrices, 16 * model.parents[elbow]!);
  let flex = 0;
  for (const p of points) {
    if (p.push <= 0) continue;
    if (p.pad && contact) {
      // The enclosing sphere can be much wider than the flattened pad.
      // Test its fitted outline once along the final contact normal.
      transform.fromArray(to.boneMatrices, 16 * p.pad.joint).invert();
      delta.copy(p.normal).transformDirection(transform);
      let depth = 0;
      for (const v of p.pad.offsets) depth = Math.max(depth, -delta.dot(v));
      const extent = p.radius + contact * (depth + SKIN_GAP - p.radius);
      p.push = Math.min(p.push, extent - p.separation);
      if (p.push <= 0) continue;
    }
    // A small joint rotation moves the sample along the normal by
    // dot(rotation, lever x normal). Project both angle and velocity in
    // the spring's parent frame, bounding the inverse for short levers.
    axis.copy(p.end).sub(arm).cross(p.normal).applyMatrix4(back);
    const lever = hinge ? delta.copy(p.end).sub(centre).cross(p.normal).dot(hingeAxis) : 0;
    const depth = p.push - axis.dot(correction) - flex * lever;
    if (depth <= 0) continue;
    const shoulder = Math.max(0.012, axis.lengthSq());
    const total = shoulder + lever * lever;
    const turn = hinge
      ? Math.min(hinge.max, Math.max(hinge.min, flex + (lever * depth) / total)) - flex
      : 0;
    flex += turn;
    correction.addScaledVector(axis, (depth - lever * turn) / shoulder);
    const impulse = -Math.min(0, velocity.dot(axis) + lever * (hinge?.velocity.x ?? 0)) / total;
    velocity.addScaledVector(axis, impulse);
    if (hinge) hinge.velocity.x += lever * impulse;
  }
  return { correction: correction.clampLength(0, 0.1), flex };
}
