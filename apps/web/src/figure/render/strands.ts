import type { FigureHair } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { Grid } from "../body/collider.ts";
import type { GroomedHair } from "../body/groom.ts";
import type { Strands } from "../body/plant.ts";
import { blank } from "./blank.ts";
import { finishClay } from "./clay.ts";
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
  instanceIndex,
  int,
  max,
  min,
  mix,
  modelViewMatrix,
  modelWorldMatrixInverse,
  normalize,
  smoothstep,
  storage,
  transformNormalToView,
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

/** Returns a scalp-hair output storage attribute to the renderer's bounded free-list for reuse across rebuilds. */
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

function hairMaterial(
  { tangent, own, along, open }: HairSite,
  dye: Dye,
  scalp?: HairDynamics,
): THREE.NodeMaterial {
  const lit = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });
  const tone = own.x.sub(0.5).mul(0.55).add(own.z.sub(0.5).mul(0.5)).add(1);
  const wet = scalp?.wet ?? float(0);
  const colour = mix(dye.root, dye.tip, smoothstep(0.26, 0.93, along))
    .mul(tone)
    // Sun and age bleach the lengths a little.
    .mul(mix(0.86, 1.08, smoothstep(0, 0.75, along)))
    .mul(mix(1, 0.55, wet))
    .clamp(0.001, 0.98)
    .toVar();
  const set = lit as unknown as Record<string, N>;
  set.colorNode = vec4(colour, 1);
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
  lit.setupLightingModel = () =>
    new HairLighting({
      tangent: view,
      colour,
      seed: own.x,
      // A beard's hair is coarse and flat, and catches the light less evenly.
      roughness: scalp?.roughness ?? float(2.1),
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
): HairMeshes {
  const at = storage(atAttr, "vec4").toReadOnly();
  const open = storage(sheltering.open, "uint").toReadOnly();
  const own = storage(ownAttr, "vec4").toReadOnly();
  const corner = attribute("position", "vec3");
  // Read, not written into the shaders: so all heads and beards share the same few pipelines.
  const each = uniform(points, "uint");
  const widthScale = uniform(1);
  const active = uniform(count, "uint");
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
    const mine = own.element(strand);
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
      .mul(scalp ? widthScale : 1);
    const drawn = scalp
      ? strand.lessThan(active).select(wide.add(pixelWidth), float(0))
      : max(wide, pixelWidth.mul(0.72));
    const across = normalize(cross(tangent, toEye));
    return {
      corner: here.xyz.add(across.mul(side).mul(drawn).mul(0.5)),
      ratio: wide.div(pixelWidth),
      site: { tangent, own: mine, along: here.w, point: here.xyz },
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
  const tip = smoothstep(1, 0.66, float(castIdx).div(float(each.sub(1))));
  const casting = own.element(castStrand).w.mul(CASTING * (scalp ? 0.29 : 0.9));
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
  const veil = scalp && !scalp.cropped ? forward(stride, true) : null;
  const scale = (mesh: THREE.Mesh, sieve: Sieve | null) => {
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
      if (veil) veil.geometry.instanceCount = Math.floor(show / stride);
    };
  };
  // On very short stubble there is little overdraw and no solid interior.
  if (counting === null || scalp?.cropped) {
    const shown = forward(1, scalp?.cropped);
    if (veil) shown.add(veil);
    scale(shown, null);
    return makeState(shown, [], null, dispose);
  }

  const sieve = new Sieve(
    { at: atAttr, own: ownAttr, count, points },
    counting.depths,
    pixel,
    displace,
    scalp ? widthScale : undefined,
  );
  const edge = ribbon(sieve.piece.div(each), int(sieve.piece.mod(each).add(sieve.end)), sieve.side);
  const numbered = countedMaterial(
    edge.corner,
    varying(sieve.piece, "vPiece").setInterpolation("flat", "first"),
  );
  if (scalp) {
    const code = numbered.fragmentNode as unknown as N;
    const visible = solid(
      sieve.side,
      edge.ratio,
      {
        along: varying(edge.site.along, "vAlong"),
        own: varying(edge.site.own.xy, "vStrand"),
      },
      scalp,
    );
    numbered.fragmentNode = Fn(() => {
      visible.equal(false).discard();
      return code;
    })() as never;
  }
  numbered.side = THREE.DoubleSide;
  const late = new Counted(sieve.late, numbered);
  late.layers.set(LATE);
  const early = new Counted(sieve.early, numbered);
  scale(early, sieve);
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
  // A sparse second layer softens fine edges in front of the opaque depth.
  if (veil) shown.add(veil);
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
  { expression, skull }: { expression?: Uniform<THREE.Vector3>; skull?: Grid | undefined } = {},
): HairMeshes {
  const at = new THREE.StorageBufferAttribute(strands.at, 4);
  const own = new THREE.StorageBufferAttribute(strands.own, 4);
  const bounds = strandsBounds(strands.at);
  const sheltering = shelter(renderer, at, own, strands.count, strands.points, bounds, skull);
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
    sheltering,
    () => {
      at.dispose();
      own.dispose();
      motion?.dispose();
    },
    displace,
  );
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
  for (const { at, axis, radius } of plan.bands) {
    const velvet = new THREE.MeshPhysicalNodeMaterial({ color: 0x30252b, roughness: 0.87 });
    if (clay) finishClay(velvet);
    else velvet.setupLightingModel = () => new StudioLighting(null, false) as never;
    marks(velvet);
    const band = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.0038, 10, 32), velvet);
    band.position.set(...at);
    band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...axis));
    band.scale.z = 1.38;
    band.receiveShadow = true;
    meshes.shown.add(band);
  }
  return { meshes, dynamics };
}
