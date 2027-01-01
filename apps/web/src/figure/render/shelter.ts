import * as THREE from "three/webgpu";
import type { Grid } from "../body/collider.ts";
import { blank } from "./blank.ts";
import { type N, tsl } from "./nodes.ts";

/*
 * How much of the room's light finds its way to every point of every strand,
 * past the hair around it and the skull beneath. Hair keeps its neighbours as
 * it moves, so this is worked out once, for the standing person.
 */

const {
  atomicAdd,
  Break,
  cos,
  exp,
  float,
  floor,
  Fn,
  fract,
  If,
  instanceIndex,
  int,
  Loop,
  max,
  min,
  mix,
  sin,
  sqrt,
  storage,
  uint,
  uniform,
  vec3,
  vec4,
} = tsl;

/** Cells along each side of the hair's box. */
const SIDE = [112, 144, 112] as const;
/** Fixed point for the sum of strand areas, in square millimetres. */
const FIXED = 4096;
/** Directions looked in, and places on the way. */
const LOOKS = 18;
const STEPS = 8;
/** Of the light that meets a hair, most goes on nearly the way it came. */
const STOPPED = 0.3;

/** Openness of a point as it reaches the shaders: its mean, and which way it lies. */
export interface Shelter {
  /** One number per point: four signed bytes. */
  open: THREE.StorageBufferAttribute;
  /** Run once, in order, when the strands have their places. */
  passes: THREE.ComputeNode[];
  /** Runs them the first time it is asked, and gives back what only they needed. */
  settle(renderer: THREE.WebGPURenderer, batch?: THREE.ComputeNode[]): void;
  /** Gives that back without running them. */
  forget(): void;
  dispose(): void;
}

const pack = (v: N): N => {
  const q = v.clamp(-1, 1).mul(127).add(128.5).toVar();
  return uint(q.x)
    .bitOr(uint(q.y).shiftLeft(8))
    .bitOr(uint(q.z).shiftLeft(16))
    .bitOr(uint(q.w).shiftLeft(24));
};

export const openness = (packed: N): N => {
  const byte = (shift: number) => float(packed.shiftRight(shift).bitAnd(255));
  return vec4(byte(0), byte(8), byte(16), byte(24)).sub(128).div(127);
};

/** No skin anywhere near. */
const NOWHERE: Grid = {
  low: [0, 0, 0],
  size: [2, 2, 2],
  cell: 1,
  distance: new Float32Array(8).fill(1),
};

