import * as THREE from "three/webgpu";
import { blank } from "./blank.ts";
import { type N, numSubgroups, tsl, type Uniform } from "./nodes.ts";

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
  bool,
  Break,
  countOneBits,
  countTrailingZeros,
  float,
  Fn,
  fract,
  globalId,
  If,
  instanceIndex,
  int,
  invocationSubgroupIndex,
  ivec2,
  localId,
  Loop,
  max,
  min,
  mix,
  smoothstep,
  sqrt,
  storage,
  subgroupAdd,
  subgroupExclusiveAdd,
  subgroupIndex,
  uint,
  uniform,
  vec2,
  vec4,
  vertexIndex,
  workgroupArray,
  workgroupBarrier,
  workgroupId,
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
/** Pages scanned per workgroup during deterministic translucent veil compaction. */
const VEIL_BLOCK = 256;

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
  readonly subgroupMinSize: number;
  readonly passes: readonly THREE.ComputeNode[];
  /** `depth` is the depth texture of what is drawn so far. */
  constructor(renderer: THREE.WebGPURenderer, depth: N, subgroupMinSize = 0) {
    this.renderer = renderer;
    this.subgroupMinSize = subgroupMinSize;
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

/** Parameters for exact stochastic solid-threshold pre-culling of scalp ribbons. */
interface SolidCull {
  readonly taperAt: Uniform<number>;
  readonly rootFade: Uniform<number>;
}

/** Shared 4-vertex quad index layout: near left, near right, far left; near right, far right, far left. */
const QUAD_INDEX = new Uint16Array([0, 1, 2, 1, 3, 2]);
const QUAD_POS = new Float32Array(12);

function makeQuadGeometry(
  draws: THREE.IndirectStorageBufferAttribute,
  offset: number,
  maxInstances: number,
): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(QUAD_POS, 3));
  g.setIndex(new THREE.BufferAttribute(QUAD_INDEX, 1));
  g.setDrawRange(0, CORNERS);
  (g as unknown as { instanceCount?: number }).instanceCount = maxInstances;
  g.setIndirect(draws, offset);
  return g;
}

