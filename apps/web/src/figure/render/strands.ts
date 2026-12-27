import * as THREE from "three/webgpu";
import { COLLIDER_CELL } from "../body/collider.ts";
import { type LooseHairPlan, NO_HAIR_LOCK, type Strands } from "../body/groom.ts";
import { blank } from "./blank.ts";
import { HairLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { type Depths, LATE, Sieve } from "./sieve.ts";
import {
  Counted,
  countedMaterial,
  litAt,
  numberAt,
  type Seen,
  shadingMesh,
  sightline,
} from "./visible.ts";

const {
  attribute,
  cameraPosition,
  cos,
  cross,
  float,
  floor,
  Fn,
  If,
  instanceIndex,
  int,
  Loop,
  max,
  min,
  mix,
  modelViewMatrix,
  modelWorldMatrixInverse,
  normalize,
  sin,
  smoothstep,
  storage,
  transformNormalToView,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} = tsl;

export interface Dye {
  root: Uniform<THREE.Vector3>;
  tip: Uniform<THREE.Vector3>;
}

/** Every which strand casts a shadow, and how much thicker, so the few block the light of all. */
export const CASTING = 7;

/** Bounded per-renderer free-list of loose-hair GPU output buffers so rebuilds reuse GPUBuffers without hoarding idle VRAM across aborted edits. */
const MAX_POOLED_HAIR_OUTPUTS = 1;
const hairOutputPool = new WeakMap<THREE.WebGPURenderer, THREE.StorageBufferAttribute[]>();

/** Acquires a pooled output storage attribute for this renderer when a compatible buffer is free, else a new one. */
export function acquireHairOutput(
  renderer: THREE.WebGPURenderer,
  needed: number,
): THREE.StorageBufferAttribute {
  const pool = hairOutputPool.get(renderer);
  if (pool !== undefined && pool.length > 0) {
    let bestIdx = -1;
    let bestCount = Number.POSITIVE_INFINITY;
    const maxAcceptable = Math.max(needed * 2.5, needed + 32_768);
    for (let i = 0; i < pool.length; i++) {
      const cap = pool[i]?.count ?? 0;
      if (cap >= needed && cap <= maxAcceptable && cap < bestCount) {
        bestCount = cap;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const [reused] = pool.splice(bestIdx, 1);
      if (reused !== undefined) return reused;
    }
  }
  return blank(renderer, needed);
}

/** Returns a loose-hair output storage attribute to the renderer's bounded free-list for reuse across rebuilds. */
export function releaseHairOutput(
  renderer: THREE.WebGPURenderer,
  attr: THREE.StorageBufferAttribute,
): void {
  let pool = hairOutputPool.get(renderer);
  if (pool === undefined) {
    pool = [];
    hairOutputPool.set(renderer, pool);
  }
  if (pool.includes(attr)) return;
  if (pool.length >= MAX_POOLED_HAIR_OUTPUTS) pool.shift()?.dispose();
  pool.push(attr);
}

/** Releases all pooled loose-hair output buffers bound to a disposing renderer. */
export function releaseHairBufferPool(renderer: THREE.WebGPURenderer): void {
  hairOutputPool.delete(renderer);
}

/** Expands a compact loose-hair blueprint directly into a GPU `at` storage buffer via compute shader. */
function expandLooseHairGpu(
  renderer: THREE.WebGPURenderer,
  plan: LooseHairPlan,
): { at: THREE.StorageBufferAttribute; own: THREE.StorageBufferAttribute; dispose: () => void } {
  const { count, points, curves, lockBase, strandIds, strandFloats, own, collider, params } = plan;
  const { body, clump, swing, wave, frizz, stiff, curlFactor } = params;
  const [lowX, lowY, lowZ] = collider.low;
  const [sizeX, sizeY, sizeZ] = collider.size;
  const atAttr = acquireHairOutput(renderer, count * points);
  const ownAttr = new THREE.StorageBufferAttribute(own, 4);

  const held = [ownAttr];
  const given = (array: Float32Array | Uint32Array, size: number, type: string): N => {
    const attr = new THREE.StorageBufferAttribute(array, size);
    held.push(attr);
    return storage(attr, type).toReadOnly();
  };
  const curvesBuf = given(curves, 4, "vec4");
  const distBuf = given(collider.distance, 1, "float");
  const idsBuf = given(strandIds, 4, "uvec4");
  const floatsBuf = given(strandFloats, 4, "vec4");
  const ownBuf = storage(ownAttr, "vec4").toReadOnly();
  const outAt = storage(atAttr, "vec4");

  const tight = clump > 0.9;
  const togetherEnd = tight ? 0.12 : 0.75;
  const spread2 = 2 * (tight ? 0.0036 : 0.0025 + 0.004 * (1 - clump));
  const grownEnd = stiff > 0.5 ? 0.02 : 0.075;
  const invWave = (2 * Math.PI) / wave;
  const invP = 1 / (points - 1);
  const invCell = 1 / COLLIDER_CELL;
  const ptsU = uint(points);
  const oneU = uint(1);
  const twoU = uint(2);
  const threeU = uint(3);
  const lockBaseU = uint(lockBase);
  const noLockU = uint(NO_HAIR_LOCK);
  const maxJ = int(points - 2);
  const maxX = int(sizeX - 1);
  const maxY = int(sizeY - 1);
  const maxZ = int(sizeZ - 1);
  const up = int(sizeX);
  const back = int(sizeX * sizeY);

  const pass = Fn(() => {
    const strand = instanceIndex;
    const ids = idsBuf.element(strand).toVar();
    const fBase = strand.mul(threeU);
    const f0 = floatsBuf.element(fBase).toVar();
    const f1 = floatsBuf.element(fBase.add(oneU)).toVar();
    const f2 = floatsBuf.element(fBase.add(twoU)).toVar();
    const own0 = ownBuf.element(strand).x;

    const g0 = ids.x.mul(ptsU).toVar();
    const g1 = ids.y.mul(ptsU).toVar();
    const g2 = ids.z.mul(ptsU).toVar();
    const lockIdx = ids.w;
    const hasLock = lockIdx.notEqual(noLockU);
    const lockStartBase = lockBaseU.add(lockIdx.mul(ptsU).mul(threeU)).toVar();

    const root = f0.xyz;
    const total = f0.w;
    const w0 = f1.x;
    const w1 = f1.y;
    const w2 = float(1).sub(w0).sub(w1);
    const cut = f1.z;
    const depth = f1.w;
    const phase = f2.x;
    const stray = f2.y;
    const dx = f2.z;
    const dy = f2.w;
    const swirl = own0.mul(Math.PI * 2);
    const sinkScale = float(1).sub(depth).mul(body);
    const frizzStray = stray.mul(frizz);
    const strandOutBase = strand.mul(ptsU);

    Loop({ start: uint(0), end: ptsU, type: "uint", condition: "<" }, ({ i: p }: { i: N }) => {
      const u = p.toFloat().mul(invP);
      const s = u.mul(cut);
      const f = s.mul(points - 1);
      const j = min(maxJ, floor(f).toInt()).toVar();
      const frac = f.sub(j.toFloat());
      const ju = j.toUint();

      const i0 = g0.add(ju);
      const i1 = g1.add(ju);
      const i2 = g2.add(ju);
      const d0 = curvesBuf
        .element(i0)
        .xyz.mul(w0)
        .add(curvesBuf.element(i1).xyz.mul(w1))
        .add(curvesBuf.element(i2).xyz.mul(w2));
      const d1 = curvesBuf
        .element(i0.add(oneU))
        .xyz.mul(w0)
        .add(curvesBuf.element(i1.add(oneU)).xyz.mul(w1))
        .add(curvesBuf.element(i2.add(oneU)).xyz.mul(w2));
      const at = root.add(mix(d0, d1, frac)).toVar();

      const m = s.mul(total);
      const sunk = sinkScale.mul(smoothstep(0, 0.07, m)).toVar();
      If(sunk.greaterThan(0), () => {
        const cx = at.x.sub(lowX).mul(invCell);
        const cy = at.y.sub(lowY).mul(invCell);
        const cz = at.z.sub(lowZ).mul(invCell);
        const ci = floor(cx).toInt().toVar();
        const cj = floor(cy).toInt().toVar();
        const ck = floor(cz).toInt().toVar();
        const inside = ci
          .greaterThanEqual(0)
          .and(cj.greaterThanEqual(0))
          .and(ck.greaterThanEqual(0))
          .and(ci.lessThan(maxX))
          .and(cj.lessThan(maxY))
          .and(ck.lessThan(maxZ));
        If(inside, () => {
          const fu = cx.sub(ci.toFloat());
          const fv = cy.sub(cj.toFloat());
          const fw = cz.sub(ck.toFloat());
          const o = ck.mul(sizeY).add(cj).mul(sizeX).add(ci).toVar();
          const a = distBuf.element(o);
          const b = distBuf.element(o.add(1));
          const c = distBuf.element(o.add(up));
          const d = distBuf.element(o.add(up).add(1));
          const e = distBuf.element(o.add(back));
          const ff = distBuf.element(o.add(back).add(1));
          const g = distBuf.element(o.add(back).add(up));
          const h = distBuf.element(o.add(back).add(up).add(1));
          const x00 = mix(a, b, fu);
          const x10 = mix(c, d, fu);
          const x01 = mix(e, ff, fu);
          const x11 = mix(g, h, fu);
          const y0 = mix(x00, x10, fv);
          const y1 = mix(x01, x11, fv);
          const dist = mix(y0, y1, fw).toVar();
          If(dist.lessThan(0.055), () => {
            const gx = mix(mix(b.sub(a), d.sub(c), fv), mix(ff.sub(e), h.sub(g), fv), fw);
            const gy = mix(x10.sub(x00), x11.sub(x01), fw);
            const gz = y1.sub(y0);
            const grad = vec3(gx, gy, gz);
            const gl = grad.length().toVar();
            If(gl.greaterThan(1e-9), () => {
              const push = min(sunk, max(float(0), dist.sub(0.001)));
              at.subAssign(grad.div(gl).mul(push));
            });
          });
        });
      });

      If(hasLock, () => {
        const together = smoothstep(0.02, togetherEnd, tight ? m : s).mul(clump);
        const lo = lockStartBase.add(ju.mul(threeU));
        const mid = mix(curvesBuf.element(lo).xyz, curvesBuf.element(lo.add(threeU)).xyz, frac);
        const lu = curvesBuf.element(lo.add(oneU)).xyz;
        const lw = curvesBuf.element(lo.add(twoU)).xyz;
        const grown = smoothstep(0.006, grownEnd, m);
        const turn = m.mul(invWave).add(phase);
        const wild = frizzStray.mul(smoothstep(0.004, 0.05, m));
        const ca = sin(turn)
          .mul(swing)
          .mul(grown)
          .add(wild.mul(sin(m.mul(38).add(swirl)).add(sin(m.mul(85).add(swirl.mul(3))).mul(0.5))));
        const cb = cos(turn)
          .mul(swing * curlFactor)
          .mul(grown)
          .add(wild.mul(cos(m.mul(45).add(swirl.mul(2))).add(cos(m.mul(78).add(swirl)).mul(0.5))));
        const gathered = mid.add(lu.mul(dx).add(lw.mul(dy)).mul(spread2));
        at.assign(mix(at, gathered, together).add(lw.mul(ca)).add(lu.mul(cb)));
      });

      outAt.element(strandOutBase.add(p)).assign(vec4(at, u));
    });
    return undefined;
  })().compute(count);

  void renderer.compute(pass as never);
  const dispose = () => {
    (pass as unknown as THREE.ComputeNode).dispose();
    for (const attr of held) attr.dispose();
    releaseHairOutput(renderer, atAttr);
  };
  return { at: atAttr, own: ownAttr, dispose };
}

export interface HairMeshes extends Seen {
  /** A sparser set of strands, which casts the shadows of all. */
  caster: THREE.Mesh;
  /** Leaves out what does not show, where `counted` is drawn. */
  sieve: Sieve | null;
  /** Conservative local-space bounding box for exact frustum culling of off-screen hair sieves. */
  bounds: THREE.Box3;
  /** Logical visibility controlled by clothing state (e.g. pubic hair hidden when clothed). */
  enabled: boolean;
  /** Updates logical enabled state and applies visibility cleanly with frustum culling. */
  setEnabled(enabled: boolean): void;
  /** Updates per-frame frustum cull state without clobbering logical enabled or shadow caster. */
  setCulled(culled: boolean): void;
  /** Gives back the buffers they are drawn from. */
  dispose: () => void;
}

/** Conservative local-space AABB of explicit CPU strands (`at` packed xyz+u). */
function strandsBounds(at: Float32Array): THREE.Box3 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < at.length; i += 4) {
    const x = at[i]!;
    const y = at[i + 1]!;
    const z = at[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return new THREE.Box3();
  const pad = 0.015;
  return new THREE.Box3(
    new THREE.Vector3(minX - pad, minY - pad, minZ - pad),
    new THREE.Vector3(maxX + pad, maxY + pad, maxZ + pad),
  );
}

/** Conservative local-space AABB of a GPU-expanded loose-hair blueprint. */
function planBounds(plan: LooseHairPlan): THREE.Box3 {
  const { strandFloats, curves, lockBase, params } = plan;
  let rMinX = Infinity;
  let rMinY = Infinity;
  let rMinZ = Infinity;
  let rMaxX = -Infinity;
  let rMaxY = -Infinity;
  let rMaxZ = -Infinity;
  for (let i = 0; i < strandFloats.length; i += 12) {
    const x = strandFloats[i]!;
    const y = strandFloats[i + 1]!;
    const z = strandFloats[i + 2]!;
    if (x < rMinX) rMinX = x;
    if (x > rMaxX) rMaxX = x;
    if (y < rMinY) rMinY = y;
    if (y > rMaxY) rMaxY = y;
    if (z < rMinZ) rMinZ = z;
    if (z > rMaxZ) rMaxZ = z;
  }
  let dMinX = 0;
  let dMinY = 0;
  let dMinZ = 0;
  let dMaxX = 0;
  let dMaxY = 0;
  let dMaxZ = 0;
  const guideFloats = lockBase * 4;
  for (let i = 0; i < guideFloats; i += 4) {
    const dx = curves[i]!;
    const dy = curves[i + 1]!;
    const dz = curves[i + 2]!;
    if (dx < dMinX) dMinX = dx;
    if (dx > dMaxX) dMaxX = dx;
    if (dy < dMinY) dMinY = dy;
    if (dy > dMaxY) dMaxY = dy;
    if (dz < dMinZ) dMinZ = dz;
    if (dz > dMaxZ) dMaxZ = dz;
  }
  let minX = rMinX + dMinX;
  let minY = rMinY + dMinY;
  let minZ = rMinZ + dMinZ;
  let maxX = rMaxX + dMaxX;
  let maxY = rMaxY + dMaxY;
  let maxZ = rMaxZ + dMaxZ;
  // Lock centers in `curves[lockBase..]` are absolute positions (stride 3 vec4s: pos, u, w).
  for (let i = guideFloats; i < curves.length; i += 12) {
    const lx = curves[i]!;
    const ly = curves[i + 1]!;
    const lz = curves[i + 2]!;
    if (lx < minX) minX = lx;
    if (lx > maxX) maxX = lx;
    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
    if (lz < minZ) minZ = lz;
    if (lz > maxZ) maxZ = lz;
  }
  if (!Number.isFinite(minX)) return new THREE.Box3();
  // Generous margin covering swing, frizz, lock spread, and body sink push.
  const pad = 0.06 + params.swing * 2 + params.frizz * 3 + params.body;
  return new THREE.Box3(
    new THREE.Vector3(minX - pad, minY - pad, minZ - pad),
    new THREE.Vector3(maxX + pad, maxY + pad, maxZ + pad),
  );
}

/** The picture of numbers strands are shaded from, and how deep it reaches. */
export interface Counting {
  numbers: N;
  depths: Depths;
}

/** What the light on a pixel of hair depends on. */
interface HairSite {
  /** The way the strand runs, in the body's space. */
  tangent: N;
  /** Its four numbers (`Strands.own`). */
  own: N;
  /** How far along the strand, from 0 to 1. */
  along: N;
  /** Its width as a share of what was drawn. */
  thinned: N;
}

function hairMaterial({ tangent, own, along, thinned }: HairSite, dye: Dye): THREE.NodeMaterial {
  const lit = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });
  const tone = own.x.sub(0.5).mul(0.42).add(own.z.sub(0.5).mul(0.38)).add(1);
  const colour = mix(dye.root, dye.tip, smoothstep(0.3, 0.92, along))
    .mul(tone)
    .mul(mix(0.82, 1.08, smoothstep(0, 0.6, along)))
    .toVar();
  const shade = own.y
    .pow(1.6)
    .mul(smoothstep(-0.06, 0.16, along).mul(0.55).add(0.45))
    .mul(thinned.mul(0.25).add(0.75))
    .toVar();
  const set = lit as unknown as Record<string, N>;
  set.colorNode = vec4(colour, 1);
  set.roughnessNode = float(1);
  set.specularIntensityNode = float(0);
  const view = transformNormalToView(tangent).normalize().toVar();
  lit.setupLightingModel = () => new HairLighting(view, colour, shade) as never;
  return lit;
}

