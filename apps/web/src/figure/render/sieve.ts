import * as THREE from "three/webgpu";
import { blank } from "./blank.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

/*
 * Leaves out the hair nobody sees. Of a head's millions of strand pieces one in
 * twenty is in front; the rest lies under it, behind the head or out of the
 * picture. Each frame first draws the pieces the last one showed, then holds
 * every piece against the depth that gives, and draws what has come to light.
 * A piece is left out only if all the pixels it could touch show something
 * nearer, so the picture is the one that drawing everything would give.
 */

const {
  atomicAdd,
  atomicSub,
  bool,
  Break,
  float,
  Fn,
  globalId,
  If,
  instanceIndex,
  int,
  ivec2,
  Loop,
  max,
  min,
  mix,
  storage,
  uint,
  uniform,
  vec2,
  vec4,
  vertexIndex,
} = tsl;

/** Sides, in pixels, of the squares whose farthest depth is kept, each made of the ones before. */
const SQUARES = [4, 16, 64] as const;
const STEP = 4;
/** Squares there is room for: pictures of up to 25 million pixels. */
const ROOM = 1_700_000;
/** Pixels of the largest picture that leaves room for all sizes. */
export const LARGEST = 25_000_000;
/** Compute shaders run in groups of this many squares to a side. */
const GROUP = 8;
/** What rounding may move a depth by. */
const SLACK = 4e-7;
/** Corners of the two triangles a piece is drawn as. */
const CORNERS = 6;

/** A counted mesh drawn after the sieve is kept off the camera's first pass. */
export const LATE = 2;

/** The farthest depth in each square of the picture, for three sizes of square. */
export class Depths {
  readonly size: Uniform<THREE.Vector2> = uniform(new THREE.Vector2(1, 1));
  private readonly wide = SQUARES.map(() => uniform(1, "int"));
  private readonly high = SQUARES.map(() => uniform(1, "int"));
  private readonly from = SQUARES.map(() => uniform(0, "int"));
  private readonly cells: THREE.StorageBufferAttribute;
  readonly renderer: THREE.WebGPURenderer;
  readonly passes: readonly THREE.ComputeNode[];
  /** `depth` is the depth texture of what is drawn so far. */
  constructor(renderer: THREE.WebGPURenderer, depth: N) {
    this.renderer = renderer;
    this.cells = blank(renderer, ROOM, 1);
    const out = storage(this.cells, "float");
    this.passes = SQUARES.map((_, k) => {
      const read = k === 0 ? null : this.reader(k - 1, out);
      const limit = ivec2(this.size).sub(1);
      const nearer = (p: N) => (read === null ? depth.load(min(p, limit)).x : read(p));
      const pass = Fn(() => {
        const cell = ivec2(globalId.xy).toVar();
        If(cell.x.lessThan(this.wide[k]!).and(cell.y.lessThan(this.high[k]!)), () => {
          const far = float(0).toVar();
          for (let i = 0; i < STEP * STEP; i++) {
            const p = cell.mul(STEP).add(ivec2(i % STEP, Math.floor(i / STEP)));
            far.assign(max(far, nearer(p)));
          }
          out.element(this.from[k]!.add(cell.y.mul(this.wide[k]!)).add(cell.x)).assign(far);
        });
        return undefined;
      })().computeKernel([GROUP, GROUP, 1]);
      return pass as unknown as THREE.ComputeNode;
    });
  }

  resize(width: number, height: number): void {
    this.size.value.set(width, height);
    let from = 0;
    SQUARES.forEach((side, k) => {
      const [w, h] = [Math.ceil(width / side), Math.ceil(height / side)];
      this.wide[k]!.value = w;
      this.high[k]!.value = h;
      this.from[k]!.value = from;
      from += w * h;
      this.passes[k]!.dispatchSize = [Math.ceil(w / GROUP), Math.ceil(h / GROUP), 1];
    });
  }

  /** Reads the farthest depth of a square of size `k`, or of the nearest one inside the picture. */
  private reader(k: number, values: N): (cell: N) => N {
    const last = ivec2(this.wide[k]!, this.high[k]!).sub(1);
    return (cell) => {
      const p = cell.clamp(ivec2(0, 0), last);
      return values.element(this.from[k]!.add(p.y.mul(this.wide[k]!)).add(p.x));
    };
  }