/** Sifts the pieces of one head of strands, `points` to each, and draws those that show. */
export class Sieve {
  /** Piece indices for early, late (reverse-packed), and optional translucent veil draws. */
  readonly earlyPiece: N;
  readonly latePiece: N;
  readonly veilPiece: N | null;
  /** Which of the piece's two ends (0 or 1) and which side (-1 or +1) a quad vertex sits on. */
  readonly end: N;
  readonly side: N;
  /** What the last frame showed, what this one adds, and the Hi-Z-culled translucent veil. */
  readonly early: THREE.BufferGeometry;
  readonly late: THREE.BufferGeometry;
  readonly veil: THREE.BufferGeometry | null;
  readonly pass: THREE.ComputeNode;
  /** Ordered compute sequence: Hi-Z sift pass followed by deterministic veil prefix-sum compaction (when present). */
  readonly passes: readonly THREE.ComputeNode[];
  private readonly pages: number;
  private readonly veilStride: number;
  private readonly retained;
  private readonly veilActivePages: Uniform<number> | null;
  private readonly veilActiveBlocks: Uniform<number> | null;
  private readonly veilBlockCountPass: THREE.ComputeNode | null;
  private readonly veilScatterPass: THREE.ComputeNode | null;
  private readonly sight = uniform(new THREE.Matrix4());
  /** How far from the middle of the view a place lies, per unit of the picture, and how depth falls off. */
  private readonly lens = uniform(new THREE.Vector4());
  private readonly nearing = uniform(0);
  /** Indexed indirect draws (5 uints = 20 bytes each): early (0), late (20), and optional veil (40). */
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
    veilStride?: number,
    solidCull?: SolidCull,
  ) {
    const pieces = count * (points - 1);
    const hasVeil = veilStride !== undefined && veilStride > 0;
    this.start = hasVeil
      ? new Uint32Array([CORNERS, 0, 0, 0, 0, CORNERS, 0, 0, 0, 0, CORNERS, 0, 0, 0, 0])
      : new Uint32Array([CORNERS, 0, 0, 0, 0, CORNERS, 0, 0, 0, 0]);
    this.draws = new THREE.IndirectStorageBufferAttribute(this.start.slice(), 1);
    const listed = blank(depths.renderer, pieces, 1, Uint32Array);
    // Independent 32-piece pages keep long curls out of the shift count and
    // prevent one long guide from serialising hundreds of depth queries.
    const pages = Math.ceil((points - 1) / 32);
    this.pages = pages;
    this.veilStride = hasVeil ? veilStride : 0;
    this.retained = uniform(count, "uint");
    const pageCount = uniform(pages, "uint");
    const shown = blank(depths.renderer, count * pages, 1, Uint32Array);
    const maxVeilStrands = hasVeil ? Math.ceil(count / veilStride) : 0;
    const maxVeilPages = maxVeilStrands * pages;
    const maxVeilBlocks = hasVeil ? Math.max(1, Math.ceil(maxVeilPages / VEIL_BLOCK)) : 0;
    const veilPieces = hasVeil ? maxVeilStrands * (points - 1) : 0;
    const veilListed = hasVeil ? blank(depths.renderer, veilPieces, 1, Uint32Array) : null;
    const veilMasksAttr = hasVeil ? blank(depths.renderer, maxVeilPages, 1, Uint32Array) : null;
    const veilPageOffAttr = hasVeil ? blank(depths.renderer, maxVeilPages, 1, Uint32Array) : null;
    const blockTotalsAttr = hasVeil ? blank(depths.renderer, maxVeilBlocks, 1, Uint32Array) : null;
    const blockOffsetsAttr = hasVeil ? blank(depths.renderer, maxVeilBlocks, 1, Uint32Array) : null;
    this.held =
      veilListed && veilMasksAttr && veilPageOffAttr && blockTotalsAttr && blockOffsetsAttr
        ? [
            this.draws,
            listed,
            shown,
            veilListed,
            veilMasksAttr,
            veilPageOffAttr,
            blockTotalsAttr,
            blockOffsetsAttr,
          ]
        : [this.draws, listed, shown];
    this.early = makeQuadGeometry(this.draws, 0, pieces);
    this.late = makeQuadGeometry(this.draws, 20, pieces);
    if (veilListed) {
      this.veil = makeQuadGeometry(this.draws, 40, veilPieces);
      this.veilPiece = storage(veilListed, "uint").toReadOnly().element(instanceIndex).toVar();
    } else {
      this.veil = null;
      this.veilPiece = null;
    }

    const lastPiece = uniform(Math.max(0, pieces - 1), "uint");
    const listedRO = storage(listed, "uint").toReadOnly();
    this.earlyPiece = listedRO.element(instanceIndex).toVar();
    this.latePiece = listedRO.element(lastPiece.sub(instanceIndex)).toVar();
    // 4-vertex indexed quad: v0=(0,-1), v1=(0,+1), v2=(1,-1), v3=(1,+1).
    this.end = vertexIndex.shiftRight(uint(1)).bitAnd(uint(1));
    this.side = vertexIndex.bitAnd(uint(1)).toFloat().mul(2).sub(1);

    const each = uniform(points, "uint");
    const veilStep = hasVeil ? uniform(veilStride, "uint") : null;
    const invSegments = float(1).div(max(uint(1), each.sub(uint(1))).toFloat());
    const places = storage(at, "vec4").toReadOnly();
    const strands = storage(own, "vec4").toReadOnly();
    const marks = storage(shown, "uint");
    const list = storage(listed, "uint");
    const veilMasksBuf = veilMasksAttr ? storage(veilMasksAttr, "uint") : null;
    const draws = storage(this.draws, "uint").toAtomic();
    const project = (p: N, width: N, filter: N, shift?: N) => {
      const pt = places.element(p).toVar();
      const clip = this.sight.mul(vec4(shift ? pt.xyz.add(shift) : pt.xyz, 1)).toVar();
      const ndc = clip.xyz.div(clip.w).toVar();
      // A ribbon stands square to the line of sight, not to the camera: away from the middle of the
      // view one of its edges is nearer than its strand, by no more than this share of half its width.
      const { lens } = this;
      const aside = vec2(ndc.x.add(lens.z).mul(lens.x), ndc.y.add(lens.w).mul(lens.y))
        .length()
        .toVar();
      const offAxis = sqrt(aside.mul(aside).add(1)).toVar();
      const eyeDist = clip.w.mul(offAxis);
      const half = width.add(eyeDist.mul(pixel).mul(filter)).mul(0.5).toVar();
      const edge = this.nearing.mul(aside).mul(half).div(clip.w.mul(clip.w)).mul(1.1);
      // Bound projected XY half-span using off-axis magnification and nearest possible corner depth.
      const nearZ = max(0.05, clip.w.sub(aside.mul(half).div(offAxis)));
      const xyReach = half.mul(offAxis).div(nearZ.mul(pixel)).add(0.5);
      return {
        pos: vec4(ndc.xy.mul(vec2(0.5, -0.5)).add(0.5).mul(depths.size), ndc.z.sub(edge), clip.w),
        along: pt.w,
        reach: xyReach,
      };
    };
    const pass = Fn(() => {
      const strand = instanceIndex.div(pageCount).toVar();
      const page = instanceIndex.mod(pageCount).mul(32).toVar();
      const first = strand.mul(each).add(page).toVar();
      const mine = strands.element(strand).toVar();
      const width = mine.w.mul(widthScale ?? 1).toVar();
      const isVeil = veilStep ? strand.mod(veilStep).equal(uint(0)).toVar() : null;
      const filter = isVeil ? isVeil.select(float(1.6), float(1)).toVar() : float(1);
      const before = marks.element(instanceIndex).toVar();
      const after = uint(0).toVar();
      const veilMask = isVeil ? uint(0).toVar() : null;
      const shift = displace?.(strand).toVar();
      const solidEnd = solidCull
        ? (() => {
            const clipped = smoothstep(0.5, 0, mine.y).mul(0.48).toVar();
            const baseThresh = fract(mine.x.mul(37.17)).mul(0.84).add(0.028).toVar();
            return (ptIdx: N, along: N, clipW: N) => {
              const u = ptIdx.toFloat().mul(invSegments);
              const taper = smoothstep(1, solidCull.taperAt, u).mul(0.58).add(0.42);
              const w = width.mul(taper).mul(mix(0.6, 1, smoothstep(0, solidCull.rootFade, along)));
              // clipW <= toEye.length(), so ratioBound >= exact ribbon ratio (100% conservative).
              const ratioBound = w.div(max(clipW, 0.05).mul(pixel)).toVar();
              const root = smoothstep(solidCull.rootFade, 0, along).mul(0.26);
              const thresh = baseThresh.add(max(root, clipped)).toVar();
              return { ratio: ratioBound, thresh };
            };
          })()
        : null;
      If(width.greaterThan(0), () => {
        const aProj = project(first, width, filter, shift);
        const a = aProj.pos.toVar();
        const aReach = aProj.reach.toVar();
        const aSolid = solidEnd ? solidEnd(page, aProj.along, a.w) : null;
        const aRatio = aSolid ? aSolid.ratio : float(0).toVar();
        const aThresh = aSolid ? aSolid.thresh : float(0).toVar();
        Loop(
          {
            start: uint(0),
            end: min(uint(32), each.sub(1).sub(page)),
            type: "uint",
            condition: "<",
          },
          ({ i }: { i: N }) => {
            const bProj = project(first.add(i).add(1), width, filter, shift);
            const b = bProj.pos.toVar();
            const bReach = bProj.reach.toVar();
            const bSolid = solidEnd ? solidEnd(page.add(i).add(1), bProj.along, b.w) : null;
            const wantsSolid =
              aSolid && bSolid
                ? max(aRatio, bSolid.ratio).greaterThan(min(aThresh, bSolid.thresh)).toVar()
                : bool(true).toVar();
            const needsHiZ = isVeil ? wantsSolid.or(isVeil) : wantsSolid;
            If(needsHiZ, () => {
              const seen = bool(true).toVar();
              const away = min(a.w, b.w).toVar();
              // What reaches behind the eye has no place in the picture to look at.
              If(away.greaterThan(0.05), () => {
                const reach = max(aReach, bReach).toVar();
                seen.assign(depths.shows(a, b, reach));
              });
              If(seen, () => {
                const piece = first.add(i);
                If(wantsSolid, () => {
                  const bit = uint(1).shiftLeft(i).toVar();
                  const known = before.bitAnd(bit).notEqual(0).and(strand.lessThan(this.retained));
                  after.assign(after.bitOr(bit));
                  If(known, () => {
                    list.element(atomicAdd(draws.element(1), uint(1))).assign(piece);
                  }).Else(() => {
                    const slot = atomicAdd(draws.element(6), uint(1));
                    list.element(lastPiece.sub(slot)).assign(piece);
                  });
                });
                if (isVeil && veilMask) {
                  If(isVeil, () => {
                    veilMask.assign(veilMask.bitOr(uint(1).shiftLeft(i)));
                  });
                }
              });
            });
            a.assign(b);
            aReach.assign(bReach);
            if (bSolid) {
              aRatio.assign(bSolid.ratio);
              aThresh.assign(bSolid.thresh);
            }
          },
        );
      });
      marks.element(instanceIndex).assign(after);
      if (isVeil && veilMask && veilMasksBuf && veilStep) {
        If(isVeil, () => {
          const vpIdx = strand.div(veilStep).mul(pageCount).add(instanceIndex.mod(pageCount));
          veilMasksBuf.element(vpIdx).assign(veilMask);
        });
      }
      return undefined;
    })().compute(count * pages, [128]);
    this.pass = pass as unknown as THREE.ComputeNode;

    // Deterministic order-preserving stream compaction for translucent veil pieces so
    // alpha-blended fibres always composite in strict ascending (strand, segment) order.
    if (
      hasVeil &&
      veilListed &&
      veilMasksAttr &&
      veilPageOffAttr &&
      blockTotalsAttr &&
      blockOffsetsAttr &&
      veilStep
    ) {
      const veilActivePages = uniform(maxVeilPages, "uint");
      const veilActiveBlocks = uniform(Math.ceil(maxVeilPages / VEIL_BLOCK), "uint");
      this.veilActivePages = veilActivePages;
      this.veilActiveBlocks = veilActiveBlocks;

      const veilMasksRO = storage(veilMasksAttr, "uint").toReadOnly();
      const veilPageOffRW = storage(veilPageOffAttr, "uint");
      const veilPageOffRO = storage(veilPageOffAttr, "uint").toReadOnly();
      const blockTotalsRW = storage(blockTotalsAttr, "uint");
      const blockTotalsRO = storage(blockTotalsAttr, "uint").toReadOnly();
      const blockOffsetsRW = storage(blockOffsetsAttr, "uint");
      const blockOffsetsRO = storage(blockOffsetsAttr, "uint").toReadOnly();
      const veilListRW = storage(veilListed, "uint");
      const drawsPlain = storage(this.draws, "uint");

      const useSubgroupScan = depths.subgroupMinSize >= 16;
      const blockCountPass = Fn(() => {
        const tid = localId.x.toVar();
        const idx = workgroupId.x.mul(uint(VEIL_BLOCK)).add(tid).toVar();
        const cnt = uint(0).toVar();
        If(idx.lessThan(veilActivePages), () => {
          cnt.assign(countOneBits(veilMasksRO.element(idx)));
        });
        if (useSubgroupScan) {
          const sgSums = workgroupArray("uint", VEIL_BLOCK);
          const sgExcl = subgroupExclusiveAdd(cnt).toVar();
          const sgSum = subgroupAdd(cnt).toVar();
          If(invocationSubgroupIndex.equal(uint(0)), () => {
            sgSums.element(subgroupIndex).assign(sgSum);
          });
          workgroupBarrier();
          If(tid.equal(uint(0)), () => {
            const acc = uint(0).toVar();
            Loop(
              { name: "sg", start: uint(0), end: numSubgroups, type: "uint", condition: "<" },
              ({ sg }: { sg: N }) => {
                const s = sgSums.element(sg).toVar();
                sgSums.element(sg).assign(acc);
                acc.addAssign(s);
              },
            );
            blockTotalsRW.element(workgroupId.x).assign(acc);
          });
          workgroupBarrier();
          If(idx.lessThan(veilActivePages), () => {
            veilPageOffRW.element(idx).assign(sgExcl.add(sgSums.element(subgroupIndex)));
          });
        } else {
          const shared = workgroupArray("uint", VEIL_BLOCK);
          shared.element(tid).assign(cnt);
          workgroupBarrier();
          for (let step = 1; step < VEIL_BLOCK; step <<= 1) {
            const add = uint(0).toVar();
            If(tid.greaterThanEqual(uint(step)), () => {
              add.assign(shared.element(tid.sub(uint(step))));
            });
            workgroupBarrier();
            shared.element(tid).addAssign(add);
            workgroupBarrier();
          }
          const excl = shared.element(tid).sub(cnt);
          If(idx.lessThan(veilActivePages), () => {
            veilPageOffRW.element(idx).assign(excl);
          });
          If(tid.equal(uint(VEIL_BLOCK - 1)), () => {
            blockTotalsRW.element(workgroupId.x).assign(shared.element(uint(VEIL_BLOCK - 1)));
          });
        }
        return undefined;
      })().compute(maxVeilBlocks * VEIL_BLOCK, [VEIL_BLOCK]) as unknown as THREE.ComputeNode;

      const blockScanPass = Fn(() => {
        const tid = localId.x.toVar();
        const carry = uint(0).toVar();
        const chunks = veilActiveBlocks
          .add(uint(VEIL_BLOCK - 1))
          .div(uint(VEIL_BLOCK))
          .toVar();
        if (useSubgroupScan) {
          const sgSums = workgroupArray("uint", VEIL_BLOCK + 1);
          Loop(
            { start: uint(0), end: chunks, type: "uint", condition: "<" },
            ({ i: c }: { i: N }) => {
              const bIdx = c.mul(uint(VEIL_BLOCK)).add(tid).toVar();
              const val = uint(0).toVar();
              If(bIdx.lessThan(veilActiveBlocks), () => {
                val.assign(blockTotalsRO.element(bIdx));
              });
              const sgExcl = subgroupExclusiveAdd(val).toVar();
              const sgSum = subgroupAdd(val).toVar();
              If(invocationSubgroupIndex.equal(uint(0)), () => {
                sgSums.element(subgroupIndex).assign(sgSum);
              });
              workgroupBarrier();
              If(tid.equal(uint(0)), () => {
                const acc = uint(0).toVar();
                Loop(
                  { name: "sg", start: uint(0), end: numSubgroups, type: "uint", condition: "<" },
                  ({ sg }: { sg: N }) => {
                    const s = sgSums.element(sg).toVar();
                    sgSums.element(sg).assign(acc);
                    acc.addAssign(s);
                  },
                );
                sgSums.element(uint(VEIL_BLOCK)).assign(acc);
              });
              workgroupBarrier();
              If(bIdx.lessThan(veilActiveBlocks), () => {
                blockOffsetsRW
                  .element(bIdx)
                  .assign(sgExcl.add(sgSums.element(subgroupIndex)).add(carry));
              });
              const chunkSum = sgSums.element(uint(VEIL_BLOCK)).toVar();
              workgroupBarrier();
              carry.assign(carry.add(chunkSum));
            },
          );
        } else {
          const shared = workgroupArray("uint", VEIL_BLOCK);
          Loop(
            { start: uint(0), end: chunks, type: "uint", condition: "<" },
            ({ i: c }: { i: N }) => {
              const bIdx = c.mul(uint(VEIL_BLOCK)).add(tid).toVar();
              const val = uint(0).toVar();
              If(bIdx.lessThan(veilActiveBlocks), () => {
                val.assign(blockTotalsRO.element(bIdx));
              });
              shared.element(tid).assign(val);
              workgroupBarrier();
              for (let step = 1; step < VEIL_BLOCK; step <<= 1) {
                const add = uint(0).toVar();
                If(tid.greaterThanEqual(uint(step)), () => {
                  add.assign(shared.element(tid.sub(uint(step))));
                });
                workgroupBarrier();
                shared.element(tid).addAssign(add);
                workgroupBarrier();
              }
              const excl = shared.element(tid).sub(val).add(carry);
              If(bIdx.lessThan(veilActiveBlocks), () => {
                blockOffsetsRW.element(bIdx).assign(excl);
              });
              const chunkSum = shared.element(uint(VEIL_BLOCK - 1)).toVar();
              workgroupBarrier();
              carry.assign(carry.add(chunkSum));
            },
          );
        }
        If(tid.equal(uint(0)), () => {
          drawsPlain.element(uint(11)).assign(carry);
        });
        return undefined;
      })().compute(VEIL_BLOCK, [VEIL_BLOCK]) as unknown as THREE.ComputeNode;

      const scatterPass = Fn(() => {
        const idx = workgroupId.x.mul(uint(128)).add(localId.x).toVar();
        If(idx.lessThan(veilActivePages), () => {
          const m = veilMasksRO.element(idx).toVar();
          If(m.notEqual(uint(0)), () => {
            const base = blockOffsetsRO
              .element(idx.shiftRight(uint(8)))
              .add(veilPageOffRO.element(idx))
              .toVar();
            const strand = idx.div(pageCount).mul(veilStep);
            const pageBase = strand
              .mul(each)
              .add(idx.mod(pageCount).mul(uint(32)))
              .toVar();
            const total = countOneBits(m).toVar();
            Loop(
              { start: uint(0), end: total, type: "uint", condition: "<" },
              ({ i: k }: { i: N }) => {
                const bit = countTrailingZeros(m).toVar();
                veilListRW.element(base.add(k)).assign(pageBase.add(bit));
                m.assign(m.bitAnd(m.sub(uint(1))));
              },
            );
          });
        });
        return undefined;
      })().compute(Math.max(1, maxVeilPages), [128]) as unknown as THREE.ComputeNode;

      this.veilBlockCountPass = blockCountPass;
      this.veilScatterPass = scatterPass;
      this.passes = [this.pass, blockCountPass, blockScanPass, scatterPass];
    } else {
      this.veilActivePages = null;
      this.veilActiveBlocks = null;
      this.veilBlockCountPass = null;
      this.veilScatterPass = null;
      this.passes = [this.pass];
    }
  }

  /** Reintroduced strands may have marks from an earlier close-up. They
   * were absent from the last draw and must enter through the late pass. */
  limit(count: number): void {
    this.retained.value = Number(this.pass.count) / this.pages;
    this.pass.count = count * this.pages;
    if (
      this.veilStride > 0 &&
      this.veilActivePages &&
      this.veilActiveBlocks &&
      this.veilBlockCountPass &&
      this.veilScatterPass
    ) {
      const vp = Math.ceil(count / this.veilStride) * this.pages;
      const blocks = Math.ceil(vp / VEIL_BLOCK);
      this.veilActivePages.value = vp;
      this.veilActiveBlocks.value = blocks;
      this.veilBlockCountPass.count = Math.max(VEIL_BLOCK, blocks * VEIL_BLOCK);
      this.veilScatterPass.count = Math.max(1, vp);
    }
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
    for (const p of this.passes) p.dispose();
    this.early.dispose();
    this.late.dispose();
    this.veil?.dispose();
    for (const one of this.held) one.dispose();
  }
}