export function shelter(
  renderer: THREE.WebGPURenderer,
  at: THREE.StorageBufferAttribute,
  own: THREE.StorageBufferAttribute,
  count: number,
  points: number,
  bounds: THREE.Box3,
  skull: Grid = NOWHERE,
): Shelter {
  const totalPoints = count * points;
  // Right-size the occupancy grid for small grooming patches (pubic/brows) while keeping full resolution for scalp.
  const side: readonly [number, number, number] = totalPoints < 120_000 ? [64, 64, 64] : SIDE;
  const gridCells = side[0] * side[1] * side[2];
  const open = blank(renderer, totalPoints, 1, Uint32Array);
  // WebGPU buffers are guaranteed zero-initialized on creation, so no explicit clear pass is needed.
  const grid = blank(renderer, gridCells, 1, Uint32Array);
  const solid = new THREE.StorageBufferAttribute(skull.distance, 1);
  const size = bounds.getSize(new THREE.Vector3()).addScalar(0.012);
  const low = uniform(bounds.min.clone().subScalar(0.006));
  const cell = uniform(new THREE.Vector3(size.x / side[0], size.y / side[1], size.z / side[2]));
  const volume = uniform((size.x * size.y * size.z) / gridCells);
  const each = uniform(points, "uint");
  const places = storage(at, "vec4").toReadOnly();
  const strands = storage(own, "vec4").toReadOnly();
  const sides = vec3(...side);
  const index = (p: N) => {
    const c = p.clamp(vec3(0), sides.sub(1)).toVar();
    return uint(c.x.add(c.y.mul(side[0])).add(c.z.mul(side[0] * side[1])));
  };
  // One node each: every other would bind the same buffer once more.
  const tally = storage(grid, "uint").toAtomic();
  const density = storage(grid, "uint").toReadOnly();
  const depths = storage(solid, "float").toReadOnly();

  // What a cell holds of hair, as the area its pieces show from the side.
  const splat = Fn(() => {
    const id = instanceIndex;
    const strand = id.div(each);
    const width = strands.element(strand).w.toVar();
    If(width.greaterThan(0), () => {
      const i = id.mod(each);
      const here = places.element(id).xyz.toVar();
      const next = places.element(id.add(i.lessThan(each.sub(1)).select(uint(1), uint(0)))).xyz;
      const area = next
        .sub(here)
        .length()
        .mul(width)
        .mul(1e6 * FIXED);
      const cellOf = floor(here.sub(low).div(cell));
      atomicAdd(tally.element(index(cellOf)), uint(area.add(0.5)));
    });
    return undefined;
  })().compute(totalPoints, [128]);

  const corner = uniform(new THREE.Vector3(...skull.low));
  const cube = uniform(skull.cell);
  const wide = uniform(new THREE.Vector3(...skull.size));
  const inside = (p: N): N => {
    const q = p.sub(corner).div(cube).clamp(vec3(0), wide.sub(1.001)).toVar();
    const i = floor(q).toVar();
    const f = q.sub(i).toVar();
    const read = (x: number, y: number, z: number) =>
      depths.element(
        uint(i.x.add(x).add(i.y.add(y).mul(wide.x)).add(i.z.add(z).mul(wide.x).mul(wide.y))),
      );
    const row = (y: number, z: number) => mix(read(0, y, z), read(1, y, z), f.x);
    return mix(mix(row(0, 0), row(1, 0), f.y), mix(row(0, 1), row(1, 1), f.y), f.z);
  };

  const look = Fn(() => {
    const id = instanceIndex;
    const width = strands.element(id.div(each)).w;
    If(width.greaterThan(0), () => {
      const here = places.element(id).xyz.toVar();
      // Neighbours look in other directions, and are averaged where they are drawn.
      const seed = fract(sin(float(id.mod(65_521)).mul(12.9898)).mul(43_758.5453)).toVar();
      const sum = vec4(0).toVar();
      Loop({ start: int(0), end: int(LOOKS), type: "int", name: "k" }, ({ k }: { k: N }) => {
        const y = float(k)
          .add(0.5)
          .mul(-2 / LOOKS)
          .add(1)
          .toVar();
        const flat = sqrt(y.mul(y).oneMinus());
        const turn = float(k).mul(2.399_963).add(seed.mul(6.283_185));
        const way = vec3(cos(turn).mul(flat), y, sin(turn).mul(flat)).toVar();
        const depth = float(0).toVar();
        const from = float(0).toVar();
        const to = float(0.0016).toVar();
        Loop({ start: int(0), end: int(STEPS), type: "int", name: "step" }, () => {
          const p = here.add(way.mul(mix(from, to, seed.mul(0.6).add(0.3)))).toVar();
          If(inside(p).lessThan(-0.001), () => {
            depth.assign(12);
            Break();
          });
          const q = p.sub(low).div(cell).toVar();
          const out = max(max(q.x.sub(sides.x), q.y.sub(sides.y)), q.z.sub(sides.z));
          If(max(out, min(min(q.x, q.y), q.z).negate()).lessThan(0), () => {
            const area = float(density.element(index(floor(q)))).mul(1e-6 / FIXED);
            depth.addAssign(area.div(volume).mul(to.sub(from)));
          });
          from.assign(to);
          to.mulAssign(1.78);
        });
        const light = exp(depth.mul(-STOPPED)).toVar();
        sum.addAssign(vec4(way.mul(light).mul(3), light));
      });
      const mean = sum.div(LOOKS).toVar();
      // The slope can reach past one near the surface. Halve it to fit.
      storage(open, "uint")
        .element(id)
        .assign(pack(vec4(mean.xyz.mul(0.5), mean.w)));
    });
    return undefined;
  })().compute(totalPoints, [128]);

  const passes = [splat, look] as unknown as THREE.ComputeNode[];
  let settled = false;
  let pendingForget = false;
  const disposeScratch = () => {
    for (const pass of passes) pass.dispose();
    grid.dispose();
    solid.dispose();
  };
  const forget = () => {
    if (settled && !pendingForget) return;
    settled = true;
    pendingForget = false;
    disposeScratch();
  };
  return {
    open,
    passes,
    settle(renderer, batch) {
      if (pendingForget) {
        // Scratch buffers were queued in the prior frame's batch and have now executed.
        pendingForget = false;
        disposeScratch();
        return;
      }
      if (settled) return;
      if (batch !== undefined) {
        // Run strictly after hair:expand inside the same batch, then release scratch on the next frame.
        batch.push(...passes);
        settled = true;
        pendingForget = true;
        return;
      }
      void renderer.compute(passes);
      forget();
    },
    forget,
    dispose() {
      if (!settled || pendingForget) {
        pendingForget = false;
        disposeScratch();
      }
      settled = true;
      open.dispose();
    },
  };
}

/** The share of the light from around `normal` that gets in. */
export const sheltered = (open: N, normal: N): N =>
  open.w
    .add(
      open.xyz
        .mul(2)
        .dot(normal)
        .mul(2 / 3),
    )
    .clamp(0.02, 1);
