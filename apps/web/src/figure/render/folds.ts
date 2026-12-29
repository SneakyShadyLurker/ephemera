import * as THREE from "three/webgpu";
import { type BodyModel, smooth } from "../body/model.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { around } from "./subdivide.ts";

const {
  cross,
  dot,
  float,
  Fn,
  If,
  instanceIndex,
  Loop,
  max,
  min,
  smoothstep,
  storage,
  uint,
  vec3,
  vec4,
} = tsl;

/** Signed distance inside the template region used to gather neighbours.
 * The light transport itself uses live positions. */
function margin(x: number, y: number, z: number) {
  const side = 0.2 - Math.abs(x);
  return z > 0
    ? Math.min(side, z - 0.025, y - 1.02, 1.38 - y)
    : Math.min(side, -0.025 - z, y - 0.65, 1 - y);
}

export function foldPatch(x: number, y: number, z: number): 0 | 1 | 2 {
  return margin(x, y, z) > 0 ? (z > 0 ? 1 : 2) : 0;
}

/** One disc per control vertex. Keep winding and the full one-ring even
 * across a bound midline where the two sides don't share displacements. */
export function foldDiscs({ skinCount, skinQuads: Q, template: T }: BodyModel) {
  const chest: number[] = [],
    seat: number[] = [];
  for (let v = 0; v < skinCount; v++) {
    const patch = foldPatch(T[3 * v]!, T[3 * v + 1]!, T[3 * v + 2]!);
    if (patch === 1) chest.push(v);
    if (patch === 2) seat.push(v);
  }
  const { offset, face } = around(Q, skinCount);
  const count = chest.length + seat.length;
  const data = new Array<number>(4 * count);
  for (const [i, v] of chest.concat(seat).entries()) {
    data[4 * i] = v;
    data[4 * i + 1] = data.length / 4;
    for (let j = offset[v]!; j < offset[v + 1]!; j++) {
      const base = 4 * face[j]!;
      let k = 0;
      while (Q[base + k] !== v) k++;
      data.push(Q[base + ((k + 1) % 4)]!, Q[base + ((k + 2) % 4)]!, Q[base + ((k + 3) % 4)]!, 0);
    }
    data[4 * i + 2] = data.length / 4;
    // Fade over the last few control rings so indirect light cannot
    // jump at the edge of a receiver patch as tissue moves past it.
    const edge = margin(T[3 * v]!, T[3 * v + 1]!, T[3 * v + 2]!);
    data[4 * i + 3] = Math.round(255 * smooth(0, 0.035, edge));
  }
  return {
    count,
    split: chest.length,
    sites: new THREE.StorageBufferAttribute(new Uint32Array(data), 4),
  };
}

/** Short-range, two-cosine disc form factors (GPU Gems 2, ch. 14).
 * Estimate occlusion once per displayed pose, after contact. Source and
 * receiver must face each other. A convex surface does not shadow itself.
 * The spread buffers are free until the next display. */
export function foldVisibility(
  { count, split, sites }: ReturnType<typeof foldDiscs>,
  clothed: Uniform<number>,
  skin: N,
  direction: N,
  centres: THREE.StorageBufferAttribute,
  normals: THREE.StorageBufferAttribute,
): THREE.ComputeNode[] {
  if (!count) return [];
  const table = storage(sites, "uvec4").toReadOnly();
  const positions = storage(centres, "vec4");
  const axes = storage(normals, "vec4");
  const measure = Fn(() => {
    If(clothed.equal(0), () => {
      const row = table.element(instanceIndex).toVar();
      const p = skin.element(row.x).xyz.toVar();
      const sum = vec3(0).toVar();
      Loop({ start: row.y, end: row.z, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
        const q = table.element(i).toVar();
        sum.addAssign(
          cross(skin.element(q.y).xyz.sub(p), skin.element(q.z).xyz.sub(skin.element(q.x).xyz)),
        );
      });
      // Each diagonal cross product is twice a quad area, shared four ways.
      const area = sum.length().toVar();
      positions.element(instanceIndex).assign(vec4(p, area.div(8 * Math.PI)));
      axes.element(instanceIndex).assign(vec4(sum.div(max(area, 1e-10)), 0));
    });
    return undefined;
  })().compute(count) as unknown as THREE.ComputeNode;

  const discs = storage(centres, "vec4").toReadOnly();
  const axis = storage(normals, "vec4").toReadOnly();
  const gather = Fn(() => {
    If(clothed.equal(0), () => {
      const row = table.element(instanceIndex).toVar();
      const p = discs.element(instanceIndex).xyz.toVar();
      const n = axis.element(instanceIndex).xyz.toVar();
      const blocked = float(0).toVar();
      const chest = instanceIndex.lessThan(uint(split));
      const start = chest.select(uint(0), uint(split));
      const end = chest.select(uint(split), uint(count));
      Loop({ start, end, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
        const disc = discs.element(i).toVar();
        const d = disc.xyz.sub(p).toVar();
        const d2 = max(dot(d, d), 1e-10).toVar();
        const facing = max(0, dot(n, d)).mul(max(0, dot(axis.element(i).xyz, d).negate()));
        const range = float(1).sub(smoothstep(0.06 ** 2, 0.14 ** 2, d2));
        blocked.addAssign(
          facing
            .mul(disc.w)
            .mul(range)
            .div(d2.mul(d2.add(disc.w))),
        );
      });
      const t = direction.element(row.x).toVar();
      const shade = min(0.85, blocked).mul(row.w.toFloat().div(255));
      direction.element(row.x).assign(vec4(t.xyz, t.w.mul(shade.oneMinus())));
    });
    return undefined;
  })().compute(count) as unknown as THREE.ComputeNode;
  return [measure, gather];
}
