import * as THREE from "three/webgpu";
import { CONTACT_EPSILON, STERNAL_HALF } from "../body/anatomy.ts";
import type { BodyModel } from "../body/model.ts";
import type { Work } from "../body/work.ts";
import { areolaPucker3D, isBreastAreolaL5, isBreastAreolaL6, montgomeryField } from "./areola.ts";
import { blank } from "./blank.ts";
import { expressionHeight, type FacialForm, facialHeight, facialLevel } from "./facial.ts";
import { garment } from "./garment.ts";
import {
  floorLandmarks,
  gluteRelief,
  perinealChart,
  perinealRelief,
  placePerineum,
  VERGE_Z,
} from "./glutes.ts";
import { mottled, specked } from "./mottle.ts";
import { type N, projectNematicTensor, tangentBasis, tsl, type Uniform } from "./nodes.ts";
import {
  applyLevel3,
  composeLevels,
  type Level,
  subdivide,
  subdivideRegion,
  triangles,
  type VertexRings,
  vertexRingsWork,
} from "./subdivide.ts";
import { joinVulva, type VulvaBed } from "./vulva.ts";

const {
  abs,
  dot,
  exp,
  float,
  Fn,
  If,
  instanceIndex,
  Loop,
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  sin,
  smoothstep,
  sqrt,
  storage,
  uint,
  uintBitsToFloat,
  uniform,
  uniformArray,
  vec3,
  vec4,
} = tsl;

const SURFACE_WG: [number] = [128];
const SURFACE_KERNEL: [number, number, number] = [128, 1, 1];
const buffer = (count: number) => new THREE.StorageBufferAttribute(new Float32Array(4 * count), 4);
const four = (attribute: THREE.StorageBufferAttribute): N => storage(attribute, "vec4");

/** 19-bit parent index + 13-bit exact float32 weight LUT index packed into one uint32 pair. */
const PACKED_INDEX_BITS = 19;
const PACKED_INDEX_MASK = (1 << PACKED_INDEX_BITS) - 1;
const PACKED_MAX_WEIGHTS = 1 << (32 - PACKED_INDEX_BITS);

interface Matrix {
  count: number;
  offset: N;
  pairs: N;
  /** Exact float32 weight dictionary packed as vec4 uniform array (null when uncompressed uvec2). */
  weights: N | null;
  buffers: readonly THREE.StorageBufferAttribute[];
}

/** Mesh refinement tier: 0 = full L6 (2.52M verts), 1 = conforming L3 (1.20M verts), 2 = conforming L2 (508k verts). */
export type MeshTier = 0 | 1 | 2;

/** Number of anatomical frustum bands (0..14); band 15 is reserved for always-active L0..L2 vertices. */
export const SKIN_BAND_COUNT = 15;

/** Maps a canonical template rest coordinate `(x, y, z)` to one of 15 tight anatomical bands for close-up frustum culling. */
export function bandOfRest(x: number, y: number, z: number): number {
  const ax = Math.abs(x);
  if (y > 1.45) return 0; // head
  if (y > 1.34) return 1; // neck + clavicles / upper shoulders
  if (ax > 0.42 && y > 0.68) return 10; // distal forearms & hands (0 L6 verts)
  if (x > 0.21 && y > 0.68) return 9; // left upper arm
  if (x < -0.21 && y > 0.68) return 11; // right upper arm
  if (y > 1.295) return 2; // sub-clavicular collar
  if (y > 1.252) return 3; // upper chest strip
  if (y > 1.208) return 4; // mid-upper chest strip
  if (y > 1.15 && z <= 0.045) return 12; // posterior/posterolateral upper back (isolated from breasts & band 6)
  if (z > 0.068 && ax < 0.175 && y > 1.12 && y <= 1.192) return 5; // core front breasts / L5-L6 areolas
  if (y > 1.12) return 14; // thin chest seam buffer (strictly below face frustum at all z)
  if (y > 0.95) return 6; // lower chest / IMF / mid torso
  if (y > 0.81) return 7; // upper pelvis / upper buttocks
  if (y > 0.65) return 8; // lower pelvis / lower buttocks
  return 13; // legs
}

/**
 * Spatial vertex ordering for L3 (`[mediumCount..midCount)`) and L4..L6 (`[midCount..finalCount)`):
 * places head, neck, clavicles, collar, upper arms, upper-mid chest, upper back and the thin seam
 * buffer in a tight contiguous prefix ahead of core front breasts (band 5), lower torso, pelvis and
 * legs so face close-ups exclude >300k off-screen breast and torso L6 vertices.
 */
const BAND_VERT_ORDER = [0, 1, 2, 3, 9, 11, 4, 12, 14, 10, 5, 6, 7, 8, 13, 15] as const;

/** Contiguous triangle range, L3/L4-L6 vertex ranges, and 1-ring band adjacency for one anatomical band in `fineIndex`. */
interface SkinBand {
  readonly start: number;
  readonly count: number;
  readonly l3Start: number;
  readonly l3End: number;
  readonly l6Start: number;
  readonly l6End: number;
  /** Bitmask of bands sharing vertices with this band (always includes self and bit 15). */
  readonly adjMask: number;
}

/**
 * Packed sparse subdivision level stored directly in GPU layout (optional 4-bit band tags).
 * When `weightLut !== null`, each entry in `pairs` packs `(index | (lutIdx << 19))` into a
 * single uint32 (halving memory and bandwidth with bit-exact float32 weights); otherwise
 * `pairs` stores interleaved `(index, floatBitsToUint(weight))` uvec2 entries.
 */
export interface PackedLevel {
  readonly count: number;
  readonly offset: Uint32Array<ArrayBuffer>;
  readonly pairs: Uint32Array<ArrayBuffer>;
  readonly weightLut: Float32Array<ArrayBuffer> | null;
}

/** Unpacks one `(index, weight)` entry of a `PackedLevel` on the CPU (used by topology tests). */
export function unpackLevelPair(
  level: PackedLevel,
  i: number,
): readonly [index: number, weight: number] {
  if (level.weightLut !== null) {
    const raw = level.pairs[i]!;
    return [raw & PACKED_INDEX_MASK, level.weightLut[raw >>> PACKED_INDEX_BITS]!];
  }
  const bits = level.pairs;
  const f32 = new Float32Array(bits.buffer, bits.byteOffset + 4 * (2 * i + 1), 1);
  return [bits[2 * i]!, f32[0]!];
}

/**
 * Packs a sparse subdivision level into `(offset, pairs, weightLut)` with exact 32-bit
 * dictionary compression when parent indices fit in 19 bits and unique float32 weights fit
 * in 13 bits (halving matrix VRAM and bandwidth with zero storage-binding increase).
 * Exact identity rows (`index[s] === v && weight[s] === 1`) are encoded as empty ranges (`start === end`).
 * When `vertBand` is supplied, bits 28..31 of `offset[v]` carry the 4-bit band ID.
 */
function* packLevelWork(level: Level, vertBand?: Uint8Array): Work<PackedLevel> {
  const { count, offset: rawOff, index, weight } = level;
  let packedNnz = 0;
  let maxIdx = 0;
  const weightBits = new Uint32Array(weight.buffer, weight.byteOffset, weight.length);
  const lutMap = new Map<number, number>();
  const lutVals: number[] = [];
  let canCompress = true;

  for (let v = 0; v < count; v++) {
    if (v > 0 && v % 96000 === 0) yield;
    const s = rawOff[v]!;
    const e = rawOff[v + 1]!;
    if (e === s + 1 && index[s] === v && weight[s] === 1) continue;
    packedNnz += e - s;
    for (let i = s; i < e; i++) {
      const idx = index[i]!;
      if (idx > maxIdx) maxIdx = idx;
      if (canCompress) {
        const wb = weightBits[i]!;
        if (!lutMap.has(wb)) {
          if (lutVals.length >= PACKED_MAX_WEIGHTS) canCompress = false;
          else {
            lutMap.set(wb, lutVals.length);
            lutVals.push(weight[i]!);
          }
        }
      }
    }
  }
  if (maxIdx > PACKED_INDEX_MASK) canCompress = false;
  yield;

  const offset = new Uint32Array(count + 1);
  if (canCompress) {
    const pairs = new Uint32Array(packedNnz);
    const weightLut = new Float32Array(lutVals);
    let out = 0;
    for (let v = 0; v < count; v++) {
      if (v > 0 && v % 64000 === 0) yield;
      const tag = vertBand !== undefined ? (vertBand[v]! & 15) << 28 : 0;
      offset[v] = (out | tag) >>> 0;
      const s = rawOff[v]!;
      const e = rawOff[v + 1]!;
      if (e === s + 1 && index[s] === v && weight[s] === 1) continue;
      for (let i = s; i < e; i++) {
        const wIdx = lutMap.get(weightBits[i]!)!;
        pairs[out++] = (index[i]! | (wIdx << PACKED_INDEX_BITS)) >>> 0;
      }
    }
    offset[count] = out;
    return { count, offset, pairs, weightLut };
  }

  const pairs = new Uint32Array(2 * packedNnz);
  let out = 0;
  for (let v = 0; v < count; v++) {
    if (v > 0 && v % 64000 === 0) yield;
    const tag = vertBand !== undefined ? (vertBand[v]! & 15) << 28 : 0;
    offset[v] = (out | tag) >>> 0;
    const s = rawOff[v]!;
    const e = rawOff[v + 1]!;
    if (e === s + 1 && index[s] === v && weight[s] === 1) continue;
    for (let i = s; i < e; i++) {
      const p2 = 2 * out++;
      pairs[p2] = index[i]!;
      pairs[p2 + 1] = weightBits[i]!;
    }
  }
  offset[count] = out;
  return { count, offset, pairs, weightLut: null };
}

/** Wraps a pre-packed CPU level directly into GPU storage buffers without copying. */
function wrapMatrix(packed: PackedLevel): Matrix {
  const offsetAttr = new THREE.StorageBufferAttribute(packed.offset, 1);
  if (packed.weightLut !== null) {
    const pairsAttr = new THREE.StorageBufferAttribute(packed.pairs, 1);
    const vecCount = Math.max(1, Math.ceil(packed.weightLut.length / 4));
    const vecs = Array.from({ length: vecCount }, (_, i) => {
      const b = 4 * i;
      return new THREE.Vector4(
        packed.weightLut![b] ?? 0,
        packed.weightLut![b + 1] ?? 0,
        packed.weightLut![b + 2] ?? 0,
        packed.weightLut![b + 3] ?? 0,
      );
    });
    return {
      count: packed.count,
      offset: storage(offsetAttr, "uint").toReadOnly(),
      pairs: storage(pairsAttr, "uint").toReadOnly(),
      weights: uniformArray(vecs, "vec4"),
      buffers: [offsetAttr, pairsAttr],
    };
  }
  const pairsAttr = new THREE.StorageBufferAttribute(packed.pairs, 2);
  return {
    count: packed.count,
    offset: storage(offsetAttr, "uint").toReadOnly(),
    pairs: storage(pairsAttr, "uvec2").toReadOnly(),
    weights: null,
    buffers: [offsetAttr, pairsAttr],
  };
}

/** Decodes one `(index, weight)` pair from a `Matrix` in TSL. */
function readPair(by: Matrix, i: N): { u: N; w: N } {
  if (by.weights !== null) {
    const raw = by.pairs.element(i).toVar();
    const u = raw.bitAnd(uint(PACKED_INDEX_MASK));
    const wi = raw.shiftRight(uint(PACKED_INDEX_BITS)).toVar();
    const w = by.weights
      .element(wi.shiftRight(uint(2)))
      .element(wi.bitAnd(uint(3)))
      .toVar();
    return { u, w };
  }
  const pair = by.pairs.element(i).toVar();
  return { u: pair.x, w: uintBitsToFloat(pair.y).toVar() };
}

/** Low bits of a packed row offset; the high ones carry flags. */
export const OFFSET_MASK = 0x0fffffff;

/** Maps a compact dispatch thread index across `[0..mediumCount) U [l3Start..l3Start+l3Count) U [l6Start..l6End)`. */
function mapActiveVertex(tid: N, mediumCount: number, range: N): N {
  const medEnd = uint(mediumCount);
  const l3End = medEnd.add(uint(range.y));
  return tid
    .lessThan(medEnd)
    .select(
      tid,
      tid
        .lessThan(l3End)
        .select(uint(range.x).add(tid.sub(medEnd)), uint(range.z).add(tid.sub(l3End))),
    )
    .toVar();
}

/** Multiplies a single vec4 buffer by a level's packed matrix: one step of refinement. */
function refine(
  by: Matrix,
  from: THREE.StorageBufferAttribute,
  to: THREE.StorageBufferAttribute,
  bandMask?: N,
  casterCount = 0,
  fineRange?: N,
): N {
  const source = four(from).toReadOnly();
  const target = four(to);
  const body = Fn(() => {
    const exec = (v: N) => {
      const rawStart = by.offset.element(v).toVar();
      const run = () => {
        const start = rawStart.bitAnd(uint(OFFSET_MASK)).toVar();
        const end = by.offset.element(v.add(1)).bitAnd(uint(OFFSET_MASK)).toVar();
        const sum = vec4(0).toVar();
        If(start.equal(end), () => {
          sum.assign(source.element(v));
        }).Else(() => {
          Loop({ start, end, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
            const { u, w } = readPair(by, i);
            sum.addAssign(source.element(u).mul(w));
          });
        });
        target.element(v).assign(sum);
      };
      if (bandMask) {
        const band = rawStart.shiftRight(uint(28));
        If(bandMask.bitAnd(uint(1).shiftLeft(band)).notEqual(uint(0)), run).Else(() => {
          if (casterCount > 0) {
            // Off-screen L0..L2 vertices only feed shadow casters: copy L2 directly without L3..L6 smoothing.
            If(v.lessThan(uint(casterCount)), () => {
              target.element(v).assign(source.element(v));
            });
          }
        });
      } else run();
    };
    if (fineRange) {
      If(instanceIndex.lessThan(uint(fineRange.w)), () => {
        exec(mapActiveVertex(instanceIndex, casterCount, fineRange));
      });
    } else exec(instanceIndex);
    return undefined;
  })();
  if (fineRange) {
    const node = body.computeKernel(SURFACE_KERNEL) as unknown as THREE.ComputeNode;
    node.dispatchSize = [Math.ceil(by.count / 128), 1, 1];
    return node as unknown as N;
  }
  return body.compute(by.count, SURFACE_WG);
}