  /**
   * Whether anything of a straight piece may be seen: from `a` to `b`, each a
   * pixel, a depth and the metres it lies away, `reach` pixels to either side.
   */
  shows(a: N, b: N, reach: N): N {
    const seen = bool(true).toVar();
    const { size } = this;
    const cells = storage(this.cells, "float").toReadOnly();
    const outside = max(a.xy, b.xy).add(reach).toVar();
    const inside = min(a.xy, b.xy).sub(reach).toVar();
    If(
      outside.x
        .lessThan(0)
        .or(outside.y.lessThan(0))
        .or(inside.x.greaterThan(size.x))
        .or(inside.y.greaterThan(size.y)),
      () => {
        seen.assign(bool(false));
      },
    ).Else(() => {
      const length = b.xy.sub(a.xy).length().toVar();
      // The smallest squares that need few looks along the piece, and are not outgrown by its width.
      const from = (k: number): void => {
        const side = SQUARES[k];
        if (side === undefined) return;
        const read = this.reader(k, cells);
        If(length.lessThan(side * 6).and(reach.lessThan(side / 4)), () => {
          seen.assign(bool(false));
          const looks = max(
            length
              .div(float(side).sub(reach.mul(2)))
              .ceil()
              .toInt(),
            1,
          ).toVar();
          Loop({ start: int(0), end: looks, type: "int", condition: "<" }, ({ i }: { i: N }) => {
            const p = mix(a, b, i.toFloat().div(looks.toFloat())).toVar();
            const q = mix(a, b, i.add(1).toFloat().div(looks.toFloat())).toVar();
            const low = ivec2(min(p.xy, q.xy).sub(reach).div(side).floor()).toVar();
            const high = ivec2(max(p.xy, q.xy).add(reach).div(side).floor()).toVar();
            const far = max(
              max(read(low), read(high)),
              max(read(ivec2(low.x, high.y)), read(ivec2(high.x, low.y))),
            );
            If(min(p.z, q.z).sub(SLACK).lessThanEqual(far), () => {
              seen.assign(bool(true));
              Break();
            });
          });
        }).Else(() => from(k + 1));
      };
      from(0);
    });
    return seen;
  }
}

/** Sifts the pieces of one head of strands, `points` to each, and draws those that show. */
export class Sieve {
  /** The number of the piece a corner belongs to, which of its two ends that is at, and on which side. */
  readonly piece: N;
  readonly end: N;
  readonly side: N;
  /** What the last frame showed, and what this one adds. */
  readonly early = new THREE.BufferGeometry();
  readonly late = new THREE.BufferGeometry();
  readonly pass: THREE.ComputeNode;
  private readonly pages: number;
  private readonly retained;
  private readonly sight = uniform(new THREE.Matrix4());
  /** How far from the middle of the view a place lies, per unit of the picture, and how depth falls off. */
  private readonly lens = uniform(new THREE.Vector4());
  private readonly nearing = uniform(0);
  /** Two indirect draws: pieces kept from the last frame, listed from the front, and new ones, from the back. */
  private readonly draws: THREE.IndirectStorageBufferAttribute;
  private readonly start: Uint32Array<ArrayBuffer>;
  /** The buffers that are this sieve's own. */
  private readonly held: readonly THREE.BufferAttribute[];

