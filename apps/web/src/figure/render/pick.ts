import * as THREE from "three/webgpu";
import { GUIDE_POINTS } from "../body/groom.ts";
import { type BodyModel, clamp } from "../body/model.ts";
import type { EvaluatedPose } from "../body/pose.ts";

/** All positions below are in metres, relative to this person's place in the row. */
export interface Hit {
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  pose: EvaluatedPose;
  joint: number;
  surface: { vertices: Float32Array; face: readonly number[] } | null;
  lock: THREE.Vector3 | null;
  /** A root in template space and the frame at the start of the stroke. */
  section?: { root: [number, number, number]; inverse: THREE.Matrix3 };
  attachment?: { local: THREE.Vector3; matrix: THREE.Matrix4 };
}

interface Mounted {
  mesh: THREE.Mesh;
  matrix: THREE.Matrix4;
  joint: number;
}

/** The source mesh stays in its fitted rest coordinates. Its draw wrapper
 * follows a live, possibly non-rigid mount. Compare distances in figure
 * space and keep the material point for the duration of the hold. */
function onMount(
  ray: THREE.Ray,
  pose: EvaluatedPose,
  { mesh, matrix, joint }: Mounted,
): Hit | null {
  const caster = new THREE.Raycaster();
  caster.ray.copy(ray).applyMatrix4(matrix.clone().invert());
  const first = caster.intersectObject(mesh, false)[0];
  if (!first?.face) return null;
  const point = first.point.clone().applyMatrix4(matrix);
  const normal = (first.normal ?? first.face.normal)
    .clone()
    .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(matrix));
  if (normal.dot(ray.direction) > 0) normal.negate();
  return {
    point,
    normal,
    distance: ray.origin.distanceTo(point),
    pose,
    joint,
    surface: null,
    lock: null,
    attachment: { local: first.point, matrix },
  };
}

export interface Guides {
  rest: Float32Array;
  sites: Int16Array;
  pinned: boolean;
  current: THREE.StorageBufferAttribute;
  bounds: THREE.Box3;
}

/** The mesh in the scene graph is a shared template. Only the GPU knows the
 * moving silhouette. Take one snapshot of the small control mesh on contact,
 * before subdivision, including its current pose and any existing dents. */
export async function pick(
  read: (buffer: THREE.StorageBufferAttribute) => Promise<ArrayBuffer>,
  model: BodyModel,
  pose: EvaluatedPose,
  skin: THREE.StorageBufferAttribute,
  guides: Guides | null,
  ray: THREE.Ray,
  mounted?: Mounted,
  styling?: THREE.Matrix4,
): Promise<Hit | null> {
  const buffers = Promise.all([read(skin), guides && !guides.pinned && read(guides.current)]);
  // Sample the mount in the same frame as the submitted skin readback.
  const attachment = mounted && onMount(ray, pose, mounted);
  const [surface, hair] = await buffers;
  const vertices = new Float32Array(surface);
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    d = new THREE.Vector3();
  const point = new THREE.Vector3(),
    normal = new THREE.Vector3(),
    intersection = new THREE.Vector3();
  let distance = Infinity;
  let joint = 0;
  let face: number[] | null = null;
  const triangle = (u: THREE.Vector3, v: THREE.Vector3, i: number, j: number, k: number) => {
    if (!ray.intersectTriangle(a, u, v, false, intersection)) return;
    const depth = ray.origin.distanceTo(intersection);
    if (depth >= distance) return;
    distance = depth;
    point.copy(intersection);
    THREE.Triangle.getNormal(a, u, v, normal);
    if (normal.dot(ray.direction) > 0) normal.negate();
    face = [i, j, k];
    const da = a.distanceToSquared(point),
      db = u.distanceToSquared(point),
      dc = v.distanceToSquared(point);
    joint = model.boneIndex[4 * (da < db && da < dc ? i : db < dc ? j : k)]!;
  };
  const q = model.skinQuads;
  for (let t = 0; t < q.length; t += 4) {
    const i = q[t]!,
      j = q[t + 1]!,
      k = q[t + 2]!,
      l = q[t + 3]!;
    a.fromArray(vertices, 4 * i);
    b.fromArray(vertices, 4 * j);
    c.fromArray(vertices, 4 * k);
    d.fromArray(vertices, 4 * l);
    triangle(b, c, i, j, k);
    triangle(c, d, i, k, l);
  }

  // Test the live lengths with their own fitted thickness. Pinned roots
  // belong to the head, not to the free part of a lock.
  let lock: THREE.Vector3 | null = null;
  let site = -1;
  if (guides && (hair || styling)) {
    // A fully fixed cut does not run the solver. Transform its rest guides
    // using the same snapshot as the pick, with no second GPU readback.
    const current = hair ? new Float32Array(hair) : guides.rest;
    const node = (v: THREE.Vector3, i: number) => {
      v.fromArray(current, i);
      if (!hair) v.applyMatrix4(styling!);
    };
    for (let i = 0; i < current.length; i += 4) {
      const code = guides.rest[i + 3]!;
      if ((i / 4) % GUIDE_POINTS === 0 || (!styling && code % 1 < 0.02)) continue;
      node(b, i);
      if (b.distanceTo(ray.origin) > distance + 0.12) continue;
      node(a, i - 4);
      const r = clamp(Math.floor(code) * 0.0001, 0.0025, 0.012);
      const gap = ray.distanceSqToSegment(a, b, intersection);
      if (gap > r * r) continue;
      const depth = ray.origin.distanceTo(intersection) - Math.sqrt(r * r - gap);
      if (depth >= distance || depth < 0) continue;
      distance = depth;
      ray.at(depth, point);
      normal.copy(ray.direction).negate();
      lock ??= new THREE.Vector3();
      lock.fromArray(guides.rest, i);
      site = 3 * Math.floor(i / (4 * GUIDE_POINTS));
      joint = model.jointNames.indexOf("head");
    }
  }
  if (attachment && attachment.distance < distance) return attachment;
  if (!Number.isFinite(distance)) return null;
  return {
    distance,
    point,
    normal,
    joint,
    pose,
    lock,
    ...(guides && styling && site >= 0
      ? {
          section: {
            root: [guides.sites[site]!, guides.sites[site + 1]!, guides.sites[site + 2]!] as [
              number,
              number,
              number,
            ],
            inverse: new THREE.Matrix3().setFromMatrix4(styling).invert(),
          },
        }
      : {}),
    surface: !lock && face ? { vertices, face } : null,
  };
}