/** Refines three vec4 buffers simultaneously while reading the sparse matrix once (8 storage buffers). */
function refine3(
  by: Matrix,
  fromA: THREE.StorageBufferAttribute,
  fromB: THREE.StorageBufferAttribute,
  fromC: THREE.StorageBufferAttribute,
  toA: THREE.StorageBufferAttribute,
  toB: THREE.StorageBufferAttribute,
  toC: THREE.StorageBufferAttribute,
): N {
  const srcA = four(fromA).toReadOnly();
  const srcB = four(fromB).toReadOnly();
  const srcC = four(fromC).toReadOnly();
  const dstA = four(toA);
  const dstB = four(toB);
  const dstC = four(toC);
  return Fn(() => {
    const start = by.offset.element(instanceIndex).bitAnd(uint(OFFSET_MASK)).toVar();
    const end = by.offset.element(instanceIndex.add(1)).bitAnd(uint(OFFSET_MASK)).toVar();
    const sumA = vec4(0).toVar();
    const sumB = vec4(0).toVar();
    const sumC = vec4(0).toVar();
    If(start.equal(end), () => {
      sumA.assign(srcA.element(instanceIndex));
      sumB.assign(srcB.element(instanceIndex));
      sumC.assign(srcC.element(instanceIndex));
    }).Else(() => {
      Loop({ start, end, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
        const { u, w } = readPair(by, i);
        sumA.addAssign(srcA.element(u).mul(w));
        sumB.addAssign(srcB.element(u).mul(w));
        sumC.addAssign(srcC.element(u).mul(w));
      });
    });
    dstA.element(instanceIndex).assign(sumA);
    dstB.element(instanceIndex).assign(sumB);
    dstC.element(instanceIndex).assign(sumC);
    return undefined;
  })().compute(by.count, SURFACE_WG);
}

/**
 * Final refinement step for bare skin: evaluates skin, strain and strainDir in one matrix pass,
 * writes the smooth skin position, and packs strain directly into `traits.w` with zero RMW read
 * of `traits.xyz` (exactly 8 storage buffers).
 */
function refine3AndPackStrain(
  by: Matrix,
  fromSkin: THREE.StorageBufferAttribute,
  fromStrain: THREE.StorageBufferAttribute,
  fromDir: THREE.StorageBufferAttribute,
  toSkin: THREE.StorageBufferAttribute,
  restNormal: THREE.StorageBufferAttribute,
  traits: THREE.StorageBufferAttribute,
  bandMask?: N,
  casterCount = 0,
  fineRange?: N,
): N {
  const srcSkin = four(fromSkin).toReadOnly();
  const srcStrain = four(fromStrain).toReadOnly();
  const srcDir = four(fromDir).toReadOnly();
  const dstSkin = four(toSkin);
  const restNormBuf = four(restNormal).toReadOnly();
  const traitsBuf = four(traits);
  const body = Fn(() => {
    const exec = (v: N) => {
      const rawStart = by.offset.element(v).toVar();
      const run = () => {
        const start = rawStart.bitAnd(uint(OFFSET_MASK)).toVar();
        const end = by.offset.element(v.add(1)).bitAnd(uint(OFFSET_MASK)).toVar();
        const skin = vec4(0).toVar();
        const sA = vec4(0).toVar();
        const sB = vec4(0).toVar();
        If(start.equal(end), () => {
          skin.assign(srcSkin.element(v));
          sA.assign(srcStrain.element(v));
          sB.assign(srcDir.element(v));
        }).Else(() => {
          Loop({ start, end, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
            const { u, w } = readPair(by, i);
            skin.addAssign(srcSkin.element(u).mul(w));
            sA.addAssign(srcStrain.element(u).mul(w));
            sB.addAssign(srcDir.element(u).mul(w));
          });
        });
        dstSkin.element(v).assign(skin);
        const openByte = sB.w.clamp(0, 1).mul(255).add(0.5).toUint().toFloat();
        const strU = sA.x.clamp(0, 1).mul(63).add(0.5).toUint().toVar();
        const cmpQ = sA.y.clamp(0, 1).mul(63).add(0.5).toUint().toFloat();
        const angQ = float(0).toVar();
        // Skip rest tangent frame & atan projection only when the directional tensor itself is zero.
        If(
          sA.z
            .notEqual(0)
            .or(sA.w.notEqual(0))
            .or(sB.x.notEqual(0))
            .or(sB.y.notEqual(0))
            .or(sB.z.notEqual(0)),
          () => {
            const nRest = normalize(restNormBuf.element(v).xyz).toVar();
            const { tU, tV } = tangentBasis(nRest);
            const ang = projectNematicTensor(vec3(sA.z, sA.w, 0), sB.xyz, tU, tV);
            angQ.assign(ang.div(Math.PI).mul(16).add(0.5).toUint().mod(16).toFloat());
          },
        );
        traitsBuf
          .element(v)
          .w.assign(
            openByte.add(strU.toFloat().mul(256)).add(cmpQ.mul(16384)).add(angQ.mul(1048576)),
          );
      };
      if (bandMask) {
        const band = rawStart.shiftRight(uint(28));
        If(bandMask.bitAnd(uint(1).shiftLeft(band)).notEqual(uint(0)), run).Else(() => {
          if (casterCount > 0) {
            If(v.lessThan(uint(casterCount)), () => {
              dstSkin.element(v).assign(srcSkin.element(v));
            });
          }
        });
      } else run();
    };
    if (fineRange) {
      If(instanceIndex.lessThan(uint(fineRange.w)), () => {
        exec(mapActiveVertex(instanceIndex, casterCount, fineRange));
      });
    } else exec(instanceIndex);
    return undefined;
  })();
  if (fineRange) {
    const node = body.computeKernel(SURFACE_KERNEL) as unknown as THREE.ComputeNode;
    node.dispatchSize = [Math.ceil(by.count / 128), 1, 1];
    return node as unknown as N;
  }
  return body.compute(by.count, SURFACE_WG);
}

/**
 * Area-weighted smooth vertex normal from an ordered 1-ring of neighbours.
 * Uses exact unrolled closed-ring algebraic identities for valence 4 (1 cross, 0 loop) and
 * valence 8 (4 crosses, 0 loop; or 4-tap cardinal cross when `fastSmooth` is set for pre-emboss
 * displacement along smooth surfaces), covering >97% of all subdivided vertices without reading `P[v]`.
 */
function ringNormal(
  P: N,
  v: N,
  pvOpt: N | undefined,
  ringOffset: N,
  ringVert: N,
  baseOffset?: N,
  fastSmooth = false,
): N {
  const at = (u: N) => (baseOffset ? u.add(baseOffset) : u);
  const start = ringOffset.element(v).bitAnd(uint(OFFSET_MASK)).toVar();
  const end = ringOffset.element(v.add(1)).bitAnd(uint(OFFSET_MASK)).toVar();
  const deg = end.sub(start).toVar();
  const sum = vec3(0).toVar();
  If(deg.greaterThan(uint(1)), () => {
    const raw0 = ringVert.element(start).toVar();
    const closed = raw0.bitAnd(uint(0x80000000)).equal(uint(0));
    const u0 = raw0.bitAnd(uint(0x7fffffff)).toVar();
    If(closed.and(deg.equal(uint(4))), () => {
      // Exact identity: sum_{k=0..3} (v_k - p) x (v_{k+1} - p) === (v2 - v0) x (v3 - v1).
      const v0 = P.element(at(u0)).xyz;
      const v1 = P.element(at(ringVert.element(start.add(uint(1))))).xyz;
      const v2 = P.element(at(ringVert.element(start.add(uint(2))))).xyz;
      const v3 = P.element(at(ringVert.element(start.add(uint(3))))).xyz;
      sum.assign(v2.sub(v0).cross(v3.sub(v1)));
    }).Else(() => {
      If(closed.and(deg.equal(uint(8))), () => {
        const v0 = P.element(at(u0)).xyz.toVar();
        if (fastSmooth) {
          // Smooth subdivided quad-grid 8-ring: cardinal opposite chords (4 reads, 1 cross).
          const v2 = P.element(at(ringVert.element(start.add(uint(2))))).xyz;
          const v4 = P.element(at(ringVert.element(start.add(uint(4))))).xyz;
          const v6 = P.element(at(ringVert.element(start.add(uint(6))))).xyz;
          sum.assign(v4.sub(v0).cross(v6.sub(v2)));
        } else {
          // Exact 8-ring identity shifted to v0 (4 crosses instead of 8, bit-exact with full fan).
          const d1 = P.element(at(ringVert.element(start.add(uint(1))))).xyz.sub(v0);
          const d2 = P.element(at(ringVert.element(start.add(uint(2)))))
            .xyz.sub(v0)
            .toVar();
          const d3 = P.element(at(ringVert.element(start.add(uint(3))))).xyz.sub(v0);
          const d4 = P.element(at(ringVert.element(start.add(uint(4)))))
            .xyz.sub(v0)
            .toVar();
          const d5 = P.element(at(ringVert.element(start.add(uint(5))))).xyz.sub(v0);
          const d6 = P.element(at(ringVert.element(start.add(uint(6)))))
            .xyz.sub(v0)
            .toVar();
          const d7 = P.element(at(ringVert.element(start.add(uint(7))))).xyz.sub(v0);
          sum.assign(
            d1
              .cross(d2)
              .add(d3.cross(d4.sub(d2)))
              .add(d5.cross(d6.sub(d4)))
              .sub(d7.cross(d6)),
          );
        }
      }).Else(() => {
        const pv = pvOpt ?? P.element(at(v)).xyz.toVar();
        const first = P.element(at(u0)).xyz.sub(pv).toVar();
        const prev = first.toVar();
        Loop({ start: start.add(1), end, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
          const curr = P.element(at(ringVert.element(i)))
            .xyz.sub(pv)
            .toVar();
          sum.addAssign(prev.cross(curr));
          prev.assign(curr);
        });
        If(closed, () => {
          sum.addAssign(prev.cross(first));
        });
      });
    });
  });
  return normalize(sum.add(vec3(0, 1e-12, 0)));
}

/** True when every fine 1-ring neighbour of `v` belongs to an active band in `bandMask`. */
function ringComplete(v: N, ringOffset: N, ringVert: N, bandMask: N): N {
  const start = ringOffset.element(v).bitAnd(uint(OFFSET_MASK)).toVar();
  const end = ringOffset.element(v.add(1)).bitAnd(uint(OFFSET_MASK)).toVar();
  const nbMask = uint(0).toVar();
  Loop({ start, end, type: "uint", condition: "<" }, ({ i }: { i: N }) => {
    const u = ringVert.element(i).bitAnd(uint(0x7fffffff));
    const nb = ringOffset.element(u).shiftRight(uint(28));
    nbMask.assign(nbMask.bitOr(uint(1).shiftLeft(nb)));
  });
  return nbMask.bitAnd(bandMask).equal(nbMask);
}

function mesh(
  position: THREE.BufferAttribute,
  indices: THREE.BufferAttribute | Uint32Array,
  drawStart = 0,
  drawCount?: number,
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setIndex(
    indices instanceof THREE.BufferAttribute ? indices : new THREE.BufferAttribute(indices, 1),
  );
  if (drawCount !== undefined) geometry.setDrawRange(drawStart, drawCount);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 3);
  return geometry;
}

/** Pure CPU Catmull-Clark topology pre-packed for direct GPU upload, reusable across Studio instances. */
export interface MeshTopology {
  readonly baseCount: number;
  readonly levels: readonly PackedLevel[];
  readonly finalCount: number;
  /** Fine 1-rings with per-vertex 4-bit band IDs already packed into bits 28..31 of `offset`. */
  readonly ring: VertexRings;
  /** Unified triangle indices `[fineIndex, midIndex, mediumIndex]` in one backing buffer. */
  readonly combinedTris: Uint32Array<ArrayBuffer>;
  /** Zero-copy view of the fine L6 triangle indices inside `combinedTris`. */
  readonly fineIndex: Uint32Array<ArrayBuffer>;
  readonly coarseIndex: Uint32Array<ArrayBuffer>;
  /** Conforming mid-resolution L3 mesh (`1.20M` verts, `2.41M` tris) for full-body views. */
  readonly midCount: number;
  readonly midLevel: PackedLevel | null;
  readonly midIndex: Uint32Array<ArrayBuffer> | null;
  readonly midRing: VertexRings | null;
  /** Conforming uniform L2 mesh (`508k` verts, `1.02M` tris) for far ensemble views & fallback. */
  readonly mediumCount: number;
  /** Zero-copy view of the L2 medium triangle indices inside `combinedTris`, or null without template. */
  readonly mediumIndex: Uint32Array<ArrayBuffer> | null;
  readonly mediumRing: VertexRings | null;
  /** 15 anatomical frustum bands partitioning `fineIndex` contiguously. */
  readonly bands: readonly SkinBand[] | null;
}
/** The same with what is painted on the template. */
export interface WeaveTopology extends MeshTopology {
  readonly rest: Float32Array<ArrayBuffer>;
  readonly paint: Float32Array<ArrayBuffer>;
  readonly finger: Float32Array<ArrayBuffer>;
}

/**
 * Keep the anatomical minimum level, then refine curved patches elsewhere.
 * The first corner of every child is its parent's updated vertex. Its last
 * subdivision step along the surface normal estimates the remaining bend.
 * Ignore tangential redistribution, especially at irregular vertices.
 */