function buildHairMeshes(
  count: number,
  points: number,
  atAttr: THREE.StorageBufferAttribute,
  ownAttr: THREE.StorageBufferAttribute,
  dye: Dye,
  pixel: Uniform<number>,
  counting: Counting | null,
  bounds: THREE.Box3,
  dispose: () => void,
  sway: Uniform<THREE.Vector3> = uniform(new THREE.Vector3()),
  displace?: (strand: N) => N,
): HairMeshes {
  const at = storage(atAttr, "vec4").toReadOnly();
  const own = storage(ownAttr, "vec4").toReadOnly();
  const corner = attribute("position", "vec3");
  // Read, not written into the shaders: so all heads and beards share the same few pipelines.
  const each = uniform(points, "uint");
  const read = (strand: N, i: N) => {
    const raw = at.element(strand.mul(int(each)).add(i)).toVar();
    return vec4(raw.xyz.add(sway.mul(raw.w.mul(raw.w))), raw.w);
  };
  const line = (strand: N, i: N) => {
    const raw = read(strand, i).toVar();
    const here = displace ? vec4(raw.xyz.add(displace(strand)), raw.w).toVar() : raw;
    const before = read(strand, max(i.sub(1), 0)).xyz;
    const after = read(strand, min(i.add(1), int(each).sub(1))).xyz;
    return { here, tangent: normalize(after.sub(before).add(vec3(0, -1e-9, 0))).toVar() };
  };
  /** How wide a strand is, and is drawn: never thinner than most of a pixel, or it would flicker between them. */
  const widths = (width: N, along: N, away: N) => {
    const wide = width.mul(smoothstep(1.02, 0.55, along).mul(0.8).add(0.2));
    return { wide, drawn: max(wide, away.mul(pixel).mul(0.72)) };
  };

  /** A corner of the ribbon that faces the eye, on one `side` of a strand's point. */
  const ribbon = (strand: N, i: N, side: N) => {
    const { here, tangent } = line(int(strand), i);
    const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const toEye = eye.sub(here.xyz).toVar();
    const mine = own.element(strand);
    const { wide, drawn } = widths(mine.w, here.w, toEye.length());
    const across = normalize(cross(tangent, toEye));
    return {
      corner: here.xyz.add(across.mul(side).mul(drawn).mul(0.5)),
      site: { tangent, own: mine, along: here.w, thinned: wide.div(drawn) },
    };
  };

  const dark = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const castStrand = int(instanceIndex).mul(CASTING).toVar();
  const castIdx = int(corner.y).toVar();
  const castHere = read(castStrand, castIdx).xyz.toVar();
  const isTip = castIdx.equal(int(each).sub(1));
  const castOther = read(castStrand, isTip.select(max(castIdx.sub(1), 0), castIdx.add(1))).xyz;
  const castTangent = normalize(
    isTip.select(castHere.sub(castOther), castOther.sub(castHere)).add(vec3(0, -1e-9, 0)),
  );
  const turned = normalize(
    cross(
      castTangent,
      instanceIndex
        .mod(2)
        .equal(0)
        .select(vec3(1, 0.2, 0.1), vec3(0.1, 0.2, 1)),
    ).add(vec3(1e-6)),
  );
  const castOrigin = displace ? castHere.add(displace(castStrand)) : castHere;
  (dark as unknown as Record<string, N>).positionNode = castOrigin.add(
    turned.mul(corner.x).mul(own.element(castStrand).w.mul(CASTING * 0.9)),
  );

  const geometry = (instances: number, step = 1) => {
    const pts: number[] = [];
    for (let i = 0; i < points - 1; i += step) pts.push(i);
    pts.push(points - 1);
    const g = new THREE.InstancedBufferGeometry();
    const corners = new Float32Array(6 * pts.length);
    const index: number[] = [];
    for (let k = 0; k < pts.length; k++) {
      const pIdx = pts[k]!;
      corners.set([-1, pIdx, 0, 1, pIdx, 0], 6 * k);
      if (k + 1 < pts.length)
        index.push(2 * k, 2 * k + 1, 2 * k + 2, 2 * k + 1, 2 * k + 3, 2 * k + 2);
    }
    g.setAttribute("position", new THREE.BufferAttribute(corners, 3));
    g.setIndex(index);
    g.instanceCount = instances;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 3);
    return g;
  };
  const make = (g: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = false;
    return mesh;
  };
  const caster = make(geometry(Math.floor(count / CASTING), points >= 24 ? 2 : 1), dark);
  caster.castShadow = true;
  const makeState = (
    shown: THREE.Mesh,
    counted: readonly THREE.Mesh[],
    sieve: Sieve | null,
    cleanup: () => void,
  ): HairMeshes => {
    let enabled = true;
    let culled = false;
    const apply = () => {
      const showView = enabled && !culled;
      shown.visible = showView;
      for (const one of counted) one.visible = showView;
      caster.visible = enabled;
    };
    return {
      shown,
      counted,
      caster,
      sieve,
      bounds,
      get enabled() {
        return enabled;
      },
      setEnabled(next: boolean) {
        enabled = next;
        apply();
      },
      setCulled(next: boolean) {
        if (culled === next) return;
        culled = next;
        apply();
      },
      dispose: cleanup,
    };
  };
  if (counting === null) {
    const { corner: place, site } = ribbon(instanceIndex, int(corner.y), corner.x);
    const lit = hairMaterial(
      {
        tangent: varying(site.tangent, "vTangent"),
        own: varying(site.own, "vStrand"),
        along: varying(site.along, "vAlong"),
        thinned: varying(site.thinned, "vThinned"),
      },
      dye,
    );
    (lit as unknown as Record<string, N>).positionNode = place;
    const shown = make(geometry(count), lit);
    shown.receiveShadow = true;
    return makeState(shown, [], null, dispose);
  }

  const sieve = new Sieve(
    { at: atAttr, own: ownAttr, count, points },
    counting.depths,
    pixel,
    sway,
    displace,
  );
  const { corner: place } = ribbon(
    sieve.piece.div(each),
    int(sieve.piece.mod(each).add(sieve.end)),
    sieve.side,
  );
  const numbered = countedMaterial(
    place,
    varying(sieve.piece, "vPiece").setInterpolation("flat", "first"),
  );
  numbered.side = THREE.DoubleSide;
  const late = new Counted(sieve.late, numbered);
  late.layers.set(LATE);
  const counted = [new Counted(sieve.early, numbered), late];

  // Every piece between two points of a strand has a number.
  const number = numberAt(counting.numbers);
  const [s, i] = [int(number.div(each)).toVar(), int(number.mod(each)).toVar()];
  const [a, b] = [line(s, i), line(s, i.add(1))];
  const from = modelViewMatrix.mul(vec4(a.here.xyz, 1)).xyz.toVar();
  const run = modelViewMatrix.mul(vec4(b.here.xyz, 1)).xyz.sub(from).toVar();
  // Where the pixel's line of sight passes closest to the piece: `t` along it, `deep` along the sight.
  const way = sightline(vec2(0, 0)).toVar();
  const [ww, wr, rr] = [way.dot(way).toVar(), way.dot(run).toVar(), run.dot(run)];
  const [wf, rf] = [way.dot(from).toVar(), run.dot(from)];
  const t = wr
    .mul(wf)
    .sub(ww.mul(rf))
    .div(max(ww.mul(rr).sub(wr.mul(wr)), 1e-14))
    .clamp(0, 1)
    .toVar();
  const seen = way.mul(wr.mul(t).add(wf).div(ww)).toVar();
  const along = mix(a.here.w, b.here.w, t).toVar();
  const mine = own.element(s).toVar();
  const width = widths(mine.w, along, seen.length());
  const lit = hairMaterial(
    {
      tangent: mix(a.tangent, b.tangent, t),
      own: mine,
      along,
      thinned: width.wide.div(width.drawn),
    },
    dye,
  );
  // The ribbon faces the eye as squarely as it can.
  const eyeward = seen.negate();
  (lit as unknown as Record<string, N>).normalNode = normalize(
    eyeward.sub(run.mul(eyeward.dot(run).div(run.dot(run)))),
  );
  return makeState(shadingMesh(lit, litAt(seen)), counted, sieve, () => {
    sieve.dispose();
    dispose();
  });
}