  constructor(
    {
      at,
      own,
      count,
      points,
    }: {
      at: THREE.StorageBufferAttribute;
      own: THREE.StorageBufferAttribute;
      count: number;
      points: number;
    },
    depths: Depths,
    pixel: Uniform<number>,
    displace?: (strand: N) => N,
    widthScale?: Uniform<number>,
  ) {
    const pieces = count * (points - 1);
    this.start = new Uint32Array([0, 1, 0, 0, 0, 1, CORNERS * pieces, 0]);
    this.draws = new THREE.IndirectStorageBufferAttribute(this.start.slice(), 1);
    const listed = blank(depths.renderer, pieces, 1, Uint32Array);
    // Independent 32-piece pages keep long curls out of the shift count and
    // prevent one long guide from serialising hundreds of depth queries.
    const pages = Math.ceil((points - 1) / 32);
    this.pages = pages;
    this.retained = uniform(count, "uint");
    const pageCount = uniform(pages, "uint");
    const shown = blank(depths.renderer, count * pages, 1, Uint32Array);
    this.held = [this.draws, listed, shown];
    for (const geometry of [this.early, this.late]) geometry.setDrawRange(0, CORNERS * pieces);
    this.early.setIndirect(this.draws, [0, 16]);
    this.late.setIndirect(this.draws, 16);

    const corner = vertexIndex.mod(CORNERS).toVar();
    this.piece = storage(listed, "uint").toReadOnly().element(vertexIndex.div(CORNERS)).toVar();
    // Two triangles: near left, near right, far left; near right, far right, far left.
    this.end = uint(0b110100).shiftRight(corner).bitAnd(1);
    this.side = uint(0b011010).shiftRight(corner).bitAnd(1).toFloat().mul(2).sub(1);

    const each = uniform(points, "uint");
    const places = storage(at, "vec4").toReadOnly();
    const strands = storage(own, "vec4").toReadOnly();
    const marks = storage(shown, "uint");
    const list = storage(listed, "uint");
    const draws = storage(this.draws, "uint").toAtomic();
    const project = (p: N, width: N, shift?: N) => {
      const pt = places.element(p).toVar();
      const clip = this.sight.mul(vec4(shift ? pt.xyz.add(shift) : pt.xyz, 1)).toVar();
      const ndc = clip.xyz.div(clip.w).toVar();
      // A ribbon stands square to the line of sight, not to the camera: away from the middle of the
      // view one of its edges is nearer than its strand, by no more than this share of half its width.
      const { lens } = this;
      const aside = vec2(ndc.x.add(lens.z).mul(lens.x), ndc.y.add(lens.w).mul(lens.y)).length();
      const half = width.add(clip.w.mul(pixel)).mul(0.5);
      const edge = this.nearing.mul(aside).mul(half).div(clip.w.mul(clip.w)).mul(1.1);
      return vec4(ndc.xy.mul(vec2(0.5, -0.5)).add(0.5).mul(depths.size), ndc.z.sub(edge), clip.w);
    };
    const pass = Fn(() => {
      const strand = instanceIndex.div(pageCount).toVar();
      const page = instanceIndex.mod(pageCount).mul(32).toVar();
      const first = strand.mul(each).add(page).toVar();
      const width = strands
        .element(strand)
        .w.mul(widthScale ?? 1)
        .toVar();
      const before = marks.element(instanceIndex).toVar();
      const after = uint(0).toVar();
      const shift = displace?.(strand).toVar();
      const a = project(first, width, shift).toVar();
      Loop(
        { start: uint(0), end: min(uint(32), each.sub(1).sub(page)), type: "uint", condition: "<" },
        ({ i }: { i: N }) => {
          const b = project(first.add(i).add(1), width, shift).toVar();
          const seen = bool(true).toVar();
          const away = min(a.w, b.w).toVar();
          // What reaches behind the eye has no place in the picture to look at.
          If(away.greaterThan(0.05), () => {
            // As wide as `strands.ts` draws it at most, and half a pixel for good measure.
            const reach = width.div(away.mul(pixel)).add(1).mul(0.5).add(0.5).toVar();
            seen.assign(depths.shows(a, b, reach));
          });
          If(seen, () => {
            const bit = uint(1).shiftLeft(i).toVar();
            const known = before.bitAnd(bit).notEqual(0).and(strand.lessThan(this.retained));
            after.assign(after.bitOr(bit));
            const piece = first.add(i);
            If(known, () => {
              list.element(atomicAdd(draws.element(0), uint(CORNERS)).div(CORNERS)).assign(piece);
            }).Else(() => {
              atomicAdd(draws.element(4), uint(CORNERS)).toStack();
              const top = atomicSub(draws.element(6), uint(CORNERS)).div(CORNERS);
              list.element(top.sub(1)).assign(piece);
            });
          });
          a.assign(b);
        },
      );
      marks.element(instanceIndex).assign(after);
      return undefined;
    })().compute(count * pages);
    this.pass = pass as unknown as THREE.ComputeNode;
  }

  /** Reintroduced strands may have marks from an earlier close-up. They
   * were absent from the last draw and must enter through the late pass. */
  limit(count: number): void {
    this.retained.value = Number(this.pass.count) / this.pages;
    this.pass.count = count * this.pages;
  }

  /** Readies the pass for a camera and for where the body stands. */
  aim(camera: THREE.PerspectiveCamera, body: THREE.Matrix4): void {
    const e = camera.projectionMatrix.elements;
    this.lens.value.set(1 / e[0], 1 / e[5], e[8], e[9]);
    this.nearing.value = -e[14];
    this.sight.value
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(body);
    this.draws.array.set(this.start);
    this.draws.needsUpdate = true;
  }

  dispose(): void {
    this.pass.dispose();
    this.early.dispose();
    this.late.dispose();
    for (const one of this.held) one.dispose();
  }
}