function* maskQuads(
  quads: Uint32Array,
  coords: Float32Array,
  previous: Float32Array,
  tolerance: number,
  pred: (x: number, y: number, z: number) => boolean,
): Work<Uint8Array> {
  const faces = quads.length / 4;
  const out = new Uint8Array(faces);
  for (let q = 0; q < faces; q++) {
    if (q % 24000 === 0) yield;
    const q4 = 4 * q;
    const a = 3 * quads[q4]!;
    const b = 3 * quads[q4 + 1]!;
    const c = 3 * quads[q4 + 2]!;
    const d = 3 * quads[q4 + 3]!;
    const cx = 0.25 * (coords[a]! + coords[b]! + coords[c]! + coords[d]!);
    const cy = 0.25 * (coords[a + 1]! + coords[b + 1]! + coords[c + 1]! + coords[d + 1]!);
    const cz = 0.25 * (coords[a + 2]! + coords[b + 2]! + coords[c + 2]! + coords[d + 2]!);
    if (pred(cx, cy, cz)) {
      out[q] = 1;
      continue;
    }
    const ux = coords[c]! - coords[a]!;
    const uy = coords[c + 1]! - coords[a + 1]!;
    const uz = coords[c + 2]! - coords[a + 2]!;
    const vx = coords[d]! - coords[b]!;
    const vy = coords[d + 1]! - coords[b + 1]!;
    const vz = coords[d + 2]! - coords[b + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const bend =
      nx * (previous[a]! - coords[a]!) +
      ny * (previous[a + 1]! - coords[a + 1]!) +
      nz * (previous[a + 2]! - coords[a + 2]!);
    if (bend * bend > tolerance ** 2 * (nx * nx + ny * ny + nz * nz)) out[q] = 1;
  }
  return out;
}

/**
 * Builds the static Catmull-Clark subdivision tables once per tab:
 * - Global L0 -> L1 -> L2 across the full body (~508k vertices).
 * - When `template` is provided, conforming regional Catmull-Clark steps (L3 through L6)
 *   refine facial features, breasts, sternum, buttocks, intergluteal cleft, infragluteal fold, and pelvic/vulvar
 *   anatomy up to 256x denser without T-junctions.
 */
export function* buildMeshTopology(
  quads: Uint32Array,
  count: number,
  template?: Float32Array,
): Work<MeshTopology> {
  const one = yield* subdivide(quads, count);
  const two = yield* subdivide(one.quads, one.count);
  yield;
  const levels: PackedLevel[] = [];
  let finalCount = two.count;
  let combinedTris: Uint32Array<ArrayBuffer>;
  let fineIndex: Uint32Array<ArrayBuffer>;
  let coarseIndex: Uint32Array<ArrayBuffer>;
  let midCount = 0;
  let midLevel: PackedLevel | null = null;
  let midIndex: Uint32Array<ArrayBuffer> | null = null;
  let midRing: VertexRings | null = null;
  let mediumCount = 0;
  let mediumIndex: Uint32Array<ArrayBuffer> | null = null;
  let mediumRing: VertexRings | null = null;
  let bands: SkinBand[] | null = null;
  let bandStarts: Uint32Array | null = null;
  let bandCounts: Uint32Array | null = null;
  let bandL3Starts: Uint32Array | null = null;
  let bandL3Ends: Uint32Array | null = null;
  let bandL6Starts: Uint32Array | null = null;
  let bandL6Ends: Uint32Array | null = null;
  let vertBand: Uint8Array<ArrayBuffer> | null = null;

  if (template !== undefined) {
    const t1 = applyLevel3(one, template);
    coarseIndex = shadowTriangles(one.quads, two.quads, t1);
    levels.push(yield* packLevelWork(one));
    yield;
    const t2 = applyLevel3(two, t1);
    mediumCount = two.count;
    const rawMedium = triangles(two.quads);
    levels.push(yield* packLevelWork(two));
    yield;

    // L2 -> L3: full trunk (including neck, clavicles, back, abdomen and navel halo),
    // limbs above ankles/wrists (leaving already-dense hands, feet and scalp at L2), plus face.
    const mask3 = yield* maskQuads(two.quads, t2, t1, 0.0001, (x, y, z) => {
      const ax = Math.abs(x);
      const trunk = y > 0.63 && y < 1.445 && ax < 0.225;
      const legs = y > 0.11 && y <= 0.66;
      const arms = y > 0.98 && ax >= 0.18 && ax < 0.49;
      return trunk || legs || arms || facialLevel(x, y, z) >= 3;
    });
    const three = yield* subdivideRegion(two.quads, two.count, mask3);
    const t3 = applyLevel3(three, t2);
    midCount = three.count;
    const rawMidQuads = triangles(three.quads);
    const rawMidLen = three.frozenTris.length + rawMidQuads.length;
    yield;

    // L3 -> L4 (16x L2 = 256x L0): full breasts + upper chest/anterior shoulder + sternum + IMF,
    // full buttocks + folds, full mons/groin/inguinal/vulva, navel bowl, and facial features.
    const mask4 = yield* maskQuads(three.quads, t3, t2, 0.00005, (x, y, z) => {
      const ax = Math.abs(x);
      // L4 covers the full sculpted upper chest/anterior shoulder/clavicle transition,
      // dual-plane breast slopes, full buttocks, full mons/inguinal V-crease, and navel.
      const chest = z > 0.01 && y > 1.065 && y < 1.4 && ax < 0.215;
      const butt = z < 0.0 && y > 0.67 && y < 0.99 && ax < 0.2;
      const groin = y > 0.705 && y < 0.92 && ax < 0.13 && z > -0.025;
      const navel = z > 0.08 && ax < 0.044 && Math.abs(y - 1.0165) < 0.044;
      return chest || butt || groin || navel || facialLevel(x, y, z) >= 4;
    });
    const four = yield* subdivideRegion(three.quads, three.count, mask4, three.interiorChild);
    const t4 = applyLevel3(four, t3);
    yield;

    // L4 -> L5 (64x L2 = 1024x L0): sub-half-mm precision in intergluteal cleft, perianal,
    // full mons/vulva/labia majora/inguinal zone, breast areolae & sternum/IMF.
    const mask5 = yield* maskQuads(four.quads, t4, t3, 0.000018, (x, y, z) => {
      const ax = Math.abs(x);
      const buttCleft = z < -0.015 && y > 0.715 && y < 0.96 && ax < 0.036;
      const groinCore = y > 0.725 && y < 0.872 && ax < 0.076 && z > -0.015;
      const sternumCore = z > 0.045 && y > 1.095 && y < 1.335 && ax < 0.033;
      // Follow the curved lower attachments without refining the entire trunk a fifth time.
      const gluteFold =
        z < -0.035 && ax < 0.132 && Math.abs(y - 0.75 - 2.3 * (ax - 0.052) ** 2) < 0.024;
      const breastFold =
        z > 0.06 && ax < 0.166 && Math.abs(y - 1.157 - 3.5 * (ax - 0.098) ** 2) < 0.023;
      const areolaCore = isBreastAreolaL5(x, y, z);
      return (
        buttCleft ||
        groinCore ||
        sternumCore ||
        gluteFold ||
        breastFold ||
        areolaCore ||
        facialLevel(x, y, z) >= 5
      );
    });
    const five = yield* subdivideRegion(four.quads, four.count, mask5, four.interiorChild);
    yield;

    // Double the linear sampling on both sides of each attachment.
    // Each child's first corner is an L4 vertex, so the mask needs no
    // extra full-resolution copy of the template.
    const mask6 = new Uint8Array(five.interiorChild.length);
    for (let q = 0; q < mask6.length; q++) {
      if (q % 24000 === 0) yield;
      const p = 3 * five.quads[4 * q]!;
      const x = Math.abs(t4[p]!),
        y = t4[p + 1]!,
        z = t4[p + 2]!;
      const sternum = x < 0.02 && z > 0.06 && y > 1.14 && y < 1.33;
      // Concentrate the finest samples on the rolled margin under the
      // pelvis. The broad cheeks use their existing L4 and L5 rings.
      const sacrum = x < 0.004 && z < -0.05 && y > 0.78 && y < 0.92;
      const verge = x < 0.007 && Math.abs(z - VERGE_Z) < 0.011 && y > 0.752 && y < 0.805;
      if (sternum || sacrum || verge || isBreastAreolaL6(x, y, z)) mask6[q] = 1;
    }
    const six = yield* subdivideRegion(five.quads, five.count, mask6, five.interiorChild);
    // Collapse regional levels L3..L6 into one L2 -> Final sparse operator so GPU refinement
    // reads from the L2 cache-resident buffer in a single pass with zero intermediate L3/L4 writes.
    const l34 = yield* composeLevels(three, four);
    const l56 = yield* composeLevels(five, six);
    const l3456 = yield* composeLevels(l34, l56);
    finalCount = six.count;
    const parts = [
      three.frozenTris,
      four.frozenTris,
      five.frozenTris,
      six.frozenTris,
      triangles(six.quads),
    ];
    const fineLen = parts.reduce((sum, part) => sum + part.length, 0);
    const rawFine = new Uint32Array(fineLen);
    let off = 0;
    for (const part of parts) {
      rawFine.set(part, off);
      off += part.length;
    }
    yield;

    // Partition `fineIndex` into 15 contiguous anatomical frustum bands using L4 positions
    // (1-hop parent lookup for L5/L6 vertices within <0.5 mm).
    const triCount = fineLen / 3;
    const triBand = new Uint8Array(triCount);
    bandCounts = new Uint32Array(SKIN_BAND_COUNT);
    const t4Count = four.count;
    const fiveCount = five.count;
    const l4Of = (v: number): number => {
      let u = v;
      if (u >= fiveCount) u = six.index[six.offset[u]!]!;
      if (u >= t4Count) u = five.index[five.offset[u]!]!;
      return u;
    };
    for (let t = 0; t < triCount; t++) {
      if (t % 96000 === 0) yield;
      const t3 = 3 * t;
      const p0 = 3 * l4Of(rawFine[t3]!);
      const p1 = 3 * l4Of(rawFine[t3 + 1]!);
      const p2 = 3 * l4Of(rawFine[t3 + 2]!);
      const cx = (t4[p0]! + t4[p1]! + t4[p2]!) * (1 / 3);
      const cy = (t4[p0 + 1]! + t4[p1 + 1]! + t4[p2 + 1]!) * (1 / 3);
      const cz = (t4[p0 + 2]! + t4[p1 + 2]! + t4[p2 + 2]!) * (1 / 3);
      const b = bandOfRest(cx, cy, cz);
      triBand[t] = b;
      bandCounts[b]!++;
    }
    bandStarts = new Uint32Array(SKIN_BAND_COUNT);
    let cursor = 0;
    for (let b = 0; b < SKIN_BAND_COUNT; b++) {
      bandStarts[b] = cursor;
      cursor += bandCounts[b]!;
    }
    const write = bandStarts.slice();
    // Single backing buffer for `[fineIndex, midIndex, mediumIndex]` shared directly as INDEX | STORAGE.
    combinedTris = new Uint32Array(fineLen + rawMidLen + rawMedium.length);
    fineIndex = combinedTris.subarray(0, fineLen);
    midIndex = combinedTris.subarray(fineLen, fineLen + rawMidLen);
    midIndex.set(three.frozenTris, 0);
    midIndex.set(rawMidQuads, three.frozenTris.length);
    mediumIndex = combinedTris.subarray(fineLen + rawMidLen);
    mediumIndex.set(rawMedium);
    // Assign every vertex (including L0..L3) its true anatomical band 0..14 so off-screen
    // vertices skip expensive emboss/normal work and only copy positions for shadows.
    const rawVertBand = new Uint8Array(finalCount);
    rawVertBand.fill(15);
    for (let t = 0; t < triCount; t++) {
      if (t % 96000 === 0) yield;
      const b = triBand[t]!;
      const dst3 = 3 * write[b]!++;
      const src3 = 3 * t;
      const i0 = rawFine[src3]!;
      const i1 = rawFine[src3 + 1]!;
      const i2 = rawFine[src3 + 2]!;
      fineIndex[dst3] = i0;
      fineIndex[dst3 + 1] = i1;
      fineIndex[dst3 + 2] = i2;
      if (rawVertBand[i0] === 15) rawVertBand[i0] = b;
      if (rawVertBand[i1] === 15) rawVertBand[i1] = b;
      if (rawVertBand[i2] === 15) rawVertBand[i2] = b;
    }

    // Reorder both L3 (`[mediumCount..midCount)`) and L4..L6 (`[midCount..finalCount)`) contiguously
    // in `BAND_VERT_ORDER` while keeping L0..L2 (`[0..mediumCount)`) fixed so close-up dispatches
    // cover only active bands with 3x fewer workgroups and high spatial cache locality.
    const l3Counts = new Uint32Array(16);
    for (let v = mediumCount; v < midCount; v++) l3Counts[rawVertBand[v]!]!++;
    const l3Write = new Uint32Array(16);
    bandL3Starts = new Uint32Array(SKIN_BAND_COUNT);
    bandL3Ends = new Uint32Array(SKIN_BAND_COUNT);
    let vCur = mediumCount;
    for (const b of BAND_VERT_ORDER) {
      l3Write[b] = vCur;
      if (b < SKIN_BAND_COUNT) bandL3Starts[b] = vCur;
      vCur += l3Counts[b]!;
      if (b < SKIN_BAND_COUNT) bandL3Ends[b] = vCur;
    }

    const l6Counts = new Uint32Array(16);
    for (let v = midCount; v < finalCount; v++) l6Counts[rawVertBand[v]!]!++;
    const l6Write = new Uint32Array(16);
    bandL6Starts = new Uint32Array(SKIN_BAND_COUNT);
    bandL6Ends = new Uint32Array(SKIN_BAND_COUNT);
    vCur = midCount;
    for (const b of BAND_VERT_ORDER) {
      l6Write[b] = vCur;
      if (b < SKIN_BAND_COUNT) bandL6Starts[b] = vCur;
      vCur += l6Counts[b]!;
      if (b < SKIN_BAND_COUNT) bandL6Ends[b] = vCur;
    }

    const oldToNew = new Uint32Array(finalCount);
    const newToOld = new Uint32Array(finalCount);
    for (let v = 0; v < mediumCount; v++) {
      oldToNew[v] = v;
      newToOld[v] = v;
    }
    for (let v = mediumCount; v < midCount; v++) {
      const nv = l3Write[rawVertBand[v]!]!++;
      oldToNew[v] = nv;
      newToOld[nv] = v;
    }
    for (let v = midCount; v < finalCount; v++) {
      const nv = l6Write[rawVertBand[v]!]!++;
      oldToNew[v] = nv;
      newToOld[nv] = v;
    }
    yield;
    for (let i = 0; i < fineLen; i++) {
      if (i > 0 && i % 288000 === 0) yield;
      fineIndex[i] = oldToNew[fineIndex[i]!]!;
    }
    for (let i = 0; i < rawMidLen; i++) {
      if (i > 0 && i % 288000 === 0) yield;
      midIndex[i] = oldToNew[midIndex[i]!]!;
    }
    vertBand = new Uint8Array(finalCount);
    for (let v = 0; v < finalCount; v++) vertBand[v] = rawVertBand[newToOld[v]!]!;

    const permuteLevel = function* (src: Level): Work<Level> {
      const count = src.count;
      const permOff = new Uint32Array(count + 1);
      let totalNnz = 0;
      for (let nv = 0; nv < count; nv++) {
        const ov = newToOld[nv]!;
        permOff[nv] = totalNnz;
        totalNnz += src.offset[ov + 1]! - src.offset[ov]!;
      }
      permOff[count] = totalNnz;
      const permIdx = new Uint32Array(totalNnz);
      const permWt = new Float32Array(totalNnz);
      for (let nv = 0; nv < count; nv++) {
        if (nv > 0 && nv % 96000 === 0) yield;
        const ov = newToOld[nv]!;
        const os = src.offset[ov]!;
        const oe = src.offset[ov + 1]!;
        const dst = permOff[nv]!;
        for (let k = 0; k < oe - os; k++) {
          permIdx[dst + k] = src.index[os + k]!;
          permWt[dst + k] = src.weight[os + k]!;
        }
      }
      return { count, offset: permOff, index: permIdx, weight: permWt, quads: src.quads };
    };
    const permL3456 = yield* permuteLevel(l3456);
    levels.push(yield* packLevelWork(permL3456, vertBand));
    yield;
    const permThree = yield* permuteLevel(three);
    midLevel = yield* packLevelWork(permThree);
    yield;
    midRing = yield* vertexRingsWork(midIndex, midCount);
    yield;
    mediumRing = yield* vertexRingsWork(mediumIndex, mediumCount);
  } else {
    levels.push(yield* packLevelWork(one));
    levels.push(yield* packLevelWork(two));
    combinedTris = triangles(two.quads);
    fineIndex = combinedTris;
    coarseIndex = triangles(quads);
  }

  yield;
  const ring = yield* vertexRingsWork(fineIndex, finalCount);
  if (vertBand !== null && bandStarts !== null && bandCounts !== null) {
    // Exact 1-ring band adjacency: include every fine 1-ring neighbour band of every vertex in
    // band b and of every vertex belonging to a triangle in band b.
    const adjMasks = new Uint32Array(SKIN_BAND_COUNT);
    for (let b = 0; b < SKIN_BAND_COUNT; b++) adjMasks[b] = (1 << b) | (1 << 15);
    for (let v = 0; v < finalCount; v++) {
      if (v > 0 && v % 96000 === 0) yield;
      const bv = vertBand[v]!;
      if (bv < SKIN_BAND_COUNT) {
        const s = ring.offset[v]!;
        const e = ring.offset[v + 1]!;
        for (let k = s; k < e; k++) {
          const u = ring.vert[k]! & 0x7fffffff;
          adjMasks[bv]! |= 1 << vertBand[u]!;
        }
      }
    }
    for (let b = 0; b < SKIN_BAND_COUNT; b++) {
      const start = bandStarts[b]! * 3;
      const end = (bandStarts[b]! + bandCounts[b]!) * 3;
      for (let i = start; i < end; i++) {
        if (i > start && (i - start) % 288000 === 0) yield;
        const v = fineIndex[i]!;
        adjMasks[b]! |= 1 << vertBand[v]!;
        const s = ring.offset[v]!;
        const e = ring.offset[v + 1]!;
        for (let k = s; k < e; k++) {
          const u = ring.vert[k]! & 0x7fffffff;
          adjMasks[b]! |= 1 << vertBand[u]!;
        }
      }
    }
    bands = Array.from({ length: SKIN_BAND_COUNT }, (_, b) => ({
      start: bandStarts[b]!,
      count: bandCounts[b]!,
      l3Start: bandL3Starts![b]!,
      l3End: bandL3Ends![b]!,
      l6Start: bandL6Starts![b]!,
      l6End: bandL6Ends![b]!,
      adjMask: adjMasks[b]!,
    }));
    for (let v = 0; v < finalCount; v++) {
      if (v > 0 && v % 96000 === 0) yield;
      ring.offset[v] = (ring.offset[v]! | ((vertBand[v]! & 15) << 28)) >>> 0;
    }
    if (mediumRing !== null) {
      for (let v = 0; v < mediumCount; v++) {
        if (v > 0 && v % 96000 === 0) yield;
        mediumRing.offset[v] = (mediumRing.offset[v]! | ((vertBand[v]! & 15) << 28)) >>> 0;
      }
    }
  }
  return {
    baseCount: count,
    levels,
    finalCount,
    ring,
    combinedTris,
    fineIndex,
    coarseIndex,
    midCount,
    midLevel,
    midIndex,
    midRing,
    mediumCount,
    mediumIndex,
    mediumRing,
    bands,
  };
}

/** A chord across a curved limb or narrow hollow can sit above the lit skin by more than
 * the shadow bias. Keep at least L1 everywhere to prevent L0 shadow-terminator facets on
 * limbs and flanks, and sample quarter edges (L2) across narrow anatomical hollows. */
function shadowLevel(x: number, y: number, z: number): number {
  const across = Math.abs(x);
  if (z > 0.015 && y > 0.71 && y < 0.96 && across < 0.155) return 2;
  if (z > 0.08 && Math.abs(y - 1.0165) < 0.043 && across < 0.04) return 2;
  // Follow each moving pole, upper slope, anterior shoulder and sternal valley continuously
  // up to the clavicles/neck so no L2->L1 shadow-caster seam crosses the upper sternum.
  if (z > 0.03 && y > 1.11 && y < 1.4 && across < 0.215) return 2;
  if (y > 1.36 && y < 1.5 && across < 0.14) return 2;
  if (z < -0.02 && y > 0.67 && y < 0.99 && across < 0.18) return 2;
  if (facialLevel(x, y, z) >= 3) return 2;
  return 1;
}

/** Both faces choose the same divisions from their shared edge midpoint.
 * The vertex IDs survive all later refinement, embossing and motion. */
function shadowTriangles(
  children: Uint32Array,
  grandchildren: Uint32Array,
  rest: Float32Array,
): Uint32Array<ArrayBuffer> {
  const tris: number[] = [];
  for (let q = 0; q < children.length; q += 16) {
    const centre = children[q + 2]!;
    let mask = 0;
    let quarters = 0;
    for (let j = 0; j < 4; j++) {
      const p = 3 * children[q + 4 * j + 1]!;
      const level = shadowLevel(rest[p]!, rest[p + 1]!, rest[p + 2]!);
      if (level > 0) mask |= 1 << j;
      if (level === 2) quarters |= 1 << j;
    }
    if (quarters === 15) {
      for (let k = 4 * q; k < 4 * q + 64; k += 4) {
        const a = grandchildren[k]!,
          c = grandchildren[k + 2]!;
        tris.push(a, grandchildren[k + 1]!, c, a, c, grandchildren[k + 3]!);
      }
      continue;
    }
    if (!mask) {
      tris.push(
        children[q]!,
        children[q + 4]!,
        children[q + 8]!,
        children[q]!,
        children[q + 8]!,
        children[q + 12]!,
      );
      continue;
    }
    for (let j = 0; j < 4; j++) {
      const a = children[q + 4 * j]!,
        b = children[q + 4 * ((j + 1) % 4)]!;
      const mid = children[q + 4 * j + 1]!;
      if (quarters & (1 << j)) {
        // The first grandchild at each end holds the midpoint of its half edge.
        const first = grandchildren[4 * q + 16 * j + 1]!;
        const last = grandchildren[4 * q + 16 * ((j + 1) % 4) + 3]!;
        tris.push(a, first, centre, first, mid, centre, mid, last, centre, last, b, centre);
      } else if (mask & (1 << j)) tris.push(a, mid, centre, mid, b, centre);
      else tris.push(a, b, centre);
    }
  }
  return new Uint32Array(tris);
}

/**
 * What all skins share: how the mesh refines globally twice and regionally up to
 * four more times on high-detail anatomy, and what is
 * painted on the template once.
 */
export class Weave {
  readonly fine: THREE.BufferGeometry;
  readonly mid: THREE.BufferGeometry | null;
  readonly midCount: number;
  readonly midTrisOffset: number;
  readonly medium: THREE.BufferGeometry | null;
  readonly mediumCount: number;
  readonly mediumTrisOffset: number;
  readonly bands: readonly SkinBand[] | null;
  readonly bandDraws: THREE.IndirectStorageBufferAttribute | null;
  readonly canBandCull: boolean;
  readonly caster: THREE.BufferGeometry;
  readonly count: number;
  /** Template position, and in w whether it is an arm. */
  readonly rest: THREE.StorageBufferAttribute;
  /** Direction of the template's skin, so textures never smear when it stretches. */
  readonly restNormal: THREE.StorageBufferAttribute;
  readonly paint: THREE.StorageBufferAttribute;
  readonly finger: THREE.StorageBufferAttribute;
  private readonly levels: readonly Matrix[];
  private readonly midLevel: Matrix | null;
  /** Unified triangle indices `[fineIndex, midIndex, mediumIndex]` shared as INDEX | STORAGE (zero duplication). */
  readonly tris: THREE.StorageBufferAttribute;
  readonly ringOffset: N;
  readonly ringVert: N;
  readonly midRingOffset: N | null;
  readonly midRingVert: N | null;
  readonly mediumRingOffset: N | null;
  readonly mediumRingVert: N | null;
  private readonly ownedBuffers: readonly THREE.StorageBufferAttribute[];
  private readonly scratchEven: readonly [
    THREE.StorageBufferAttribute,
    THREE.StorageBufferAttribute,
    THREE.StorageBufferAttribute,
  ];
  private readonly scratchOdd:
    | readonly [
        THREE.StorageBufferAttribute,
        THREE.StorageBufferAttribute,
        THREE.StorageBufferAttribute,
      ]
    | null;
  /** One body at a time: holds the smooth undisplaced fine positions before embossing. */
  readonly smooth: THREE.StorageBufferAttribute;
  readonly baseCount: number;

  private constructor(topology: WeaveTopology, renderer: THREE.WebGPURenderer) {
    const {
      baseCount,
      levels,
      finalCount,
      ring,
      combinedTris,
      fineIndex,
      coarseIndex,
      midCount,
      midLevel,
      midIndex,
      midRing,
      mediumCount,
      mediumIndex,
      mediumRing,
      bands,
    } = topology;
    const { backend } = renderer as unknown as { backend?: { device?: GPUDevice } };
    const maxBinding =
      backend?.device?.limits.maxStorageBufferBindingSize ?? Number.POSITIVE_INFINITY;
    const exceedFine =
      levels.length > 2 &&
      mediumIndex !== null &&
      mediumRing !== null &&
      levels.some((l) => l.pairs.byteLength > maxBinding || l.offset.byteLength > maxBinding);
    const activeLevels = exceedFine ? levels.slice(0, 2) : levels;
    const activeCount = exceedFine ? mediumCount : finalCount;
    const activeFineIndex = exceedFine ? mediumIndex : fineIndex;
    const activeRing = exceedFine ? mediumRing : ring;
    const activeBands = exceedFine ? null : bands;
    const activeMidLevel =
      !exceedFine &&
      midLevel !== null &&
      midIndex !== null &&
      midRing !== null &&
      midLevel.pairs.byteLength <= maxBinding
        ? midLevel
        : null;
    const activeMidIndex = activeMidLevel !== null ? midIndex : null;
    const activeMidRing = activeMidLevel !== null ? midRing : null;
    const activeMediumIndex = exceedFine ? null : mediumIndex;
    const activeMediumRing = exceedFine ? null : mediumRing;
    const activeCombinedTris = exceedFine ? mediumIndex : combinedTris;

    this.baseCount = baseCount;
    this.count = activeCount;
    this.midCount = activeMidIndex !== null ? midCount : 0;
    this.mediumCount = mediumCount;
    this.bands = activeBands;
    this.levels = activeLevels.map(wrapMatrix);
    this.midLevel = activeMidLevel !== null ? wrapMatrix(activeMidLevel) : null;
    this.midTrisOffset = activeFineIndex.length;
    this.mediumTrisOffset = activeFineIndex.length + (activeMidIndex?.length ?? 0);
    // Single INDEX | STORAGE buffer shared by fine, mid, and medium draws via setDrawRange (saves ~100 MB VRAM).
    this.tris = new THREE.StorageBufferAttribute(activeCombinedTris, 1);
    this.rest = blank(renderer, activeCount);
    this.fine = mesh(this.rest, this.tris, 0, activeFineIndex.length);
    this.mid =
      activeMidIndex !== null
        ? mesh(this.rest, this.tris, this.midTrisOffset, activeMidIndex.length)
        : null;
    this.medium =
      activeMediumIndex !== null
        ? mesh(this.rest, this.tris, this.mediumTrisOffset, activeMediumIndex.length)
        : null;
    this.caster = mesh(this.rest, coarseIndex);

    const hasFirstInstance = backend?.device?.features.has("indirect-first-instance") ?? false;
    this.canBandCull = hasFirstInstance && activeBands !== null;
    if (this.canBandCull && activeBands !== null) {
      const indirect = new Uint32Array(activeBands.length * 5);
      for (let b = 0; b < activeBands.length; b++) {
        const { start, count: c } = activeBands[b]!;
        const o = b * 5;
        indirect[o] = c * 3;
        indirect[o + 1] = 1;
        indirect[o + 2] = start * 3;
        indirect[o + 3] = 0;
        indirect[o + 4] = start;
      }
      this.bandDraws = new THREE.IndirectStorageBufferAttribute(indirect, 1);
    } else {
      this.bandDraws = null;
    }

    const ringOffAttr = new THREE.StorageBufferAttribute(activeRing.offset, 1);
    const ringVertAttr = new THREE.StorageBufferAttribute(activeRing.vert, 1);
    this.ringOffset = storage(ringOffAttr, "uint").toReadOnly();
    this.ringVert = storage(ringVertAttr, "uint").toReadOnly();

    const extraOwned: THREE.StorageBufferAttribute[] = [];
    if (this.midLevel !== null) extraOwned.push(...this.midLevel.buffers);
    if (activeMidRing !== null) {
      const midOffAttr = new THREE.StorageBufferAttribute(activeMidRing.offset, 1);
      const midVertAttr = new THREE.StorageBufferAttribute(activeMidRing.vert, 1);
      this.midRingOffset = storage(midOffAttr, "uint").toReadOnly();
      this.midRingVert = storage(midVertAttr, "uint").toReadOnly();
      extraOwned.push(midOffAttr, midVertAttr);
    } else {
      this.midRingOffset = null;
      this.midRingVert = null;
    }
    if (activeMediumRing !== null) {
      const mOffAttr = new THREE.StorageBufferAttribute(activeMediumRing.offset, 1);
      const mVertAttr = new THREE.StorageBufferAttribute(activeMediumRing.vert, 1);
      this.mediumRingOffset = storage(mOffAttr, "uint").toReadOnly();
      this.mediumRingVert = storage(mVertAttr, "uint").toReadOnly();
      extraOwned.push(mOffAttr, mVertAttr);
    } else {
      this.mediumRingOffset = null;
      this.mediumRingVert = null;
    }
    if (this.bandDraws !== null) extraOwned.push(this.bandDraws);

    // Size compact intermediate scratch sets for alternating even/odd levels (e.g. L1=127k, L2=508k).
    let maxEven = 0;
    let maxOdd = 0;
    for (let i = 0; i < this.levels.length - 1; i++) {
      const n = this.levels[i]!.count;
      if (i % 2 === 0) maxEven = Math.max(maxEven, n);
      else maxOdd = Math.max(maxOdd, n);
    }
    this.scratchEven = [
      blank(renderer, maxEven),
      blank(renderer, maxEven),
      blank(renderer, maxEven),
    ];
    this.scratchOdd =
      maxOdd > 0
        ? [blank(renderer, maxOdd), blank(renderer, maxOdd), blank(renderer, maxOdd)]
        : null;
    this.smooth = blank(renderer, activeCount);
    this.restNormal = blank(renderer, activeCount);
    this.paint = blank(renderer, activeCount);
    this.finger = blank(renderer, activeCount);
    this.ownedBuffers = [
      this.rest,
      this.tris,
      ringOffAttr,
      ringVertAttr,
      ...extraOwned,
      ...this.levels.flatMap((l) => l.buffers),
      ...this.scratchEven,
      ...(this.scratchOdd ?? []),
      this.smooth,
      this.restNormal,
      this.paint,
      this.finger,
    ];
  }

  /** Uploads cached CPU topology onto a fresh WebGPU renderer and refines template rest/paint buffers. */
  static fromTopology(topology: WeaveTopology, renderer: THREE.WebGPURenderer): Weave {
    const weave = new Weave(topology, renderer);
    const fromRest = new THREE.StorageBufferAttribute(topology.rest, 4);
    const fromPaint = new THREE.StorageBufferAttribute(topology.paint, 4);
    const fromFinger = new THREE.StorageBufferAttribute(topology.finger, 4);
    const passes = [
      ...weave.refined3(fromRest, fromPaint, fromFinger, weave.rest, weave.paint, weave.finger),
      weave.normals(weave.rest, weave.restNormal),
    ];
    void renderer.compute(passes as never);
    return weave;
  }

  /** The passes that refine a single vec4 control attribute to the fine adaptive mesh. */
  refined(
    from: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    bandMask?: N,
    fineRange?: N,
  ): N[] {
    const passes: N[] = [];
    let src = from;
    const effectiveMask = this.bands !== null ? bandMask : undefined;
    for (let i = 0; i < this.levels.length; i++) {
      const isLast = i === this.levels.length - 1;
      const dst = isLast ? to : i % 2 === 0 ? this.scratchEven[0] : this.scratchOdd![0];
      passes.push(
        refine(
          this.levels[i]!,
          src,
          dst,
          isLast ? effectiveMask : undefined,
          isLast && this.bands !== null ? this.mediumCount : 0,
          isLast ? fineRange : undefined,
        ),
      );
      src = dst;
    }
    return passes;
  }

  /** Refines a single vec4 control attribute to the conforming L3 mid mesh (`0..midCount-1`). */
  refinedMid(
    from: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    reuseL1?: N,
    reuseL2?: N,
  ): N[] {
    const l1 = reuseL1 ?? refine(this.levels[0]!, from, this.scratchEven[0]);
    const l2 = reuseL2 ?? refine(this.levels[1]!, this.scratchEven[0], this.scratchOdd![0]);
    return [l1, l2, refine(this.midLevel!, this.scratchOdd![0], to)];
  }

  /** Refines a single vec4 control attribute to the L2 medium mesh (`0..mediumCount-1`). */
  refinedMedium(
    from: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    reuseL1?: N,
  ): N[] {
    return [
      reuseL1 ?? refine(this.levels[0]!, from, this.scratchEven[0]),
      refine(this.levels[1]!, this.scratchEven[0], to),
    ];
  }

  /** The passes that refine three vec4 control attributes together in lockstep. */
  refined3(
    fromA: THREE.StorageBufferAttribute,
    fromB: THREE.StorageBufferAttribute,
    fromC: THREE.StorageBufferAttribute,
    toA: THREE.StorageBufferAttribute,
    toB: THREE.StorageBufferAttribute,
    toC: THREE.StorageBufferAttribute,
  ): N[] {
    const passes: N[] = [];
    let src: readonly [
      THREE.StorageBufferAttribute,
      THREE.StorageBufferAttribute,
      THREE.StorageBufferAttribute,
    ] = [fromA, fromB, fromC];
    for (let i = 0; i < this.levels.length; i++) {
      const dst =
        i === this.levels.length - 1
          ? ([toA, toB, toC] as const)
          : i % 2 === 0
            ? this.scratchEven
            : this.scratchOdd!;
      passes.push(refine3(this.levels[i]!, src[0], src[1], src[2], dst[0], dst[1], dst[2]));
      src = dst;
    }
    return passes;
  }

  /** Refines skin, strain and strainDir together and packs strain into `traits.w` in the final pass. */
  refined3AndPackStrain(
    fromSkin: THREE.StorageBufferAttribute,
    fromStrain: THREE.StorageBufferAttribute,
    fromDir: THREE.StorageBufferAttribute,
    toSkin: THREE.StorageBufferAttribute,
    traits: THREE.StorageBufferAttribute,
    bandMask?: N,
    fineRange?: N,
  ): N[] {
    const passes: N[] = [];
    let src: readonly [
      THREE.StorageBufferAttribute,
      THREE.StorageBufferAttribute,
      THREE.StorageBufferAttribute,
    ] = [fromSkin, fromStrain, fromDir];
    for (let i = 0; i < this.levels.length - 1; i++) {
      const dst = i % 2 === 0 ? this.scratchEven : this.scratchOdd!;
      passes.push(refine3(this.levels[i]!, src[0], src[1], src[2], dst[0], dst[1], dst[2]));
      src = dst;
    }
    const effectiveMask = this.bands !== null ? bandMask : undefined;
    passes.push(
      refine3AndPackStrain(
        this.levels[this.levels.length - 1]!,
        src[0],
        src[1],
        src[2],
        toSkin,
        this.restNormal,
        traits,
        effectiveMask,
        this.bands !== null ? this.mediumCount : 0,
        fineRange,
      ),
    );
    return passes;
  }

  /** Refines skin, strain and strainDir to conforming L3 (`1.20M` verts) and packs strain into `traits.w`. */
  refined3AndPackStrainMid(
    fromSkin: THREE.StorageBufferAttribute,
    fromStrain: THREE.StorageBufferAttribute,
    fromDir: THREE.StorageBufferAttribute,
    toSkin: THREE.StorageBufferAttribute,
    traits: THREE.StorageBufferAttribute,
    reuseL1Pass?: N,
    reuseL2Pass?: N,
  ): N[] {
    const l1 =
      reuseL1Pass ??
      refine3(
        this.levels[0]!,
        fromSkin,
        fromStrain,
        fromDir,
        this.scratchEven[0],
        this.scratchEven[1],
        this.scratchEven[2],
      );
    const l2 =
      reuseL2Pass ??
      refine3(
        this.levels[1]!,
        this.scratchEven[0],
        this.scratchEven[1],
        this.scratchEven[2],
        this.scratchOdd![0],
        this.scratchOdd![1],
        this.scratchOdd![2],
      );
    return [
      l1,
      l2,
      refine3AndPackStrain(
        this.midLevel!,
        this.scratchOdd![0],
        this.scratchOdd![1],
        this.scratchOdd![2],
        toSkin,
        this.restNormal,
        traits,
      ),
    ];
  }

  /** Refines skin, strain and strainDir directly to L2 medium (`508k` verts) and packs strain into `traits.w`. */
  refined3AndPackStrainMedium(
    fromSkin: THREE.StorageBufferAttribute,
    fromStrain: THREE.StorageBufferAttribute,
    fromDir: THREE.StorageBufferAttribute,
    toSkin: THREE.StorageBufferAttribute,
    traits: THREE.StorageBufferAttribute,
    reuseL1Pass?: N,
  ): N[] {
    const l1 =
      reuseL1Pass ??
      refine3(
        this.levels[0]!,
        fromSkin,
        fromStrain,
        fromDir,
        this.scratchEven[0],
        this.scratchEven[1],
        this.scratchEven[2],
      );
    return [
      l1,
      refine3AndPackStrain(
        this.levels[1]!,
        this.scratchEven[0],
        this.scratchEven[1],
        this.scratchEven[2],
        toSkin,
        this.restNormal,
        traits,
      ),
    ];
  }

  /** The pass that finds smooth area-weighted normals from ordered 1-rings with zero RMW when preserving `.w`. */
  normals(
    of: THREE.StorageBufferAttribute,
    to: THREE.StorageBufferAttribute,
    preserveW = false,
    baseOffset?: N,
    bandMask?: N,
    tier: MeshTier = 0,
    fullRingMask?: N,
    fineRange?: N,
  ): N {
    const P = four(of).toReadOnly();
    const out = four(to);
    const ringOffset =
      tier === 2 ? this.mediumRingOffset! : tier === 1 ? this.midRingOffset! : this.ringOffset;
    const ringVert =
      tier === 2 ? this.mediumRingVert! : tier === 1 ? this.midRingVert! : this.ringVert;
    const count = tier === 2 ? this.mediumCount : tier === 1 ? this.midCount : this.count;
    const writeNormal = (v: N, n: N) => {
      if (preserveW) {
        const dst = out.element(v);
        dst.x.assign(n.x);
        dst.y.assign(n.y);
        dst.z.assign(n.z);
      } else {
        out.element(v).assign(vec4(n, 0));
      }
    };
    const body = Fn(() => {
      const exec = (v: N) => {
        const runFine = () => {
          const n = ringNormal(P, v, undefined, ringOffset, ringVert, baseOffset);
          writeNormal(v, n);
        };
        const runContactMedium = () => {
          if (this.mediumRingOffset && this.mediumRingVert) {
            // L0 vertices whose fine 1-ring reaches an inactive band still feed HairDynamics
            // contacts; evaluate their refreshed L2 1-ring instead of stale fine neighbours.
            If(v.lessThan(uint(this.baseCount)), () => {
              const n = ringNormal(
                P,
                v,
                undefined,
                this.mediumRingOffset!,
                this.mediumRingVert!,
                baseOffset,
              );
              writeNormal(v, n);
            });
          }
        };
        if (bandMask) {
          const band = ringOffset.element(v).shiftRight(uint(28)).toVar();
          const bit = uint(1).shiftLeft(band).toVar();
          if (fullRingMask) {
            If(fullRingMask.bitAnd(bit).notEqual(uint(0)), runFine).Else(() => {
              If(bandMask.bitAnd(bit).notEqual(uint(0)), () => {
                If(ringComplete(v, ringOffset, ringVert, bandMask), runFine).Else(runContactMedium);
              }).Else(runContactMedium);
            });
          } else {
            If(bandMask.bitAnd(bit).notEqual(uint(0)), runFine).Else(runContactMedium);
          }
        } else runFine();
      };
      if (fineRange) {
        If(instanceIndex.lessThan(uint(fineRange.w)), () => {
          exec(mapActiveVertex(instanceIndex, this.mediumCount, fineRange));
        });
      } else exec(instanceIndex);
      return undefined;
    })();
    if (fineRange) {
      const node = body.computeKernel(SURFACE_KERNEL) as unknown as THREE.ComputeNode;
      node.dispatchSize = [Math.ceil(count / 128), 1, 1];
      return node as unknown as N;
    }
    return body.compute(count, SURFACE_WG);
  }

  dispose(): void {
    for (const g of [this.fine, this.mid, this.medium]) {
      if (g !== null) {
        g.setIndex(null);
        g.dispose();
      }
    }
    this.caster.dispose();
    for (const attr of this.ownedBuffers) attr.dispose();
  }
}

/** One support region for the static relief, its live shift and the map.
 * Fade before every boundary, even when a broad chart reaches the ribs. */
export function areolaPatch(relief: Relief, r: N, trunk: N) {
  const left = r.x.greaterThanEqual(0);
  const center = left.select(relief.nipples.xy, relief.nipples.zw).toVar();
  const dx = abs(r.x).sub(center.x);
  const dy = r.y.sub(center.y);
  const extent = max(abs(dx), abs(dy));
  const bare = relief.clothed.mul(relief.topped).oneMinus();
  const inside = bare
    .greaterThan(0)
    .and(trunk.greaterThan(0))
    .and(r.z.greaterThan(0.08))
    .and(extent.lessThan(0.14));
  const weight = smoothstep(0.08, 0.12, r.z)
    .mul(trunk)
    .mul(bare)
    .mul(smoothstep(0.14, 0.115, extent))
    .mul(smoothstep(0.003, 0.02, abs(r.x)));
  return { left, center, dx, dy, inside, weight };
}

/** Same fitted coordinates for surface displacement and its material. */
export function areolaPlane(relief: Relief, left: N, dx: N, dy: N): N {
  const m = left.select(relief.areolaLeft, relief.areolaRight).toVar();
  return tsl.vec2(m.x.mul(dx).add(m.y.mul(dy)), m.z.mul(dx).add(m.w.mul(dy))).toVar();
}

/** The body owns only the upper cushions. Use the same support for the
 * displacement and its region mask, also sampled by majoraZone on the CPU. */
export function majoraMask(r: N, length: N): N {
  const lo = float(0.041).sub(length.sub(1).mul(0.008));
  const hi = float(0.118).add(length.sub(1).mul(0.012));
  return smoothstep(lo, lo.add(0.032), r.z)
    .mul(smoothstep(hi, hi.sub(0.018), r.z))
    .mul(smoothstep(0.764, 0.786, r.y))
    .mul(smoothstep(0.816, 0.788, r.y));
}

/** The same lower attachment on the displaced skin and in the fold mask.
 * The material height follows the footprint of each fitted side. */
export function lowerBreastFold(relief: Relief, r: N, nipY: N, height: N): N {
  const fold = r.x.greaterThanEqual(0).select(relief.foldLeft, relief.foldRight).toVar();
  const edge = nipY.add(fold.x.mul(0.012));
  const below = smoothstep(edge.sub(0.026), edge.sub(0.068), r.y);
  const roll = mix(0.024, 0.016, fold.y);
  return smoothstep(0.0025, 0.0085, height)
    .mul(smoothstep(roll, 0.0075, height))
    .mul(below)
    .mul(smoothstep(0.015, 0.038, abs(r.x)));
}

export interface Relief extends FacialForm {
  /** Shared smile, brow lift and jaw opening for skin and its attachments. */
  expression: Uniform<THREE.Vector3>;
  /** 0 a man's muscle outline, 1 a woman's. */
  female: Uniform<number>;
  /** 0 male pelvic anatomy, 1 female pelvic anatomy (follows explicit anatomy independently of body proportions). */
  femalePelvis: Uniform<number>;
  vulvaBed?: VulvaBed;
  /** 0 at 20 years, 1 at 80. */
  age: Uniform<number>;
  /** Pore contrast, oil, crease strength and lip pigment. */
  finish: Uniform<THREE.Vector4>;
  /** 1 with a sports top (when clothed). */
  topped: Uniform<number>;
  /** 0 bare anatomy, 1 wearing training clothes and socks. */
  clothed: Uniform<number>;
  /** Canonical template bilateral nipple apexes: (leftX > 0, leftY, -rightX > 0, rightY). */
  nipples: Uniform<THREE.Vector4>;
  /** Map chart displacements to the fitted areola plane on each side. */
  areolaLeft: Uniform<THREE.Vector4>;
  areolaRight: Uniform<THREE.Vector4>;
  /** 0 flat chest, 1 full female breast. */
  bust: Uniform<number>;
  /** Inframammary fold position, support and prominence on the fitted side. */
  foldLeft: Uniform<THREE.Vector3>;
  foldRight: Uniform<THREE.Vector3>;
  /** Rotation of the pelvis relative to the fitted pose. */
  hipFrame: Uniform<THREE.Matrix4>;
  /** Lower attachment heights (left, right), curvature and lateral end. */
  gluteFold: Uniform<THREE.Vector4>;
  /** Fold depth, dimples, upper muscle relief and pelvic floor width scale. */
  gluteDetail: Uniform<THREE.Vector4>;
  /** Contracted radius, dome height, inversion and basal roll, in metres. */
  reliefLeft: Uniform<THREE.Vector4>;
  reliefRight: Uniform<THREE.Vector4>;
  /** Border softness, texture, gland prominence and basal radius. */
  nippleLeft: Uniform<THREE.Vector4>;
  nippleRight: Uniform<THREE.Vector4>;
  /** 0 relaxed to 1 cold/taut thermoregulatory state. */
  cold: Uniform<number>;
  /** 0 relaxed to 1 full arousal state. */
  arousal: Uniform<number>;
  /** Female outer vulva sculpture: (majoraFullness, majoraSpread, monsFullness, cleftLength). */
  vulvaOuter: Uniform<THREE.Vector4>;
  /** Modular body skin detail A: (moles, sunExposure, sheen, grain). */
  skinDetailA: Uniform<THREE.Vector4>;
  /** Modular body skin detail B: (vascularity, stretchMarks, blemishes, bodyHair). */
  skinDetailB: Uniform<THREE.Vector4>;
  /** Modular body skin detail C: (cellulite, scars, freckleZoneCode, tanLineCode). */
  skinDetailC: Uniform<THREE.Vector4>;
  /** 0 non-pregnant to 1 full term (drives linea nigra and abdominal stretch-mark prominence). */
  pregnancy: Uniform<number>;
  /** Stable per-person offset so freckles, moles, veins and mottling are unique to each person. */
  seed: Uniform<THREE.Vector3>;
}

/** The place on the template a person's own noises are read at. */
export const personal = (rest: N, { seed }: Pick<Relief, "seed">): N => rest.add(seed.mul(0.11));

/** One person's skin on the GPU: control points in, a million shaded triangles out. */
export class Surface {
  /** Ping-ponged current and previous displayed positions, with `mottled` in w. */
  readonly position: THREE.StorageBufferAttribute;
  /** Element offset (`0` or `weave.count`) of the current pose inside `position`. */
  readonly currOffset: Uniform<number>;
  /** Element offset (`weave.count` or `0`) of the previous pose inside `position`. */
  readonly prevOffset: Uniform<number>;
  /** With `specked` in w. */
  readonly normal: THREE.StorageBufferAttribute;
  readonly traits: THREE.StorageBufferAttribute;
  /** Shared fine 1-ring offset buffer whose top 4 bits carry each vertex's anatomical band ID. */
  readonly ringOffset: N;
  /** Exposed L0 skin and strain control buffers so `GpuDynamics` writes directly with zero copy. */
  readonly skinControl: THREE.StorageBufferAttribute;
  readonly strainControl: THREE.StorageBufferAttribute;
  readonly strainDirControl: THREE.StorageBufferAttribute;
  private readonly controls: Readonly<
    Record<"skin" | "traits" | "strain" | "strainDir", THREE.StorageBufferAttribute>
  >;
  private readonly traitPasses: readonly N[];
  private readonly barePasses: readonly N[];
  private readonly barePassesFull: readonly N[];
  private readonly midBarePasses: readonly N[];
  private readonly mediumBarePasses: readonly N[];
  private readonly mottlePass: N | null;
  private readonly shapePasses: readonly N[];
  private readonly shapePassesFull: readonly N[];
  private readonly midShapePasses: readonly N[];
  private readonly mediumShapePasses: readonly N[];
  private readonly fineSizedPasses: readonly THREE.ComputeNode[];
  private readonly uniquePasses: readonly N[];
  private readonly bandMask = uniform(0xffff, "uint");
  private readonly fullRingMask = uniform(0xffff, "uint");
  private readonly fineRange: Uniform<THREE.Vector4>;
  private readonly fineCount: number;
  private readonly midCount: number;
  private readonly mediumCount: number;
  private readonly bands: readonly SkinBand[] | null;
  private readonly model: BodyModel;
  private readonly floor: ReturnType<typeof floorLandmarks>;

  /** A surface with no shape yet: `wear` gives it one. */
  constructor(
    renderer: THREE.WebGPURenderer,
    weave: Weave,
    model: BodyModel,
    relief: Relief,
    clay = false,
  ) {
    const { count } = weave;
    this.model = model;
    this.floor = floorLandmarks(model);
    this.bands = weave.bands;
    this.fineCount = count;
    this.midCount = weave.midCount > 0 ? weave.midCount : count;
    this.mediumCount = weave.mediumCount > 0 ? weave.mediumCount : count;
    this.fineRange = uniform(
      new THREE.Vector4(
        this.mediumCount,
        this.midCount - this.mediumCount,
        this.midCount,
        this.fineCount,
      ),
    );
    this.ringOffset = weave.ringOffset;
    this.position = blank(renderer, 2 * count);
    this.currOffset = uniform(0, "uint");
    this.prevOffset = uniform(count, "uint");
    this.normal = blank(renderer, count);
    this.traits = blank(renderer, count);
    this.controls = {
      // Skin xyz and indentation in w, then the contact plane and the
      // two live areolar displacements from the attachment solve.
      skin: buffer(model.skinCount + 3),
      traits: buffer(model.skinCount),
      strain: buffer(model.skinCount),
      strainDir: buffer(model.skinCount),
    };
    this.skinControl = this.controls.skin;
    this.strainControl = this.controls.strain;
    this.strainDirControl = this.controls.strainDir;
    this.traitPasses = [
      ...weave.refined(this.controls.traits, this.traits),
      this.heights(weave, relief),
    ];
    // Static per-person template mottle/speck noise written to both ping-pong halves.
    this.mottlePass = clay
      ? null
      : Fn(() => {
          const rest = four(weave.rest).element(instanceIndex).toVar();
          const p = personal(rest.xyz, relief).toVar();
          const m = mottled(p, rest).toVar();
          const posBuf = four(this.position);
          posBuf.element(instanceIndex).assign(vec4(0, 0, 0, m));
          posBuf.element(instanceIndex.add(uint(count))).assign(vec4(0, 0, 0, m));
          four(this.normal)
            .element(instanceIndex)
            .assign(vec4(0, 0, 0, specked(p)));
          return undefined;
        })().compute(count, SURFACE_WG);
    const fineMask = weave.canBandCull && weave.bands !== null ? this.bandMask : undefined;
    const fineFullMask = fineMask ? this.fullRingMask : undefined;
    const fineRange = fineMask ? this.fineRange : undefined;
    // Emboss all L0..L2 vertices outside fullRingMask via mediumRing so off-screen L0 contact
    // rings and shadow casters stay consistently displaced across camera band changes.
    const embossContacts =
      fineFullMask && weave.mediumRingOffset && weave.mediumRingVert
        ? this.emboss(weave, weave.smooth, relief, fineMask, 2, fineFullMask, true)
        : null;
    const embossPass = this.emboss(
      weave,
      weave.smooth,
      relief,
      fineMask,
      0,
      fineFullMask,
      false,
      fineRange,
    );
    const finalNormalPass = weave.normals(
      this.position,
      this.normal,
      true,
      this.currOffset,
      fineMask,
      0,
      fineFullMask,
      fineRange,
    );
    const clothedRefine = weave.refined(this.controls.skin, weave.smooth, fineMask, fineRange);
    const bareRefine = clay
      ? null
      : weave.refined3AndPackStrain(
          this.controls.skin,
          this.controls.strain,
          this.controls.strainDir,
          weave.smooth,
          this.traits,
          fineMask,
          fineRange,
        );
    const fineEmboss = embossContacts ? [embossContacts, embossPass] : [embossPass];
    this.shapePasses = [...clothedRefine, ...fineEmboss, finalNormalPass];
    this.shapePassesFull = [...clothedRefine, embossPass, finalNormalPass];
    // Strain modulates skin textures. Neither garments nor clay read it.
    this.barePasses = bareRefine
      ? [...bareRefine, ...fineEmboss, finalNormalPass]
      : this.shapePasses;
    this.barePassesFull = bareRefine
      ? [...bareRefine, embossPass, finalNormalPass]
      : this.shapePassesFull;
    this.fineSizedPasses = fineRange
      ? ([
          clothedRefine.at(-1)!,
          ...(bareRefine ? [bareRefine.at(-1)!] : []),
          embossPass,
          finalNormalPass,
        ] as unknown as THREE.ComputeNode[])
      : [];
    const extraTiers: N[] = [];
    if (weave.mid !== null) {
      const embossMid = this.emboss(weave, weave.smooth, relief, undefined, 1);
      const normalMid = weave.normals(
        this.position,
        this.normal,
        true,
        this.currOffset,
        undefined,
        1,
      );
      const midClothed = weave.refinedMid(
        this.controls.skin,
        weave.smooth,
        clothedRefine[0],
        clothedRefine[1],
      );
      const midBare = bareRefine
        ? weave.refined3AndPackStrainMid(
            this.controls.skin,
            this.controls.strain,
            this.controls.strainDir,
            weave.smooth,
            this.traits,
            bareRefine[0],
            bareRefine[1],
          )
        : null;
      this.midShapePasses = [...midClothed, embossMid, normalMid];
      this.midBarePasses = midBare ? [...midBare, embossMid, normalMid] : this.midShapePasses;
      extraTiers.push(midClothed[2]!, ...(midBare ? [midBare[2]!] : []), embossMid, normalMid);
    } else {
      this.midShapePasses = this.shapePassesFull;
      this.midBarePasses = this.barePassesFull;
    }
    if (weave.medium !== null) {
      const embossMedium = this.emboss(weave, weave.smooth, relief, undefined, 2);
      const normalMedium = weave.normals(
        this.position,
        this.normal,
        true,
        this.currOffset,
        undefined,
        2,
      );
      const medClothed = weave.refinedMedium(this.controls.skin, weave.smooth, clothedRefine[0]);
      const medBare = bareRefine
        ? weave.refined3AndPackStrainMedium(
            this.controls.skin,
            this.controls.strain,
            this.controls.strainDir,
            weave.smooth,
            this.traits,
            bareRefine[0],
          )
        : null;
      this.mediumShapePasses = [...medClothed, embossMedium, normalMedium];
      this.mediumBarePasses = medBare
        ? [...medBare, embossMedium, normalMedium]
        : this.mediumShapePasses;
      extraTiers.push(
        medClothed[1]!,
        ...(medBare ? [medBare[1]!] : []),
        embossMedium,
        normalMedium,
      );
    } else {
      this.mediumShapePasses = this.shapePassesFull;
      this.mediumBarePasses = this.barePassesFull;
    }
    this.uniquePasses = [
      ...new Set([
        ...this.traitPasses,
        ...(this.mottlePass ? [this.mottlePass] : []),
        ...clothedRefine,
        ...(bareRefine ?? []),
        ...fineEmboss,
        finalNormalPass,
        ...extraTiers,
      ]),
    ];
  }

  /** Puts on a body; `update` then refines it. */
  wear(
    renderer: THREE.WebGPURenderer,
    { traits, facialRelief }: Readonly<Record<"traits" | "facialRelief", Float32Array>>,
  ): void {
    const { controls } = this;
    controls.traits.array.set(traits);
    // The third channel is regional. Above the neck it stores fine GNM relief.
    for (let i = 0; i < facialRelief.length; i++) {
      controls.traits.array[4 * this.model.facial.vertices[i]! + 2] = facialRelief[i]!;
    }
    controls.traits.needsUpdate = true;
    this.redress(renderer);
    if (this.mottlePass) void renderer.compute(this.mottlePass as never);
  }

  /** All distinct compute passes used by this surface, for `Darkroom.prepare` and `dispose`. */
  passes(): THREE.ComputeNode[] {
    return this.uniquePasses as unknown as THREE.ComputeNode[];
  }

  /** Recomputes bare or clothed subdivided geometry, strain packing, and normals in one batched GPU submit. */
  update(
    renderer: THREE.WebGPURenderer,
    clothed: boolean,
    tier: MeshTier = 0,
    bandMask = 0xffff,
    advanceHistory = true,
    batch?: THREE.ComputeNode[],
  ): void {
    if (advanceHistory) {
      const prev = this.currOffset.value;
      this.currOffset.value = this.prevOffset.value;
      this.prevOffset.value = prev;
    }
    const surfMask = (bandMask | 0x8000) >>> 0;
    this.bandMask.value = surfMask;
    let full = 0xffff;
    if (this.bands !== null) {
      full = 0x8000;
      let minL3 = this.midCount;
      let maxL3 = this.mediumCount;
      let minL6 = this.fineCount;
      let maxL6 = this.midCount;
      for (let b = 0; b < this.bands.length; b++) {
        const band = this.bands[b]!;
        if ((surfMask & (1 << b)) !== 0) {
          if (band.l3End > band.l3Start) {
            if (band.l3Start < minL3) minL3 = band.l3Start;
            if (band.l3End > maxL3) maxL3 = band.l3End;
          }
          if (band.l6End > band.l6Start) {
            if (band.l6Start < minL6) minL6 = band.l6Start;
            if (band.l6End > maxL6) maxL6 = band.l6End;
          }
        }
        const req = band.adjMask;
        if ((surfMask & req) === req) full |= 1 << b;
      }
      full = full >>> 0;
      this.fullRingMask.value = full;
      if (tier === 0 && this.fineSizedPasses.length > 0) {
        let l3Start = this.mediumCount;
        let l3Count = this.midCount - this.mediumCount;
        let l6Start = this.midCount;
        let l6Count = this.fineCount - this.midCount;
        if (surfMask !== 0xffff) {
          l3Count = maxL3 > minL3 ? maxL3 - minL3 : 0;
          l3Start = l3Count > 0 ? minL3 : this.mediumCount;
          l6Count = maxL6 > minL6 ? maxL6 - minL6 : 0;
          l6Start = l6Count > 0 ? minL6 : this.midCount;
        }
        const total = this.mediumCount + l3Count + l6Count;
        this.fineRange.value.set(l3Start, l3Count, l6Start, total);
        const wgs = Math.ceil(total / 128);
        for (const pass of this.fineSizedPasses) pass.dispatchSize = [wgs, 1, 1];
      }
    } else {
      this.fullRingMask.value = 0xffff;
    }
    const passes =
      tier === 2
        ? clothed
          ? this.mediumShapePasses
          : this.mediumBarePasses
        : tier === 1
          ? clothed
            ? this.midShapePasses
            : this.midBarePasses
          : full === 0xffff
            ? clothed
              ? this.shapePassesFull
              : this.barePassesFull
            : clothed
              ? this.shapePasses
              : this.barePasses;
    if (batch !== undefined) {
      batch.push(...(passes as unknown as THREE.ComputeNode[]));
    } else {
      void renderer.compute(passes as never);
    }
  }

  /** Clothing and physiological state change the fixed displacement field. */
  redress(renderer: THREE.WebGPURenderer): void {
    void renderer.compute(this.traitPasses as never);
  }

  /** Gives back what this surface holds on the graphics chip; the weave stays with the studio. */
  dispose(): void {
    for (const pass of this.passes()) pass.dispose();
    const { position, normal, traits, controls } = this;
    for (const held of [position, normal, traits, ...Object.values(controls)]) {
      held.dispose();
    }
  }

  /** Keep the muscle contour separate from total displacement so material
   * highlights follow fitted muscles, never cloth seams or body markings. */
  private heights(weave: Weave, relief: Relief): N {
    const {
      female,
      femalePelvis,
      age,
      topped,
      clothed,
      bust,
      gluteFold,
      gluteDetail,
      cold,
      arousal,
      vulvaOuter,
      seed,
    } = relief;
    const sq = (v: N) => v.mul(v);
    const traitsBuf = four(this.traits);
    return Fn(() => {
      const rest = four(weave.rest).element(instanceIndex).toVar();
      const r = rest.xyz;
      const t = traitsBuf.element(instanceIndex).toVar();
      const bare = clothed.oneMinus();
      const trunk = smoothstep(0.55, 0.45, rest.w).toVar();
      const h = muscles(r, female).mul(t.y.mul(0.001)).add(landmarks(r, t.x).mul(0.001)).toVar();
      const tissue = packTissue(t.x, h).toVar();

      If(r.y.greaterThan(1.46).and(rest.w.lessThan(0.5)), () => {
        h.addAssign(t.z);
        If(r.z.greaterThan(0.008).and(r.y.lessThan(1.67)), () => {
          const face = facialHeight(
            r,
            age.add(relief.finish.z.mul(0.16)).clamp(0, 1.28),
            seed,
            relief,
          );
          h.addAssign(face.height);
          t.w.mulAssign(face.occlusion.oneMinus());
        });
      });

      // Fat lobules and cellulite dimpling below r.y = 1.15, modulated by fat depth and `skin.cellulite`.
      const celluliteAmt = relief.skinDetailC.x;
      const thick = smoothstep(11, 42, t.x).mul(celluliteAmt.mul(1.65).add(0.28)).toVar();
      If(thick.greaterThan(0.01).and(r.y.lessThan(1.15)), () => {
        const lower = smoothstep(1.02, 0.84, r.y).mul(smoothstep(0.42, 0.56, r.y));
        const belly = smoothstep(1.15, 1.02, r.y).mul(0.32);
        const zone = lower.max(belly).toVar();
        If(zone.greaterThan(0), () => {
          const lumps = mx_noise_float(r.mul(vec3(46, 38, 46)))
            .mul(0.55)
            .add(mx_noise_float(r.mul(vec3(92, 74, 92)).add(7)).mul(0.45));
          h.addAssign(
            lumps
              .mul(thick)
              .mul(zone)
              .mul(mix(0.35, 1, female))
              .mul(mix(0.45, 1.25, age))
              .mul(0.0018),
          );
        });
      });

      // The navel sits deeper where there is more fat around it.
      If(
        r.z
          .greaterThan(0.1)
          .and(abs(r.x).lessThan(0.04))
          .and(abs(r.y.sub(1.0165)).lessThan(0.04)),
        () => {
          const nx = r.x.div(0.0062);
          const ny = r.y.sub(1.0165).div(0.0078);
          const nd = sq(nx).add(sq(ny));
          const ahead = smoothstep(0.1, 0.13, r.z);
          const bowl = exp(nd.negate()).mul(ahead);
          h.subAssign(bowl.mul(smoothstep(4, 45, t.x).mul(0.0085).add(0.0055)));
          h.addAssign(
            exp(sq(nd.sqrt().sub(1.75).div(0.7)).negate())
              .mul(ahead)
              .mul(0.0006),
          );
        },
      );

      // Bare-chest areola dome (and central dimple for relaxed inverted nipples) tracked per side;
      // the high-poly 3D papilla mesh in nipples.ts anchors directly onto this exact dome height.
      const patch = areolaPatch(relief, r, trunk);
      const isLeft = patch.left;
      If(patch.inside, () => {
        const uv = areolaPlane(relief, isLeft, patch.dx, patch.dy);
        const nipR2 = sq(uv.x).add(sq(uv.y));
        const shape = isLeft.select(relief.reliefLeft, relief.reliefRight).toVar();
        const props = isLeft.select(relief.nippleLeft, relief.nippleRight).toVar();
        const effAreolaR = shape.x;
        const nippleInvert = shape.z;
        const areolaW2 = max(sq(effAreolaR.mul(0.76)), float(0.00008));
        const x = nipR2.div(areolaW2).toVar();
        const q = nipR2.div(sq(props.w)).toVar();
        const collar = shape.w.mul(q).mul(exp(q.oneMinus()));
        const margin = smoothstep(0.16, 1.3, nipR2.div(sq(effAreolaR))).oneMinus();
        const dome = mix(exp(x.negate()).mul(x.mul(0.36).add(1)), margin, 0.3);
        const areolaLift = dome.mul(shape.y).add(collar);
        const invertIndent = exp(nipR2.div(sq(float(0.0052))).negate()).mul(nippleInvert);
        // Subtle raised peri-umbilical rolled lip around a recessed inverted nipple pit (synced 1:1 with nipples.ts).
        const invertLip = nippleInvert.greaterThan(0.0001).select(
          exp(sq(sqrt(nipR2).sub(0.0064).div(0.003)).negate())
            .mul(nippleInvert)
            .mul(0.22),
          float(0),
        );
        // Match the 3D tubercles and smooth-muscle puckering to the skin shader.
        const mont = montgomeryField(uv.x, uv.y, effAreolaR, seed, props.z, cold, arousal, isLeft);
        const pucker = areolaPucker3D(uv.x, uv.y, effAreolaR, seed, cold, arousal, props.y, isLeft);
        h.addAssign(
          areolaLift
            .add(invertLip)
            .add(mont.height)
            .add(pucker)
            .sub(invertIndent)
            .mul(patch.weight),
        );
      });

      // Bare-only anatomical sculpting (uniform-coherent skip when clothed = 1).
      If(bare.greaterThan(0), () => {
        // The two returning surfaces define the cleft. Cutting a second
        // trough into the stationary skin makes a dent even with a gap.
        If(
          bust
            .greaterThan(0)
            .and(trunk.greaterThan(0))
            .and(r.z.greaterThan(0.045))
            .and(r.y.greaterThan(1.06))
            .and(r.y.lessThan(1.36)),
          () => {
            const frontChest = smoothstep(0.045, 0.1, r.z).mul(trunk);

            If(t.z.greaterThan(0.0025), () => {
              const imfCrease = lowerBreastFold(relief, r, patch.center.y, t.z).mul(frontChest);
              const depth = isLeft.select(relief.foldLeft.z, relief.foldRight.z);
              h.subAssign(imfCrease.mul(0.0012).mul(bust).mul(depth).mul(bare));
            });
          },
        );

        // Bare gluteal, pelvic, inguinal, and perianal L4/L5 sculpting (trunk pelvic band only).
        If(trunk.greaterThan(0).and(r.y.greaterThan(0.66)).and(r.y.lessThan(1.02)), () => {
          If(r.z.lessThan(-0.026), () => {
            h.addAssign(gluteRelief(r, gluteFold, gluteDetail).mul(trunk).mul(bare));
          });
          If(
            abs(r.x)
              .lessThan(0.013)
              .and(abs(r.z.sub(VERGE_Z)).lessThan(0.016)),
            () => {
              const { uv, radius, weight } = perinealChart(r);
              h.addAssign(perinealRelief(uv, radius, seed).mul(weight).mul(trunk).mul(bare));
            },
          );

          // Bilateral inguinal V-creases (mons/groin boundary).
          If(r.z.greaterThan(0.055), () => {
            const ingT = r.y.sub(0.768).div(0.155).clamp(0, 1);
            const ingX = mix(float(0.024), float(0.118), ingT);
            const inguinal = exp(sq(abs(r.x).sub(ingX).div(0.0085)).negate())
              .mul(smoothstep(0.76, 0.785, r.y))
              .mul(smoothstep(0.93, 0.88, r.y))
              .mul(smoothstep(0.055, 0.095, r.z))
              .mul(trunk);
            h.subAssign(inguinal.mul(mix(0.002, 0.0028, female)).mul(bare));
          });

          // Fade the upper cushion into the mons. The lower folds are
          // already on the shell. Extruding the thigh here would carry a
          // second ridge around the moving crease when its normal turns.
          If(
            femalePelvis.greaterThan(0).and(r.y.lessThan(0.92)).and(r.z.greaterThan(0.002)),
            () => {
              const majFull = vulvaOuter.x;
              const majSpread = vulvaOuter.y;
              const monsFull = vulvaOuter.z;
              const spread01 = majSpread.sub(0.55).div(0.9).clamp(0, 1);
              const mons = exp(
                sq(r.x.div(0.048))
                  .add(sq(r.y.sub(0.828).div(0.035)))
                  .negate(),
              )
                .mul(smoothstep(0.084, 0.118, r.z))
                .mul(trunk);
              const vulvaZone = majoraMask(r, vulvaOuter.w).mul(trunk);
              const upperPart = smoothstep(0.062, 0.108, r.z).mul(
                max(float(0), majSpread.sub(0.98)),
              );
              const majCenterX = float(0.0114).add(spread01.mul(0.0086)).add(upperPart.mul(0.0044));
              const majWidth = float(0.0106).add(majFull.sub(0.75).clamp(0, 0.8).mul(0.0038));
              // Even, differentiable distance through the centre of the paired cushions.
              const lateral = sqrt(sq(r.x).add(0.00000225));
              const labiaMajora = exp(sq(lateral.sub(majCenterX).div(majWidth)).negate()).mul(
                vulvaZone,
              );
              // Lateral labiocrural (genitofemoral) sulcus framing the outer boundary of each labium majus.
              const sulcusX = majCenterX.add(majWidth.mul(1.48));
              const labioSulcus = exp(sq(lateral.sub(sulcusX).div(0.0065)).negate()).mul(vulvaZone);
              const sulcusDepth = float(0.0024).add(majFull.sub(0.65).clamp(0, 1).mul(0.0014));
              const cushion = mons
                .mul(0.0052)
                .mul(monsFull)
                .add(labiaMajora.mul(0.0066).mul(majFull))
                .sub(labioSulcus.mul(sulcusDepth));
              h.addAssign(cushion.mul(femalePelvis).mul(bare));
            },
          );
        });

        // Bare feet: subtle dorsal extensor tendons on the midfoot.
        If(r.y.lessThan(0.072).and(abs(r.x).greaterThan(0.095)), () => {
          const uFoot = abs(r.x).sub(0.148).div(0.092).clamp(0, 1);
          const isFoot = smoothstep(0.072, 0.055, r.y).mul(smoothstep(0.095, 0.125, abs(r.x)));
          const tendons = sin(uFoot.mul(Math.PI * 10))
            .mul(0.5)
            .add(0.5)
            .mul(smoothstep(0.022, 0.038, r.y))
            .mul(smoothstep(0.0, 0.02, r.z))
            .mul(smoothstep(0.086, 0.066, r.z))
            .mul(isFoot);
          h.addAssign(tendons.mul(0.00075).mul(bare));
        });
      });

      // Cloth bridges fine relief, and its elastic sinks into soft tissue (uniform-coherent skip when bare).
      If(clothed.greaterThan(0), () => {
        const worn = garment(rest, topped);
        const cover = worn.cover.mul(clothed);
        h.assign(mix(h, h.mul(0.3), cover));
        h.addAssign(cover.mul(0.0011));
        h.addAssign(worn.ribbed.mul(0.00032).add(worn.seam.mul(0.00028)).mul(clothed));
        h.subAssign(worn.band.mul(clothed).mul(smoothstep(6, 40, t.x).mul(0.0036).add(0.0005)));
      });
      If(rest.w.greaterThan(0.5), () => {
        const tip = four(weave.finger).element(instanceIndex);
        h.addAssign(smoothstep(1.08, 0.95, max(abs(tip.x), abs(tip.y))).mul(0.00025));
      });

      const openByte = t.w.clamp(0, 1).mul(255).add(0.5).toUint().toFloat();
      traitsBuf.element(instanceIndex).assign(vec4(tissue, h, t.z, openByte));
      return undefined;
    })().compute(weave.count, SURFACE_WG);
  }

  /** The normal, animated folds and fitted attachment follow every displayed pose. */
  private emboss(
    weave: Weave,
    smoothBuf: THREE.StorageBufferAttribute,
    relief: Relief,
    bandMask?: N,
    tier: MeshTier = 0,
    fullRingMask?: N,
    contactOnly = false,
    fineRange?: N,
  ): N {
    const { clothed, expression } = relief;
    const smooth = four(smoothBuf).toReadOnly();
    const restBuf = four(weave.rest).toReadOnly();
    const traitsBuf = four(this.traits).toReadOnly();
    const skinCtrl = four(this.skinControl).toReadOnly();
    const posBuf = four(this.position);
    const ringOffset =
      tier === 2 ? weave.mediumRingOffset! : tier === 1 ? weave.midRingOffset! : weave.ringOffset;
    const ringVert =
      tier === 2 ? weave.mediumRingVert! : tier === 1 ? weave.midRingVert! : weave.ringVert;
    const count = tier === 2 ? weave.mediumCount : tier === 1 ? weave.midCount : weave.count;
    const hasContactPrepass =
      !contactOnly &&
      tier === 0 &&
      weave.mediumRingOffset !== null &&
      weave.mediumRingVert !== null;
    const { currOffset } = this;
    const sq = (a: N) => a.mul(a);
    const writePos = (vIdx: N, val: N) => {
      const dst = posBuf.element(vIdx.add(currOffset));
      dst.x.assign(val.x);
      dst.y.assign(val.y);
      dst.z.assign(val.z);
    };
    const body = Fn(() => {
      const exec = (v: N) => {
        const bandBit =
          bandMask || contactOnly
            ? uint(1)
                .shiftLeft(ringOffset.element(v).shiftRight(uint(28)))
                .toVar()
            : null;
        const run = (allowRelief: N | boolean) => {
          const p = smooth.element(v).toVar();
          const rest = restBuf.element(v).toVar();
          const r = rest.xyz;
          const bare = clothed.oneMinus();
          const trunk = smoothstep(0.55, 0.45, rest.w);
          const traits = traitsBuf.element(v).toVar();
          const h = traits.y.toVar();
          If(
            r.y
              .greaterThan(1.49)
              .and(r.y.lessThan(1.66))
              .and(r.z.greaterThan(0.106))
              .and(rest.w.lessThan(0.5)),
            () => {
              h.addAssign(expressionHeight(r, expression, relief));
            },
          );
          const displaced = p.xyz.toVar();
          // Compute the smooth pre-emboss normal inline only for non-trivial displacements (<=8 storage buffers).
          const hasH = abs(h).greaterThan(1e-6);
          if (allowRelief === true) {
            If(hasH, () => {
              const normal = ringNormal(smooth, v, p.xyz, ringOffset, ringVert, undefined, true);
              displaced.addAssign(normal.mul(h));
            });
          } else if (allowRelief !== false) {
            If(allowRelief.and(hasH), () => {
              const normal = ringNormal(smooth, v, p.xyz, ringOffset, ringVert, undefined, true);
              displaced.addAssign(normal.mul(h));
            });
          }
          // The entire collar follows the cushion. Ease the displacement
          // out across the areolar rim in the same chart as its relief.
          const patch = areolaPatch(relief, r, trunk);
          If(patch.inside, () => {
            const uv = areolaPlane(relief, patch.left, patch.dx, patch.dy);
            const radius = patch.left.select(relief.reliefLeft.x, relief.reliefRight.x);
            const weight = smoothstep(1.45 ** 2, 0.82 ** 2, dot(uv, uv).div(sq(radius)));
            const index = patch.left.select(
              uint(this.model.skinCount + 1),
              uint(this.model.skinCount + 2),
            );
            displaced.addAssign(skinCtrl.element(index).xyz.mul(weight).mul(patch.weight));
          });
          // Subdivision rounds the rim of a compressed patch back off its
          // neighbour. Recover only the measured indentation, stopping at
          // the common tangent. The final normal pass follows this shape.
          // Even a zero-pressure tolerance spreads to neighbours during
          // subdivision. Projecting the stationary sternum onto either side
          // of a moving plane would collapse rows of vertices at the centre.
          If(p.w.greaterThan(0).and(abs(r.x).greaterThan(STERNAL_HALF)), () => {
            const plane = skinCtrl.element(this.model.skinCount).toVar();
            const side = r.x.sign();
            const gap = dot(plane.xyz, displaced).add(plane.w).mul(side).sub(CONTACT_EPSILON);
            const depth = max(0, p.w.sub(CONTACT_EPSILON));
            const free = smoothstep(STERNAL_HALF, 2 * STERNAL_HALF, abs(r.x))
              .mul(smoothstep(0, 0.005, traits.z))
              .mul(smoothstep(0, CONTACT_EPSILON, p.w));
            const travel = min(depth, gap).mul(side).mul(free).div(dot(plane.xyz, plane.xyz));
            displaced.subAssign(plane.xyz.mul(travel));
          });
          placePerineum(
            r,
            displaced,
            h,
            smooth,
            this.floor,
            relief.hipFrame,
            relief.gluteDetail.w,
            bare,
          );
          if (relief.vulvaBed) joinVulva(relief.vulvaBed, r, displaced, bare);
          // The cage carries pressure. Interpolation and fine relief must
          // respect the same ground plane as the two mobile layers.
          displaced.y.assign(max(0, displaced.y));
          writePos(v, displaced);
        };
        if (contactOnly && fullRingMask && bandBit) {
          // Emboss every L0..L2 vertex outside fullRingMask with its refreshed L2 1-ring so
          // hair contact normals and shadow casters stay displaced in inactive bands.
          If(fullRingMask.bitAnd(bandBit).equal(uint(0)), () => {
            run(true);
          });
        } else if (bandMask && bandBit) {
          if (fullRingMask) {
            // Emit `run` once so `joinVulva` binds `bed.rows` once (staying within 8 storage buffers).
            const doRun = uint(0).toVar();
            const doRelief = uint(0).toVar();
            If(fullRingMask.bitAnd(bandBit).notEqual(uint(0)), () => {
              doRun.assign(uint(1));
              doRelief.assign(uint(1));
            }).Else(() => {
              If(bandMask.bitAnd(bandBit).notEqual(uint(0)), () => {
                If(ringComplete(v, ringOffset, ringVert, bandMask), () => {
                  doRun.assign(uint(1));
                  doRelief.assign(uint(1));
                }).Else(() => {
                  // Keep embossContacts' L2-embossed L0..L2 positions; only update L3..L6 outer-halo verts.
                  if (hasContactPrepass) {
                    If(v.greaterThanEqual(uint(weave.mediumCount)), () => {
                      doRun.assign(uint(1));
                    });
                  } else {
                    doRun.assign(uint(1));
                  }
                });
              }).Else(() => {
                if (!hasContactPrepass && weave.mediumCount > 0) {
                  If(v.lessThan(uint(weave.mediumCount)), () => {
                    const sp = smooth.element(v).xyz;
                    writePos(v, vec3(sp.x, max(0, sp.y), sp.z));
                  });
                }
              });
            });
            If(doRun.notEqual(uint(0)), () => {
              run(doRelief.notEqual(uint(0)));
            });
          } else {
            If(bandMask.bitAnd(bandBit).notEqual(uint(0)), () => {
              run(true);
            }).Else(() => {
              if (weave.mediumCount > 0) {
                If(v.lessThan(uint(weave.mediumCount)), () => {
                  const sp = smooth.element(v).xyz;
                  writePos(v, vec3(sp.x, max(0, sp.y), sp.z));
                });
              }
            });
          }
        } else run(true);
      };
      if (fineRange) {
        If(instanceIndex.lessThan(uint(fineRange.w)), () => {
          exec(mapActiveVertex(instanceIndex, weave.mediumCount, fineRange));
        });
      } else exec(instanceIndex);
      return undefined;
    })();
    if (fineRange) {
      const node = body.computeKernel(SURFACE_KERNEL) as unknown as THREE.ComputeNode;
      node.dispatchSize = [Math.ceil(count / 128), 1, 1];
      return node as unknown as N;
    }
    return body.compute(count, SURFACE_WG);
  }
}

// Only the fragment material needs these after fitting. One exact 24-bit
// integer carries depth in 1/128 mm and signed contour in 1/16 mm. The
// separate displacement in traits.y keeps full precision for the mesh.
function packTissue(depthMm: N, contourMetres: N): N {
  const fat = depthMm.mul(128).add(0.5).clamp(0, 65535).floor();
  const height = contourMetres.mul(16000).add(128.5).clamp(0, 255).floor();
  return fat.add(height.mul(65536));
}

/** Unpack at the three corners, before either raster path interpolates. */
export function skinTraits(t: N): N {
  const value = t.x.toUint().toVar();
  const depth = value.bitAnd(65535).toFloat().div(128);
  const contour = value.shiftRight(16).toFloat().sub(128).div(16);
  return vec3(depth, contour, t.z);
}

/** Surface anatomy that shows through thin fat, in millimetres on the template. */
function muscles(r: N, female: N): N {
  const bell = (v: N, width: number) => exp(v.div(width).mul(v.div(width)).negate());
  const x = abs(r.x).toVar();
  const { y, z } = r;
  const h = tsl.float(0).toVar();
  const front = smoothstep(0.02, 0.09, z);
  const back = smoothstep(-0.005, -0.05, z);
  If(y.greaterThan(0.82).and(x.lessThan(0.21)), () => {
    // Rectus abdominis: paired bellies split by the midline and three tendons.
    const wall = bell(x.sub(0.034), 0.03)
      .mul(smoothstep(0.86, 0.95, y))
      .mul(smoothstep(1.215, 1.17, y));
    const dip = (at: number, slope: number) => bell(y.sub(at).sub(x.mul(slope)), 0.0065);
    const tendons = dip(1.052, 0.1).add(dip(1.108, 0.14)).add(dip(1.163, 0.2));
    const midline = bell(x, 0.006)
      .mul(smoothstep(0.98, 1.05, y))
      .mul(smoothstep(1.21, 1.17, y));
    const abdomen = wall.mul(3.4).sub(wall.mul(tendons).mul(4.2)).sub(midline.mul(2.4));
    const semilunar = bell(x.sub(0.071).sub(y.sub(1.08).mul(0.12)), 0.009)
      .mul(smoothstep(0.93, 0.98, y))
      .mul(smoothstep(1.19, 1.15, y))
      .mul(-2.2);
    const iliac = bell(y.sub(0.86).sub(x.mul(0.93)), 0.011)
      .mul(smoothstep(0.045, 0.075, x))
      .mul(smoothstep(0.145, 0.115, x))
      .mul(-2.8);
    const oblique = bell(y.sub(0.885).sub(x.mul(0.93)), 0.024)
      .mul(smoothstep(0.075, 0.105, x))
      .mul(1.8);
    const serratus = sin(y.sub(x.mul(0.8)).mul(210))
      .mul(bell(x.sub(0.145), 0.022))
      .mul(smoothstep(1.1, 1.14, y))
      .mul(smoothstep(1.235, 1.2, y))
      .mul(1.5);
    const male = female.oneMinus();
    const chest = bell(x.sub(0.085), 0.075)
      .mul(bell(y.sub(1.275), 0.055))
      .mul(5.2)
      .mul(male);
    const crease = bell(y.sub(1.2).sub(x.sub(0.03).max(0).mul(0.42)), 0.012)
      .mul(smoothstep(0.012, 0.04, x))
      .mul(smoothstep(0.165, 0.13, x))
      .mul(-3.2)
      .mul(male);
    const sternum = bell(x, 0.011)
      .mul(smoothstep(1.2, 1.23, y))
      .mul(smoothstep(1.37, 1.33, y))
      .mul(-2.2);
    const clavicle = bell(y.sub(1.383).sub(x.mul(0.07)), 0.009)
      .mul(smoothstep(0.02, 0.05, x))
      .mul(smoothstep(0.17, 0.13, x))
      .mul(2.6);
    const ahead = [semilunar, iliac, oblique, serratus, chest, crease, sternum, clavicle];
    h.addAssign(front.mul(ahead.reduce((sum, part) => sum.add(part), abdomen)));
    const spine = bell(x, 0.01)
      .mul(smoothstep(0.96, 1, y))
      .mul(smoothstep(1.36, 1.3, y))
      .mul(-3.4);
    const erector = bell(x.sub(0.033), 0.021)
      .mul(smoothstep(0.95, 1, y))
      .mul(smoothstep(1.25, 1.12, y))
      .mul(3.6);
    const edge = bell(x.sub(0.082).add(y.sub(1.29).mul(0.1)), 0.012)
      .mul(smoothstep(1.2, 1.24, y))
      .mul(smoothstep(1.36, 1.33, y))
      .mul(-1.8);
    const blade = edge.add(
      bell(x.sub(0.115), 0.034)
        .mul(bell(y.sub(1.29), 0.05))
        .mul(3),
    );
    const lat = bell(x.sub(0.125).sub(y.sub(1.16).mul(0.35)), 0.03)
      .mul(smoothstep(1.03, 1.1, y))
      .mul(smoothstep(1.27, 1.2, y))
      .mul(3.4);
    h.addAssign(back.mul(spine.add(erector).add(blade).add(lat)));
  });
  If(x.greaterThan(0.15).and(y.greaterThan(0.98)), () => {
    // Along the arm from the shoulder joint, in the scan's pose.
    const u = x.sub(0.176).mul(0.7).sub(y.sub(1.371).mul(0.714)).toVar();
    const v = x.sub(0.176).mul(0.714).add(y.sub(1.371).mul(0.7)).toVar();
    const w = z.add(0.018);
    const deltoid = bell(u.sub(0.045), 0.055)
      .mul(smoothstep(-0.01, 0.03, v))
      .mul(4.6)
      .sub(
        bell(u.sub(0.118), 0.014)
          .mul(smoothstep(0, 0.02, v))
          .mul(2.2),
      );
    const biceps = bell(u.sub(0.165), 0.05)
      .mul(smoothstep(0.005, 0.035, w))
      .mul(4.4);
    const triceps = bell(u.sub(0.135), 0.06)
      .mul(smoothstep(0, 0.03, w.negate()))
      .mul(3.6);
    const forearm = bell(u.sub(0.315), 0.05)
      .mul(smoothstep(0, 0.025, v))
      .mul(2.8);
    h.addAssign(
      deltoid
        .add(biceps)
        .add(triceps)
        .add(forearm)
        .mul(smoothstep(0.155, 0.19, x)),
    );
  });
  If(y.lessThan(0.86), () => {
    const v = x.sub(tsl.float(0.158).sub(y.sub(0.2).mul(0.075))).toVar();
    const f = smoothstep(0, 0.05, z.sub(0.01));
    const b = smoothstep(0, 0.045, z.add(0.015).negate());
    const medial = bell(v.add(0.034), 0.021)
      .mul(bell(y.sub(0.545), 0.045))
      .mul(4.6);
    const lateral = bell(v.sub(0.04), 0.026)
      .mul(bell(y.sub(0.63), 0.09))
      .mul(3.8);
    const rectus = bell(v, 0.026)
      .mul(bell(y.sub(0.67), 0.1))
      .mul(3);
    const patella = bell(vec3(v, y.sub(0.478), 0).length(), 0.024)
      .mul(2.4)
      .sub(bell(y.sub(0.507), 0.01).mul(bell(v, 0.03)).mul(1.4));
    const shin = bell(v.add(0.008), 0.008)
      .mul(smoothstep(0.12, 0.18, y))
      .mul(smoothstep(0.42, 0.38, y))
      .mul(1.3);
    const ham = bell(v.sub(0.026), 0.02)
      .add(bell(v.add(0.022), 0.02))
      .mul(bell(y.sub(0.62), 0.09))
      .mul(3.2);
    const calf = bell(v.add(0.02), 0.022)
      .mul(bell(y.sub(0.345), 0.06))
      .mul(4.2)
      .add(
        bell(v.sub(0.02), 0.02)
          .mul(bell(y.sub(0.365), 0.05))
          .mul(3.4),
      );
    const tendon = bell(v, 0.009)
      .mul(smoothstep(0.1, 0.14, y))
      .mul(smoothstep(0.24, 0.2, y))
      .mul(2);
    const thigh = f.mul(medial.add(lateral).add(rectus).add(patella).add(shin));
    h.addAssign(thigh.add(b.mul(ham.add(calf).add(tendon))).mul(smoothstep(0.86, 0.79, y)));
  });
  return h.mul(mix(1, 0.62, female));
}

/** Subtle non-athletic skeletal and tendon landmarks (clavicles, jugular notch, neck SCM V,
 * spinal furrow, sacral dimples, patella, Achilles tendon) that soften naturally under fat
 * depth `depthMm` instead of disappearing on non-muscular bodies. Returns millimetres. */
function landmarks(r: N, depthMm: N): N {
  const bell = (v: N, width: number) => exp(v.div(width).mul(v.div(width)).negate());
  const x = abs(r.x).toVar();
  const { y, z } = r;
  const thin = smoothstep(34, 6, depthMm).toVar();
  const h = tsl.float(0).toVar();
  If(thin.greaterThan(0), () => {
    // Neck sternocleidomastoid V-tendons, suprasternal (jugular) notch, and clavicular ridge.
    If(y.greaterThan(1.34).and(y.lessThan(1.5)).and(x.lessThan(0.18)), () => {
      const front = smoothstep(0.015, 0.065, z);
      const notch = bell(x, 0.012)
        .mul(bell(y.sub(1.384), 0.011))
        .mul(-1.6);
      const scmX = float(0.015).add(y.sub(1.385).max(0).mul(0.36));
      const scm = bell(x.sub(scmX), 0.011)
        .mul(smoothstep(1.38, 1.405, y))
        .mul(smoothstep(1.495, 1.455, y))
        .mul(0.85);
      const clav = bell(y.sub(1.384).sub(x.mul(0.065)), 0.0085)
        .mul(smoothstep(0.018, 0.048, x))
        .mul(smoothstep(0.165, 0.125, x))
        .mul(1.25);
      const subClav = bell(y.sub(1.368).sub(x.mul(0.065)), 0.01)
        .mul(smoothstep(0.025, 0.055, x))
        .mul(smoothstep(0.155, 0.12, x))
        .mul(-0.65);
      h.addAssign(front.mul(notch.add(scm).add(clav).add(subClav)));
    });
    // Back thoracic spinous groove and sacral Venus dimples.
    If(y.greaterThan(0.9).and(y.lessThan(1.38)).and(z.lessThan(0)).and(x.lessThan(0.14)), () => {
      const back = smoothstep(-0.01, -0.055, z);
      const furrow = bell(x, 0.012)
        .mul(smoothstep(0.94, 1.02, y))
        .mul(smoothstep(1.37, 1.31, y))
        .mul(-1.1);
      const venus = bell(x.sub(0.041), 0.011)
        .mul(bell(y.sub(0.962), 0.012))
        .mul(-1.15);
      h.addAssign(back.mul(furrow.add(venus)));
    });
    // Natural knee cap prominence, parapatellar hollows, and lower Achilles tendon taper.
    If(y.greaterThan(0.09).and(y.lessThan(0.55)), () => {
      const v = x.sub(tsl.float(0.158).sub(y.sub(0.2).mul(0.075))).toVar();
      const front = smoothstep(0.005, 0.045, z);
      const back = smoothstep(-0.005, -0.045, z);
      const patella = bell(vec3(v, y.sub(0.476), 0).length(), 0.021).mul(1.05);
      const hollow = bell(abs(v).sub(0.027), 0.012)
        .mul(bell(y.sub(0.464), 0.022))
        .mul(-0.75);
      const achilles = bell(v, 0.009)
        .mul(smoothstep(0.095, 0.135, y))
        .mul(smoothstep(0.25, 0.195, y))
        .mul(1.1);
      const achFlank = bell(abs(v).sub(0.019), 0.009)
        .mul(smoothstep(0.095, 0.135, y))
        .mul(smoothstep(0.23, 0.185, y))
        .mul(-0.85);
      h.addAssign(front.mul(patella.add(hollow)).add(back.mul(achilles.add(achFlank))));
    });
  });
  return h.mul(thin);
}
