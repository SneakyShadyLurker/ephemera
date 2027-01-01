import * as THREE from "three/webgpu";
import { type BodyModel, smooth } from "../body/model.ts";
import { type N, numSubgroups, tsl, type Uniform, workgroupUniformLoad } from "./nodes.ts";
import { around } from "./subdivide.ts";

const {
  countOneBits,
  countTrailingZeros,
  cross,
  dot,
  float,
  Fn,
  If,
  invocationSubgroupIndex,
  localId,
  Loop,
  max,
  min,
  smoothstep,
  storage,
  subgroupIndex,
  subgroupMax,
  subgroupMin,
  uint,
  vec3,
  vec4,
  workgroupArray,
  workgroupBarrier,
  workgroupId,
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
  // Fine horizontal-column ordering yields compact 64-disc tiles so distant tiles skip cleanly.
  const spatialKey = (v: number) =>
    Math.floor((T[3 * v]! + 0.5) * 32) * 256 + Math.floor(T[3 * v + 1]! * 32);
  chest.sort((a, b) => spatialKey(a) - spatialKey(b));
  seat.sort((a, b) => spatialKey(a) - spatialKey(b));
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
  subgroupMinSize = 0,
): THREE.ComputeNode[] {
  if (!count) return [];
  const table = storage(sites, "uvec4").toReadOnly();
  const positions = storage(centres, "vec4");
  const axes = storage(normals, "vec4");
  const TILE = 64;
  const chestWgs = Math.ceil(split / TILE);
  const seatCount = count - split;
  const seatWgs = Math.ceil(seatCount / TILE);
  const totalWgs = chestWgs + seatWgs;
  const hasTileBounds =
    count + totalWgs <= centres.count &&
    count + totalWgs <= normals.count &&
    chestWgs <= 32 &&
    seatWgs <= 32;
  const useSubgroupReduce = hasTileBounds && subgroupMinSize >= 16;

  // Dispatch measure on the exact same [totalWgs, 1, 1] x [128, 1, 1] tile grid as gather so
  // each workgroup precomputes its own 128-disc AABB into the unused tail [count..count+totalWgs).
  const wgMin = hasTileBounds ? workgroupArray("vec3", TILE) : null;
  const wgMax = hasTileBounds ? workgroupArray("vec3", TILE) : null;
  const measure = Fn(() => {
    If(clothed.equal(0), () => {
      const lane = localId.x;
      const wg = workgroupId.x;
      const isChest = wg.lessThan(uint(chestWgs));
      const start = isChest.select(uint(0), uint(split));
      const end = isChest.select(uint(split), uint(count));
      const localWg = isChest.select(wg, wg.sub(uint(chestWgs)));
      const idx = start
        .add(localWg.mul(uint(TILE)))
        .add(lane)
        .toVar();
      const active = idx.lessThan(end);
      const pMin = vec3(1e9).toVar();
      const pMax = vec3(-1e9).toVar();
      If(active, () => {
        const row = table.element(idx).toVar();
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
        positions.element(idx).assign(vec4(p, area.div(8 * Math.PI)));
        axes.element(idx).assign(vec4(sum.div(max(area, 1e-10)), 0));
        pMin.assign(p);
        pMax.assign(p);
      });
      if (hasTileBounds && wgMin && wgMax) {
        if (useSubgroupReduce) {
          const sMin = subgroupMin(pMin).toVar();
          const sMax = subgroupMax(pMax).toVar();
          If(invocationSubgroupIndex.equal(uint(0)), () => {
            wgMin.element(subgroupIndex).assign(sMin);
            wgMax.element(subgroupIndex).assign(sMax);
          });
          workgroupBarrier();
          If(lane.equal(uint(0)), () => {
            const bMin = wgMin.element(uint(0)).toVar();
            const bMax = wgMax.element(uint(0)).toVar();
            Loop(
              { name: "sg", start: uint(1), end: numSubgroups, type: "uint", condition: "<" },
              ({ sg }: { sg: N }) => {
                bMin.assign(min(bMin, wgMin.element(sg)));
                bMax.assign(max(bMax, wgMax.element(sg)));
              },
            );
            positions.element(uint(count).add(wg)).assign(vec4(bMin, 0));
            axes.element(uint(count).add(wg)).assign(vec4(bMax, 0));
          });
        } else {
          wgMin.element(lane).assign(pMin);
          wgMax.element(lane).assign(pMax);
          workgroupBarrier();
          for (let stride = TILE >> 1; stride >= 1; stride >>= 1) {
            If(lane.lessThan(uint(stride)), () => {
              wgMin
                .element(lane)
                .assign(min(wgMin.element(lane), wgMin.element(lane.add(uint(stride)))));
              wgMax
                .element(lane)
                .assign(max(wgMax.element(lane), wgMax.element(lane.add(uint(stride)))));
            });
            workgroupBarrier();
          }
          If(lane.equal(uint(0)), () => {
            positions.element(uint(count).add(wg)).assign(vec4(wgMin.element(uint(0)), 0));
            axes.element(uint(count).add(wg)).assign(vec4(wgMax.element(uint(0)), 0));
          });
        }
      }
    });
    return undefined;
  })().compute([totalWgs, 1, 1], [TILE, 1, 1]) as unknown as THREE.ComputeNode;

  const discs = storage(centres, "vec4").toReadOnly();
  const axis = storage(normals, "vec4").toReadOnly();
  const tilePos = workgroupArray("vec4", TILE);
  const tileAxis = workgroupArray("vec4", TILE);
  const tileBox = hasTileBounds ? workgroupArray("vec3", 2) : null;
  const wgMask = hasTileBounds ? workgroupArray("uint", 1) : null;
  const gather = Fn(() => {
    If(clothed.equal(0), () => {
      const lane = localId.x;
      const wg = workgroupId.x;
      const isChest = wg.lessThan(uint(chestWgs));
      const start = isChest.select(uint(0), uint(split)).toVar();
      const end = isChest.select(uint(split), uint(count)).toVar();
      const localWg = isChest.select(wg, wg.sub(uint(chestWgs)));
      const idx = start
        .add(localWg.mul(uint(TILE)))
        .add(lane)
        .toVar();
      const active = idx.lessThan(end).toVar();
      const safeIdx = min(idx, uint(count - 1)).toVar();
      const p = discs.element(safeIdx).xyz.toVar();
      const n = axis.element(safeIdx).xyz.toVar();
      const blocked = float(0).toVar();
      const span = end.sub(start);
      const numTiles = span
        .add(uint(TILE - 1))
        .div(uint(TILE))
        .toVar();
      const runTile = (t: N, tileWg: N) => {
        const base = start.add(t.mul(uint(TILE))).toVar();
        const loadIdx = base.add(lane).toVar();
        If(loadIdx.lessThan(end), () => {
          tilePos.element(lane).assign(discs.element(loadIdx));
          tileAxis.element(lane).assign(axis.element(loadIdx));
        });
        if (hasTileBounds && tileBox) {
          If(lane.equal(uint(0)), () => {
            tileBox.element(uint(0)).assign(discs.element(uint(count).add(tileWg)).xyz);
            tileBox.element(uint(1)).assign(axis.element(uint(count).add(tileWg)).xyz);
          });
        }
        workgroupBarrier();
        const tileLen = min(uint(TILE), end.sub(base)).toVar();
        const runInner = () => {
          Loop(
            { name: "k", start: uint(0), end: tileLen, type: "uint", condition: "<" },
            ({ k }: { k: N }) => {
              const disc = tilePos.element(k).toVar();
              const d = disc.xyz.sub(p).toVar();
              const d2 = dot(d, d).toVar();
              If(d2.lessThan(0.14 ** 2), () => {
                const safeD2 = max(d2, 1e-10).toVar();
                const facing = max(0, dot(n, d)).mul(
                  max(0, dot(tileAxis.element(k).xyz, d).negate()),
                );
                const range = float(1).sub(smoothstep(0.06 ** 2, 0.14 ** 2, safeD2));
                blocked.addAssign(
                  facing
                    .mul(disc.w)
                    .mul(range)
                    .div(safeD2.mul(safeD2.add(disc.w))),
                );
              });
            },
          );
        };
        If(active, () => {
          if (hasTileBounds && tileBox) {
            const tMin = tileBox.element(uint(0));
            const tMax = tileBox.element(uint(1));
            const gap = max(vec3(0), max(tMin.sub(p), p.sub(tMax)));
            If(dot(gap, gap).lessThan(0.14 ** 2), runInner);
          } else runInner();
        });
        workgroupBarrier();
      };
      if (hasTileBounds && wgMask) {
        // Compute overlapping peer-tile bitmask once in lane 0 (1 uniform load total, 0 barriers for skipped tiles).
        If(lane.equal(uint(0)), () => {
          const myMin = discs.element(uint(count).add(wg)).xyz.toVar();
          const myMax = axis.element(uint(count).add(wg)).xyz.toVar();
          const baseWg = isChest.select(uint(0), uint(chestWgs)).toVar();
          const m = uint(0).toVar();
          Loop(
            { name: "t", start: uint(0), end: numTiles, type: "uint", condition: "<" },
            ({ t }: { t: N }) => {
              const tw = baseWg.add(t);
              const bMin = discs.element(uint(count).add(tw)).xyz;
              const bMax = axis.element(uint(count).add(tw)).xyz;
              const wgGap = max(vec3(0), max(myMin.sub(bMax), bMin.sub(myMax)));
              If(dot(wgGap, wgGap).lessThan(0.14 ** 2), () => {
                m.assign(m.bitOr(uint(1).shiftLeft(t)));
              });
            },
          );
          wgMask.element(uint(0)).assign(m);
        });
        const rem = workgroupUniformLoad(wgMask.element(uint(0))).toVar();
        const hits = countOneBits(rem).toVar();
        const baseWg = isChest.select(uint(0), uint(chestWgs)).toVar();
        Loop({ name: "it", start: uint(0), end: hits, type: "uint", condition: "<" }, () => {
          const t = countTrailingZeros(rem).toVar();
          rem.assign(rem.bitAnd(rem.sub(uint(1))));
          runTile(t, baseWg.add(t));
        });
      } else {
        Loop(
          { name: "t", start: uint(0), end: numTiles, type: "uint", condition: "<" },
          ({ t }: { t: N }) => {
            runTile(t, isChest.select(t, uint(chestWgs).add(t)));
          },
        );
      }
      If(active.and(blocked.greaterThan(0)), () => {
        const row = table.element(safeIdx).toVar();
        const shade = min(0.85, blocked).mul(row.w.toFloat().div(255));
        If(shade.greaterThan(0), () => {
          direction.element(row.x).w.mulAssign(shade.oneMinus());
        });
      });
    });
    return undefined;
  })().compute([totalWgs, 1, 1], [TILE, 1, 1]) as unknown as THREE.ComputeNode;
  return [measure, gather];
}
