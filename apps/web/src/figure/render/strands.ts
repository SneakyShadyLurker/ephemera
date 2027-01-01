import type { FigureHair } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { Grid } from "../body/collider.ts";
import type { GroomedHair } from "../body/groom.ts";
import { FACIAL_ACTIONS } from "../body/model.ts";
import type { Strands } from "../body/plant.ts";
import { blank } from "./blank.ts";
import { finishClay } from "./clay.ts";
import { type FacialDrive, facialOffset } from "./facial.ts";
import { HairDynamics } from "./hair.ts";
import { HairLighting, StudioLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { openness, type Shelter, shelter, sheltered } from "./shelter.ts";
import { type Depths, LATE, Sieve } from "./sieve.ts";
import type { Surface } from "./surface.ts";
import {
  Counted,
  countedMaterial,
  litAt,
  marks,
  numberAt,
  type Seen,
  shadingMesh,
  sightline,
} from "./visible.ts";

const {
  attribute,
  cameraPosition,
  cross,
  float,
  Fn,
  fract,
  cameraWorldMatrix,
  Loop,
  If,
  instanceIndex,
  int,
  log2,
  max,
  min,
  mix,
  modelViewMatrix,
  modelWorldMatrixInverse,
  normalize,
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

/** Bounded per-renderer free-list of scalp-hair GPU output buffers so rebuilds reuse GPUBuffers without hoarding idle VRAM across aborted edits. */
const MAX_POOLED_HAIR_OUTPUTS = 1;
const hairOutputPool = new WeakMap<THREE.WebGPURenderer, THREE.StorageBufferAttribute[]>();

/** Acquires a pooled output storage attribute for this renderer when a compatible buffer is free, else a new one. */
function acquireHairOutput(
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

/** Returns a scalp-hair output storage attribute to the renderer's bounded free-list for reuse across rebuilds. */
function releaseHairOutput(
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

/** Releases all pooled scalp-hair output buffers bound to a disposing renderer. */
export function releaseHairBufferPool(renderer: THREE.WebGPURenderer): void {
  hairOutputPool.delete(renderer);
}

export interface HairMeshes extends Seen {
  /** A sparser set of strands, which casts the shadows of all. */
  caster: THREE.Mesh;
  /** Leaves out what does not show, where `counted` is drawn. */
  sieve: Sieve | null;
  /** Conservative local-space bounding box for exact frustum culling of off-screen hair sieves. */
  bounds: THREE.Box3;
  /** Uploads updated static strand positions in place and refreshes bounds (used on pelvic state switches). */
  updatePositions?: () => void;
  /** Logical visibility controlled by clothing state (e.g. pubic hair hidden when clothed). */
  enabled: boolean;
  /** Updates logical enabled state and applies visibility cleanly with frustum culling. */
  setEnabled(enabled: boolean): void;
  /** Updates per-frame frustum cull state without clobbering logical enabled or shadow caster. */
  setCulled(culled: boolean): void;
  /** Works out once, where the strands stand by now, how open they lie to the room. */
  shelter: Shelter;
  /** Gives back the buffers they are drawn from. */
  dispose: () => void;
}

/** Conservative local-space AABB of explicit CPU strands (`at` packed xyz+u), skipping inactive zero-width strands. */
function strandsBounds(at: Float32Array, own?: Float32Array, points?: number): THREE.Box3 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  if (own !== undefined && points !== undefined) {
    const stride = 4 * points;
    const count = own.length / 4;
    for (let s = 0; s < count; s++) {
      if (own[4 * s + 3]! <= 0) continue;
      const base = s * stride;
      for (let p = 0; p < points; p++) {
        const i = base + 4 * p;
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
    }
  } else {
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
  }
  if (!Number.isFinite(minX)) return new THREE.Box3();
  const pad = 0.015;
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
  /** Local strand centre, for motion. */
  point: N;
  /** What the hair around it leaves open to the room (`shelter.ts`). */
  open: N;
}

/** The same lock colour and local wetness must reach both the solid hair
 * and its soft veil. The guide stores the tone between moisture steps. */
function finishOf(own: N, scalp?: HairDynamics) {
  const finish = scalp ? own.z.abs() : own.z;
  const step = scalp ? finish.mul(0.5).add(0.25).floor().toVar() : float(0);
  const local = step.div(127);
  const tone = own.x
    .sub(0.5)
    .mul(0.55)
    .add(finish.sub(step.mul(2)).sub(0.5).mul(0.5))
    .add(1);
  return {
    tone,
    wet: scalp ? max(scalp.wet, local) : float(0),
    roughness: scalp ? scalp.roughness.mul(float(1).sub(local.mul(0.31))) : float(2.1),
  };
}

function hairMaterial(
  { tangent, own, along, open }: HairSite,
  dye: Dye,
  scalp?: HairDynamics,
  veilFast?: { colour: N; logColour: N },
): THREE.NodeMaterial {
  const lit = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });
  const { tone, wet, roughness } = finishOf(own, scalp);
  const colour =
    veilFast?.colour ??
    (() => {
      return (
        mix(dye.root, dye.tip, smoothstep(0.26, 0.93, along))
          .mul(tone)
          // Sun and age bleach the lengths a little.
          .mul(mix(0.86, 1.08, smoothstep(0, 0.75, along)))
          .mul(mix(1, 0.55, wet))
          .clamp(0.001, 0.98)
          .toVar()
      );
    })();
  const set = lit as unknown as Record<string, N>;
  set.colorNode = vec4(colour, 1);
  lit.userData.shadowMode = veilFast ? "hairVeil" : "hair";
  set.roughnessNode = float(0.5);
  set.specularIntensityNode = float(0);
  const view = transformNormalToView(tangent).normalize().toVar();
  const eye = tsl.positionViewDirection;
  const facing = normalize(eye.sub(view.mul(view.dot(eye))).add(vec3(0, 0, 1e-6))).toVar();
  // Light comes in from where the hair is thinnest, which is its outside.
  const outside = transformNormalToView(open.xyz.add(vec3(0, 1e-5, 0))).normalize();
  const normal = normalize(facing.mul(0.55).add(outside)).toVar();
  set.normalNode = normal;
  const towards = modelWorldMatrixInverse
    .mul(cameraWorldMatrix.mul(vec4(normal, 0)))
    .xyz.normalize();
  const share = sheltered(open, towards).toVar();
  const logColour = veilFast?.logColour ?? log2(colour).toVar();
  lit.setupLightingModel = () =>
    new HairLighting({
      tangent: view,
      colour,
      logColour,
      seed: own.x,
      // A beard's hair is coarse and flat, and catches the light less evenly.
      roughness,
      open: share,
    }) as never;
  return lit;
}

/** The integral of the projected fibre over the chosen pixel footprint. */
function coverage(side: N, ratio: N) {
  const offset = varying(side, "vSide").abs();
  const width = varying(ratio, "vWidth");
  return min(width, width.add(1).mul(0.5).mul(offset.oneMinus())).clamp();
}

/** Of fibres finer than a pixel, as many are drawn a whole pixel wide as together cover what
 * all would. Each keeps its lot, whichever pixels it crosses, so it neither sparkles as it
 * moves nor breaks up into dots. The translucent pass gives the edges back their softness. */
function solid(side: N, ratio: N, site: Pick<HairSite, "along" | "own">, scalp: HairDynamics) {
  const width = varying(ratio, "vWidth");
  const offset = varying(side, "vSide").abs().mul(width.add(1));
  const root = smoothstep(scalp.rootFade, 0, site.along);
  const clipped = smoothstep(0.5, 0, site.own.y);
  const lot = fract(site.own.x.mul(37.17))
    .mul(0.84)
    .add(0.028)
    .add(max(root.mul(0.26), clipped.mul(0.48)));
  return offset.lessThan(width.max(1)).and(lot.lessThan(width));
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
  sheltering: Shelter,
  dispose: () => void,
  displace?: (strand: N) => N,
  scalp?: HairDynamics,
  subpixelMinKeep = 0,
): HairMeshes {
  const at = storage(atAttr, "vec4").toReadOnly();
  const open = storage(sheltering.open, "uint").toReadOnly();
  const own = storage(ownAttr, "vec4").toReadOnly();
  const corner = attribute("position", "vec3");
  // Read, not written into the shaders: so all heads and beards share the same few pipelines.
  const each = uniform(points, "uint");
  const widthScale = uniform(1);
  const active = uniform(count, "uint");
  const softMinKeep = uniform(subpixelMinKeep);
  const read = (strand: N, i: N) => at.element(strand.mul(int(each)).add(i));
  const openAt = (strand: N, i: N) => openness(open.element(strand.mul(int(each)).add(i)));
  const line = (strand: N, i: N) => {
    const raw = read(strand, i).toVar();
    const here = displace ? vec4(raw.xyz.add(displace(strand)), raw.w).toVar() : raw;
    const before = read(strand, max(i.sub(1), 0)).xyz;
    const after = read(strand, min(i.add(1), int(each).sub(1))).xyz;
    return { here, tangent: normalize(after.sub(before).add(vec3(0, -1e-9, 0))).toVar() };
  };
  /** A corner of the ribbon that faces the eye, on one `side` of a strand's point. */
  const ribbon = (strand: N, i: N, side: N, filter = 1) => {
    const { here, tangent } = line(int(strand), i);
    const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const toEye = eye.sub(here.xyz).toVar();
    const mine = own.element(strand).toVar();
    const pixelWidth = toEye.length().mul(pixel).mul(filter).toVar();
    const u = scalp ? float(i).div(float(each.sub(1))) : here.w;
    // Cut hair ends bluntly. A beard's hair was never cut and runs to a point.
    const blunt = scalp ? 0.42 : 0.09;
    const taper = smoothstep(1, scalp?.taperAt ?? 0.62, u)
      .mul(1 - blunt)
      .add(blunt);
    const wide = mine.w
      .mul(taper)
      .mul(
        scalp
          ? mix(0.6, 1, smoothstep(0, scalp.rootFade, here.w))
          : mix(0.21, 1, smoothstep(0, 0.058, here.w)),
      )
      .mul(scalp ? widthScale : 1)
      .toVar();
    const ratio = wide.div(pixelWidth).toVar();
    // Coverage-preserving sub-pixel thinning for dense short body/pubic hair: keep every drawn
    // strand >= 0.96 px wide so curves stay silky and continuous (never stippled into dots),
    // while deterministically thinning strand density as hair falls below pixel width at full-body view.
    const keepBody = softMinKeep
      .greaterThan(0)
      .select(
        fract(mine.x.mul(37.17)).lessThan(ratio.div(0.72).clamp(softMinKeep, 1)),
        float(1).greaterThan(0),
      );
    const bodyDrawn = mine.w
      .greaterThan(0)
      .and(keepBody)
      .select(max(wide, pixelWidth.mul(softMinKeep.greaterThan(0).select(0.96, 0.72))), float(0));
    const drawn = scalp
      ? strand.lessThan(active).select(wide.add(pixelWidth), float(0))
      : bodyDrawn;
    const across = normalize(cross(tangent, toEye));
    return {
      corner: here.xyz.add(across.mul(side).mul(drawn).mul(0.5)),
      ratio,
      site: { tangent, own: mine, along: here.w, point: here.xyz },
    };
  };
  /**
   * Analytic solid-threshold ribbon corner for counted scalp hair: clips tapering or root-faded
   * segments to the exact `ratio(t) == lot(along(t))` crossing and draws each passing strand
   * at `max(ratio, 1)` pixels wide (`offset < max(width, 1) && lot < width` in `solid`) so
   * hardware early-Z / TBDR HSR runs without fragment `discard()`.
   */
  const solidCorner = (scalpStyle: NonNullable<typeof scalp>, strand: N, i0: N, end: N, side: N) =>
    Fn(() => {
      const s = int(strand).toVar();
      const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.toVar();
      const mine = own.element(strand).toVar();
      const clipped = smoothstep(0.5, 0, mine.y).mul(0.48).toVar();
      const baseThresh = fract(mine.x.mul(37.17)).mul(0.84).add(0.028).toVar();
      const invSegs = float(1)
        .div(float(each.sub(1)))
        .toVar();
      const threshAt = (along: N) =>
        baseThresh.add(max(smoothstep(scalpStyle.rootFade, 0, along).mul(0.26), clipped));
      // Read the 4 consecutive strand points [i0-1, i0, i0+1, i0+2] once (4 reads instead of 6).
      const i1 = i0.add(1).toVar();
      const lastPt = int(each).sub(1);
      const raw0 = read(s, i0).toVar();
      const raw1 = read(s, i1).toVar();
      const prev0 = read(s, max(i0.sub(1), 0)).xyz;
      const next1 = read(s, min(i0.add(2), lastPt)).xyz;
      const shift = displace ? displace(s).toVar() : null;
      const here0 = shift ? vec4(raw0.xyz.add(shift), raw0.w).toVar() : raw0;
      const here1 = shift ? vec4(raw1.xyz.add(shift), raw1.w).toVar() : raw1;
      const tan0 = normalize(raw1.xyz.sub(prev0).add(vec3(0, -1e-9, 0))).toVar();
      const tan1 = normalize(next1.sub(raw0.xyz).add(vec3(0, -1e-9, 0))).toVar();
      const evalEnd = (idx: N, here: N, tangent: N) => {
        const toEye = eye.sub(here.xyz).toVar();
        const pixelWidth = toEye.length().mul(pixel).toVar();
        const u = float(idx).mul(invSegs);
        const taper = smoothstep(1, scalpStyle.taperAt, u).mul(0.58).add(0.42);
        const wide = mine.w
          .mul(taper)
          .mul(mix(0.6, 1, smoothstep(0, scalpStyle.rootFade, here.w)))
          .mul(widthScale)
          .toVar();
        const ratio = wide.div(pixelWidth).toVar();
        const thresh = threshAt(here.w).toVar();
        const pass = ratio.greaterThan(thresh).toVar();
        return { here: here.xyz, along: here.w, tangent, pixelWidth, ratio, thresh, pass };
      };
      const e0 = evalEnd(i0, here0, tan0);
      const e1 = evalEnd(i1, here1, tan1);
      const isEnd1 = end.equal(uint(1)).toVar();
      const isEnd0 = end.equal(uint(0)).toVar();
      const mPos = isEnd1.select(e1.here, e0.here);
      const oPos = isEnd1.select(e0.here, e1.here);
      const mAlong = isEnd1.select(e1.along, e0.along);
      const oAlong = isEnd1.select(e0.along, e1.along);
      const mTan = isEnd1.select(e1.tangent, e0.tangent);
      const oTan = isEnd1.select(e0.tangent, e1.tangent);
      const mPx = isEnd1.select(e1.pixelWidth, e0.pixelWidth);
      const oPx = isEnd1.select(e0.pixelWidth, e1.pixelWidth);
      const mRatio = isEnd1.select(e1.ratio, e0.ratio);
      const oRatio = isEnd1.select(e0.ratio, e1.ratio);
      const mThresh = isEnd1.select(e1.thresh, e0.thresh);
      const oThresh = isEnd1.select(e0.thresh, e1.thresh);
      const mPass = isEnd1.and(e1.pass).or(isEnd0.and(e0.pass)).toVar();
      const oPass = isEnd1.and(e0.pass).or(isEnd0.and(e1.pass)).toVar();
      const pos = mPos.toVar();
      const tan = mTan.toVar();
      const halfWidth = float(0).toVar();
      If(strand.lessThan(active), () => {
        If(mPass, () => {
          halfWidth.assign(mPx.mul(max(mRatio, float(1))).mul(0.5));
        }).Else(() => {
          If(oPass, () => {
            const tCross = float(0).toVar();
            If(oThresh.equal(mThresh), () => {
              // Constant threshold (all tapering/mid segments): solve raw ratio(t) == lot.
              tCross.assign(oRatio.sub(oThresh).div(oRatio.sub(mRatio).max(1e-6)).clamp(0, 1));
            }).Else(() => {
              // Nonlinear root-fade crossing: bisect exact ratio(t) > lot(along(t)) in 8 steps.
              const lo = float(0).toVar();
              const hi = float(1).toVar();
              Loop({ start: uint(0), end: uint(8), type: "uint", condition: "<" }, () => {
                const mid = lo.add(hi).mul(0.5).toVar();
                const rMid = mix(oRatio, mRatio, mid).toVar();
                const thMid = threshAt(mix(oAlong, mAlong, mid)).toVar();
                const ok = rMid.greaterThan(thMid);
                lo.assign(ok.select(mid, lo));
                hi.assign(ok.select(hi, mid));
              });
              tCross.assign(lo.add(hi).mul(0.5));
            });
            pos.assign(mix(oPos, mPos, tCross));
            tan.assign(normalize(mix(oTan, mTan, tCross).add(vec3(0, -1e-9, 0))));
            const pxCross = mix(oPx, mPx, tCross);
            const rCross = mix(oRatio, mRatio, tCross);
            halfWidth.assign(pxCross.mul(max(rCross, float(1))).mul(0.5));
          });
        });
      });
      const across = normalize(cross(tan, eye.sub(pos)));
      return pos.add(across.mul(side).mul(halfWidth));
    })();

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
  const tip = smoothstep(1, 0.66, float(castIdx).div(float(each.sub(1))));
  const proxy = own.element(castStrand);
  // A sparse edge blocks less sunlight than a full seven-fibre bundle.
  const casting = scalp
    ? proxy.z
        .greaterThan(0)
        .select(
          proxy.w.mul(CASTING * 0.29).mul(smoothstep(0.39, 0.095, openAt(castStrand, castIdx).w)),
          float(0),
        )
    : proxy.w.mul(CASTING * 0.9);
  (dark as unknown as Record<string, N>).positionNode = castOrigin.add(
    turned
      .mul(corner.x)
      .mul(casting)
      .mul(mix(0.07, 1, tip)),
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
  const make = (g: THREE.InstancedBufferGeometry, material: THREE.Material) => {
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
      shelter: sheltering,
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
      dispose: () => {
        sheltering.dispose();
        cleanup();
      },
    };
  };
  const forward = (stride: number, blend = false) => {
    const strand = instanceIndex.mul(stride);
    const side = corner.x;
    // Broaden sub-pixel coverage on the translucent layer, keeping its integral.
    const ribbonSite = ribbon(strand, int(corner.y), side, blend ? 1.6 : 1);
    const { corner: place, ratio, site } = ribbonSite;
    const interpolated = {
      tangent: varying(site.tangent, "vTangent"),
      own: varying(site.own, "vStrand"),
      along: varying(site.along, "vAlong"),
      point: varying(site.point, "vLocal"),
      open: varying(openAt(int(strand), int(corner.y)), "vOpen"),
    };
    const lit = hairMaterial(interpolated, dye, scalp);
    if (scalp && blend) {
      lit.transparent = true;
      lit.forceSinglePass = true;
      lit.depthWrite = false;
      lit.depthFunc = THREE.LessDepth;
      lit.opacityNode = coverage(side, ratio).mul(Math.min(stride, 4)).min(0.54) as never;
    } else if (scalp) {
      lit.maskNode = solid(side, ratio, interpolated, scalp) as never;
      lit.mrtNode = scalp.motion(
        varying(strand, "vId").setInterpolation("flat", "first"),
        interpolated.along,
        interpolated.point,
      );
    }
    lit.positionNode = place as never;
    const mesh = make(geometry(Math.floor(count / stride)), lit);
    mesh.receiveShadow = true;
    return mesh;
  };
  // The roots are already randomly ordered. Use a stable prefix and compensate
  // projected width as a head falls below about 260 pixels across.
  // At a band or a woven tail every guide crosses the same small area.
  const stride = scalp?.gathered ? 5 : 2;
  const wantsVeil = scalp !== undefined && !scalp.cropped;
  const scale = (mesh: THREE.Mesh, sieve: Sieve | null, forwardVeil: THREE.Mesh | null) => {
    if (!scalp) return;
    const centre = bounds.getCenter(new THREE.Vector3());
    const world = new THREE.Vector3();
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      const distance = world
        .copy(centre)
        .applyMatrix4(mesh.matrixWorld)
        .distanceTo(camera.position);
      const fraction = Math.min(1, Math.max(0.16, 0.00052 / (distance * pixel.value)));
      const show = Math.ceil(count * fraction);
      active.value = show;
      widthScale.value = (count / show) ** 0.91;
      if (sieve) sieve.limit(show);
      else (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = show;
      if (forwardVeil) {
        (forwardVeil.geometry as THREE.InstancedBufferGeometry).instanceCount = Math.floor(
          show / stride,
        );
      }
    };
  };
  // On very short stubble there is little overdraw and no solid interior.
  if (counting === null || scalp?.cropped) {
    const shown = forward(1, scalp?.cropped);
    const forwardVeil = wantsVeil ? forward(stride, true) : null;
    if (forwardVeil) shown.add(forwardVeil);
    scale(shown, null, forwardVeil);
    return makeState(shown, [], null, dispose);
  }

  const sieve = new Sieve(
    { at: atAttr, own: ownAttr, count, points },
    counting.depths,
    pixel,
    displace,
    scalp ? widthScale : undefined,
    wantsVeil ? stride : undefined,
    scalp ? { taperAt: scalp.taperAt, rootFade: scalp.rootFade } : undefined,
  );
  const makeNumbered = (piece: N) => {
    const strand = piece.div(each);
    const i0 = int(piece.mod(each));
    const cornerPos = scalp
      ? solidCorner(scalp, strand, i0, sieve.end, sieve.side)
      : ribbon(strand, i0.add(int(sieve.end)), sieve.side, 1).corner;
    const mat = countedMaterial(
      cornerPos,
      varying(piece, "vPiece").setInterpolation("flat", "first"),
    );
    mat.side = THREE.DoubleSide;
    return mat;
  };
  const early = new Counted(sieve.early, makeNumbered(sieve.earlyPiece));
  const late = new Counted(sieve.late, makeNumbered(sieve.latePiece));
  // Layer 0 replays previous-frame late pieces before sieve.pass; layer LATE adds newly visible ones after.
  late.layers.set(0);
  late.layers.enable(LATE);
  scale(early, sieve, null);
  const counted = [early, late];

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
  const point = mix(a.here.xyz, b.here.xyz, t).toVar();
  const lit = hairMaterial(
    {
      tangent: mix(a.tangent, b.tangent, t),
      own: mine,
      along,
      point,
      open: mix(openAt(s, i), openAt(s, i.add(1)), t),
    },
    dye,
    scalp,
  );
  if (scalp) lit.mrtNode = scalp.motion(s, along, point);
  const shown = shadingMesh(lit, litAt(seen));
  // A sparse second layer softens fine edges in front of the opaque depth, culled by the same Hi-Z sieve.
  if (wantsVeil && sieve.veil && sieve.veilPiece) {
    const veilStrand = sieve.veilPiece.div(each);
    const veilIdx = int(sieve.veilPiece.mod(each).add(sieve.end));
    const veilRibbon = ribbon(veilStrand, veilIdx, sieve.side, 1.6);
    const { own: vOwn, along: vAlong, point: vPoint } = veilRibbon.site;
    const { tone: vTone, wet: vWet } = finishOf(vOwn, scalp);
    // Hoist smooth per-vertex hair colour out of overdrawn veil fragments.
    const vColour = mix(dye.root, dye.tip, smoothstep(0.26, 0.93, vAlong))
      .mul(vTone)
      .mul(mix(0.86, 1.08, smoothstep(0, 0.75, vAlong)))
      .mul(mix(1, 0.55, vWet))
      .clamp(0.001, 0.98);
    const interpolated = {
      tangent: varying(veilRibbon.site.tangent, "vTangent"),
      own: varying(vOwn, "vStrand"),
      along: varying(vAlong, "vAlong"),
      point: varying(vPoint, "vLocal"),
      open: varying(openAt(int(veilStrand), veilIdx), "vOpen"),
    };
    const veilMat = hairMaterial(interpolated, dye, scalp, {
      colour: varying(vColour, "vVeilCol").toVar(),
      logColour: varying(log2(vColour), "vVeilLogCol").toVar(),
    });
    veilMat.transparent = true;
    veilMat.alphaTest = 0.015;
    veilMat.forceSinglePass = true;
    veilMat.depthWrite = false;
    veilMat.depthFunc = THREE.LessDepth;
    veilMat.opacityNode = coverage(sieve.side, veilRibbon.ratio)
      .mul(Math.min(stride, 4))
      .min(0.54) as never;
    veilMat.positionNode = veilRibbon.corner as never;
    const veilMesh = new THREE.Mesh(sieve.veil, veilMat);
    veilMesh.frustumCulled = false;
    veilMesh.receiveShadow = true;
    shown.add(veilMesh);
  }
  return makeState(shown, counted, sieve, () => {
    sieve.dispose();
    dispose();
  });
}

/** A ribbon along every strand that turns to the viewer, and a sparser set that casts the shadows. */
export function hairMeshes(
  renderer: THREE.WebGPURenderer,
  strands: Strands,
  dye: Dye,
  pixel: Uniform<number>,
  counting: Counting | null,
  {
    drive,
    skull,
    subpixelMinKeep = 0,
  }: { drive?: FacialDrive; skull?: Grid | undefined; subpixelMinKeep?: number } = {},
): HairMeshes {
  const at = new THREE.StorageBufferAttribute(strands.at, 4);
  const own = new THREE.StorageBufferAttribute(strands.own, 4);
  const bounds = strandsBounds(strands.at, strands.own, strands.points);
  const sheltering = shelter(renderer, at, own, strands.count, strands.points, bounds, skull);
  let motion: THREE.StorageBufferAttribute | undefined;
  let displace: ((strand: N) => N) | undefined;
  if (strands.facialMotion && drive) {
    motion = new THREE.StorageBufferAttribute(strands.facialMotion, 4);
    const offsets = storage(motion, "vec4").toReadOnly();
    bounds.expandByScalar(0.012);
    displace = (strand: N) => {
      return facialOffset(offsets, int(strand).mul(FACIAL_ACTIONS), drive);
    };
  }
  const meshes = buildHairMeshes(
    strands.count,
    strands.points,
    at,
    own,
    dye,
    pixel,
    counting,
    bounds,
    sheltering,
    () => {
      at.dispose();
      own.dispose();
      motion?.dispose();
    },
    displace,
    undefined,
    subpixelMinKeep,
  );
  meshes.updatePositions = () => {
    at.needsUpdate = true;
    own.needsUpdate = true;
    bounds.copy(strandsBounds(strands.at, strands.own, strands.points));
    if (motion) bounds.expandByScalar(0.012);
  };
  return meshes;
}

/** Fit, solve and draw all scalp styles through one buffer and one pose clock. */
export function scalpMeshes(
  renderer: THREE.WebGPURenderer,
  plan: GroomedHair,
  hair: FigureHair,
  surface: Surface,
  dye: Dye,
  pixel: Uniform<number>,
  counting: Counting | null,
  clay: boolean,
) {
  const { count, points } = plan;
  const at = acquireHairOutput(renderer, count * points);
  const own = new THREE.StorageBufferAttribute(plan.own, 4);
  const bounds = strandsBounds(plan.locks);
  const dynamics = new HairDynamics(renderer, plan, hair, bounds, surface, at, own);
  const sheltering = shelter(renderer, at, own, count, points, bounds, plan.skull);
  // Match the excursion bound in the integration pass, plus flyaways.
  bounds.expandByScalar(Math.min(0.36, hair.length + 0.025));
  const meshes = buildHairMeshes(
    count,
    points,
    at,
    own,
    dye,
    pixel,
    counting,
    bounds,
    sheltering,
    () => {
      dynamics.dispose();
      own.dispose();
      releaseHairOutput(renderer, at);
    },
    undefined,
    dynamics,
  );
  for (const { at, axis, radius, clip } of plan.bands) {
    const velvet = new THREE.MeshPhysicalNodeMaterial(
      clip
        ? { color: 0xaa834a, metalness: 0.78, roughness: 0.32 }
        : { color: 0x30252b, roughness: 0.87 },
    );
    if (clay) finishClay(velvet);
    else velvet.setupLightingModel = () => new StudioLighting(null, false) as never;
    marks(velvet);
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(radius, clip ? 0.0016 : 0.0038, 10, 32),
      velvet,
    );
    band.position.set(...at);
    band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...axis));
    if (clip) band.scale.y = 0.38;
    else band.scale.z = 1.38;
    band.receiveShadow = true;
    meshes.shown.add(band);
  }
  return { meshes, dynamics };
}