/** A ribbon along every strand that turns to the viewer, and a sparser set that casts the shadows. */
export function hairMeshes(
  strands: Strands,
  dye: Dye,
  pixel: Uniform<number>,
  counting: Counting | null,
  sway?: Uniform<THREE.Vector3>,
  expression?: Uniform<THREE.Vector3>,
): HairMeshes {
  const at = new THREE.StorageBufferAttribute(strands.at, 4);
  const own = new THREE.StorageBufferAttribute(strands.own, 4);
  const bounds = strandsBounds(strands.at);
  let motion: THREE.StorageBufferAttribute | undefined;
  let displace: ((strand: N) => N) | undefined;
  if (strands.facialMotion && expression) {
    motion = new THREE.StorageBufferAttribute(strands.facialMotion, 4);
    const offsets = storage(motion, "vec4").toReadOnly();
    bounds.expandByScalar(0.012);
    displace = (strand: N) => {
      const base = int(strand).mul(3);
      return offsets
        .element(base)
        .xyz.mul(expression.x)
        .add(offsets.element(base.add(1)).xyz.mul(expression.y))
        .add(offsets.element(base.add(2)).xyz.mul(expression.z));
    };
  }
  return buildHairMeshes(
    strands.count,
    strands.points,
    at,
    own,
    dye,
    pixel,
    counting,
    bounds,
    () => {
      at.dispose();
      own.dispose();
      motion?.dispose();
    },
    sway,
    displace,
  );
}

/** Expands a compact loose-hair blueprint on the GPU and returns its ribbon, shadow-caster meshes, and compute cleanup. */
export function hairMeshesFromPlan(
  renderer: THREE.WebGPURenderer,
  plan: LooseHairPlan,
  dye: Dye,
  pixel: Uniform<number>,
  counting: Counting | null,
  sway?: Uniform<THREE.Vector3>,
): HairMeshes {
  const { at, own, dispose } = expandLooseHairGpu(renderer, plan);
  return buildHairMeshes(
    plan.count,
    plan.points,
    at,
    own,
    dye,
    pixel,
    counting,
    planBounds(plan),
    dispose,
    sway,
  );
}
