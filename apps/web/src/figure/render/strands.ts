import * as THREE from "three/webgpu";
import { COLLIDER_CELL } from "../body/collider.ts";
import { type LooseHairPlan, NO_HAIR_LOCK, type Strands } from "../body/groom.ts";
import { HairLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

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
  modelWorldMatrixInverse,
  normalize,
  sin,
  smoothstep,
  storage,
  transformNormalToView,
  uint,
  varying,
  vec3,
  vec4,
} = tsl;

export interface Dye {
  root: Uniform<THREE.Vector3>;
  tip: Uniform<THREE.Vector3>;
}

/** Every which strand casts a shadow, and how much thicker, so the few block the light of all. */
const CASTING = 7;

/** Bounded per-renderer free-list of loose-hair GPU output buffers so rebuilds reuse GPUBuffers with zero CPU reallocation or zero-upload. */
const MAX_POOLED_HAIR_OUTPUTS = 4;
const hairOutputPool = new WeakMap<THREE.WebGPURenderer, THREE.StorageBufferAttribute[]>();

/**
 * Shared grow-on-demand zeroed CPU backing for GPU-only loose-hair output storage attributes.
 * Compute writes GPU storage directly and never mutates CPU bytes, so distinct attributes on
 * fresh renderers or simultaneous sitters safely share read-only zeroed views without reallocating.
 */
let sharedZeroBacking: Float32Array<ArrayBuffer> | null = null;

function zeroHairView(floats: number): Float32Array<ArrayBuffer> {
  if (sharedZeroBacking === null || sharedZeroBacking.length < floats) {
    sharedZeroBacking = new Float32Array(floats);
  }
  return sharedZeroBacking.subarray(0, floats);
}

/** Releases the shared zeroed CPU backing on tab pagehide. */
export function clearSharedHairBacking(): void {
  sharedZeroBacking = null;
}

/** Acquires a pooled output storage attribute for this renderer when a compatible buffer is free, else binds a shared zeroed view. */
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
  return new THREE.StorageBufferAttribute(zeroHairView(4 * needed), 4);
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
  if (pool.length >= MAX_POOLED_HAIR_OUTPUTS) pool.shift();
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

  const curvesBuf = storage(new THREE.StorageBufferAttribute(curves, 4), "vec4").toReadOnly();
  const distBuf = storage(
    new THREE.StorageBufferAttribute(collider.distance, 1),
    "float",
  ).toReadOnly();
  const idsBuf = storage(new THREE.StorageBufferAttribute(strandIds, 4), "uvec4").toReadOnly();
  const floatsBuf = storage(new THREE.StorageBufferAttribute(strandFloats, 4), "vec4").toReadOnly();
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
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const disposable = pass as unknown as { dispose?: () => void };
    disposable.dispose?.();
    releaseHairOutput(renderer, atAttr);
  };
  return { at: atAttr, own: ownAttr, dispose };
}

function buildHairMeshes(
  count: number,
  points: number,
  atAttr: THREE.StorageBufferAttribute,
  ownAttr: THREE.StorageBufferAttribute,
  dye: Dye,
  pixel: Uniform<number>,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  const at = storage(atAttr, "vec4").toReadOnly();
  const own = storage(ownAttr, "vec4").toReadOnly();
  const corner = attribute("position", "vec3");
  const segment = int(corner.y);
  const read = (strand: N, i: N) => at.element(strand.mul(points).add(i));
  const line = (strand: N) => {
    const here = read(strand, segment).toVar();
    const before = read(strand, max(segment.sub(1), 0)).xyz;
    const after = read(strand, min(segment.add(1), points - 1)).xyz;
    return { here, tangent: normalize(after.sub(before).add(vec3(0, -1e-9, 0))).toVar() };
  };

  const lit = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });
  const strand = own.element(instanceIndex);
  const { here, tangent } = line(int(instanceIndex));
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const toEye = eye.sub(here.xyz).toVar();
  const side = normalize(cross(tangent, toEye));
  const taper = smoothstep(1.02, 0.55, here.w).mul(0.8).add(0.2);
  const wide = strand.w.mul(taper);
  // Never thinner than most of a pixel: finer strands would flicker between them.
  const drawn = max(wide, toEye.length().mul(pixel).mul(0.72));
  const set = lit as unknown as Record<string, N>;
  set.positionNode = here.xyz.add(side.mul(corner.x).mul(drawn).mul(0.5));
  const t = varying(tangent, "vTangent");
  const own4 = varying(strand, "vStrand");
  const along = varying(here.w, "vAlong");
  const thinned = varying(wide.div(drawn), "vThinned");
  const tone = own4.x.sub(0.5).mul(0.42).add(own4.z.sub(0.5).mul(0.38)).add(1);
  const colour = mix(dye.root, dye.tip, smoothstep(0.3, 0.92, along))
    .mul(tone)
    .mul(mix(0.82, 1.08, smoothstep(0, 0.6, along)))
    .toVar();
  const shade = own4.y
    .pow(1.6)
    .mul(smoothstep(-0.06, 0.16, along).mul(0.55).add(0.45))
    .mul(thinned.mul(0.25).add(0.75));
  set.colorNode = vec4(colour, 1);
  set.roughnessNode = float(1);
  set.specularIntensityNode = float(0);
  const view = transformNormalToView(t).normalize().toVar();
  lit.setupLightingModel = () => new HairLighting(view, colour, shade) as never;

  const dark = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const cast = line(int(instanceIndex).mul(CASTING));
  const turned = normalize(
    cross(
      cast.tangent,
      instanceIndex
        .mod(2)
        .equal(0)
        .select(vec3(1, 0.2, 0.1), vec3(0.1, 0.2, 1)),
    ).add(vec3(1e-6)),
  );
  (dark as unknown as Record<string, N>).positionNode = cast.here.xyz.add(
    turned.mul(corner.x).mul(own.element(int(instanceIndex).mul(CASTING)).w.mul(CASTING * 0.9)),
  );

  const geometry = (instances: number) => {
    const g = new THREE.InstancedBufferGeometry();
    const corners = new Float32Array(6 * points);
    const index: number[] = [];
    for (let i = 0; i < points; i++) {
      corners.set([-1, i, 0, 1, i, 0], 6 * i);
      if (i + 1 < points) index.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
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
  const front = make(geometry(count), lit);
  front.receiveShadow = true;
  const caster = make(geometry(Math.floor(count / CASTING)), dark);
  caster.castShadow = true;
  return { shown: front, caster };
}

/** A ribbon along every strand that turns to the viewer, and a sparser set that casts the shadows. */
export function hairMeshes(
  strands: Strands,
  dye: Dye,
  pixel: Uniform<number>,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  return buildHairMeshes(
    strands.count,
    strands.points,
    new THREE.StorageBufferAttribute(strands.at, 4),
    new THREE.StorageBufferAttribute(strands.own, 4),
    dye,
    pixel,
  );
}

/** Expands a compact loose-hair blueprint on the GPU and returns its ribbon, shadow-caster meshes, and compute cleanup. */
export function hairMeshesFromPlan(
  renderer: THREE.WebGPURenderer,
  plan: LooseHairPlan,
  dye: Dye,
  pixel: Uniform<number>,
): { shown: THREE.Mesh; caster: THREE.Mesh; dispose: () => void } {
  const { at, own, dispose } = expandLooseHairGpu(renderer, plan);
  return { ...buildHairMeshes(plan.count, plan.points, at, own, dye, pixel), dispose };
}
