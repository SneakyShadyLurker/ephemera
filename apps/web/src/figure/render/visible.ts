import * as THREE from "three/webgpu";
import { attachMottled, type Mottle, unattachMottled, unmottled, unspecked } from "./mottle.ts";
import { type N, projectNematicTensor, tangentBasis, tsl, type Uniform } from "./nodes.ts";
import { type MeshTier, type Surface, skinTraits, type Weave } from "./surface.ts";

/*
 * Which triangle of a skin, or which piece of a strand, each pixel shows. Both
 * are finer than a pixel, and a chip shades pixels four at a time for every
 * triangle it draws, so shading them as they are drawn does the work four
 * times over, and hands millions of corners all that the shading needs. Here
 * they are drawn once for their numbers alone, and a pass over the picture
 * then shades every pixel a single time.
 */

const {
  attribute,
  cameraProjectionMatrix,
  cameraWorldMatrix,
  clamp,
  cos,
  dFdx,
  dFdy,
  dot,
  float,
  Fn,
  If,
  instanceIndex,
  ivec2,
  max,
  mix,
  modelViewMatrix,
  mx_fractal_noise_float,
  nodeObject,
  normalize,
  overrideNodes,
  positionView,
  positionViewDirection,
  positionWorld,
  screenCoordinate,
  screenSize,
  sin,
  smoothstep,
  storage,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} = tsl;

/** What the skins are drawn for: their triangles' numbers, in one texture. */
const COUNTED = "primitive-index";
/** Textures one skin reads: eleven scans, personal face paint, two shadows, the sky, its reflection table and the numbers. */
const TEXTURES = 16;
/** Buffers it reads: the mesh, four paintings of the template and three of the person. */
const BUFFERS = 8;

/** The least that numbers triangles. */
const TRIAL = `enable primitive_index;
@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1), f32(i >> 1), 0, 1);
}
@fragment fn number(@builtin(primitive_index) i: u32) -> @location(0) vec4f {
  return vec4f(f32(i));
}`;

/**
 * Whether this device can number the triangles it draws and read all a skin
 * needs in one pass. It is tried rather than taken at its word: Safari before
 * 27.3 also claims the feature on chips without it.
 */
export async function canCount(device: GPUDevice): Promise<boolean> {
  const { features, limits } = device;
  if (
    !features.has(COUNTED) ||
    limits.maxSampledTexturesPerShaderStage < TEXTURES ||
    limits.maxStorageBuffersPerShaderStage < BUFFERS
  ) {
    return false;
  }
  device.pushErrorScope("validation");
  const module = device.createShaderModule({ code: TRIAL });
  const works = await device
    .createRenderPipelineAsync({
      layout: "auto",
      vertex: { module },
      fragment: { module, targets: [{ format: "rgba8unorm" }] },
    })
    .then(
      () => true,
      () => false,
    );
  return (await device.popErrorScope()) === null && works;
}

/** WGSL's `primitive_index`, which three has no node for. */
class PrimitiveIndex extends THREE.Node {
  constructor() {
    super("uint");
  }
  override generate(builder: THREE.NodeBuilder): string {
    const wgsl = builder as unknown as {
      enableDirective(name: string): void;
      getBuiltin(name: string, property: string, type: string): string;
    };
    wgsl.enableDirective("primitive_index");
    return wgsl.getBuiltin("primitive_index", "primitiveIndex", "u32");
  }
}

/** A point of a skin as its material reads it. */
export interface Site {
  /** Previous minus current position. Only a fixed translation separates skin from world. */
  motion: N;
  /** On the template, with 1 for an arm in w. */
  rest: N;
  paint: N;
  /** Head atlas and finger nails share one region-specific buffer. */
  finger: () => N;
  headChart: () => { at: N; right: N; below: N };
  /** The way the template's skin faces there. */
  flat: N;
  /** Fat depth and muscle relief (mm), local thickness (m), openness. */
  traits: N;
  /** Simulated skin surface strain: `(stretch [0..1], compress [0..1], stretchAngleRad [0..π])`. */
  strain: N;
  /** The way the person's own skin faces, of length 1. */
  normal: N;
  /** Carry a template height gradient onto the posed skin. */
  poseSlope: (gradient: N) => N;
  /** Hardware differentials that must run before any regional branches. */
  derivatives?: readonly N[];
  mottle: Mottle;
  /** How far on the template the next pixel lies, to the right and below. */
  across: N;
  down: N;
}

const mottle = (coarse: N, specks: N): Mottle => ({
  slow: coarse.x,
  patch: coarse.y,
  vein: coarse.z,
  shallow: specks.x,
  mole: specks.y,
  flake: specks.z,
});

type Kind = "vec4" | "uvec4";
const read = (from: THREE.StorageBufferAttribute, kind: Kind = "vec4"): N =>
  storage(from, kind).toReadOnly();

/** Something seen in the picture, and what is drawn to number its pixels; nothing when it is shaded as drawn. */
export interface Seen {
  shown: THREE.Mesh;
  counted: readonly THREE.Mesh[];
}

/** Capture a mount only after drawing its visible mesh, independent of substeps and shadow passes. */
export function mountedMotion(remember?: () => void) {
  const previous = tsl.uniform(new THREE.Matrix4());
  const world = (local: N) => previous.mul(vec4(local, 1)).xyz;
  return {
    drawn: (local: N) => varying(world(local), "vPreviousMount").sub(positionWorld),
    counted: (local: N, view: N) => world(local).sub(cameraWorldMatrix.mul(vec4(view, 1)).xyz),
    track(mesh: THREE.Mesh) {
      mesh.onAfterRender = () => {
        previous.value.copy(mesh.matrixWorld);
        remember?.();
      };
      return mesh;
    },
  };
}

/** A point on an attached anatomical mesh (nipple, foot, pelvis) as its material reads it. */
export interface AttachedSite extends Pick<Site, "flat" | "poseSlope" | "derivatives"> {
  motion: N;
  rest: N;
  anat: N;
  anat2: N;
  uv: N;
  tangent: N;
  normal: N;
  /** Per-vertex (slow, patch, flake) mottling evaluated once per vertex. */
  mottle: N;
  /** How far on the template the next pixel lies, to the right and below. */
  across: N;
  down: N;
  /** Analytic UV derivatives for UV-mapped intimate scans. */
  uvAcross: N;
  uvDown: N;
}

export type AttachedKind = "foot" | "pelvis" | "nipple";

/** Optional live GPU deformation for attached anatomy (GPU surface-tracked nipple frame or toe articulation). */
export type AttachedLiveTransform =
  | {
      readonly kind: "matrix";
      readonly buf: THREE.StorageBufferAttribute;
      readonly offset: Uniform<number>;
    }
  | {
      readonly kind: "toe";
      readonly mat: Uniform<THREE.Matrix4>;
      readonly pivotZ: Uniform<number>;
    };

/** An attached anatomical mesh with optional visibility-buffer storage sync and cleanup. */
export interface AttachedSeen extends Seen {
  /** Copies current geometry attributes into GPU storage arrays without dispatching compute. */
  pack(): void;
  /** Dispatches the per-vertex mottle compute pass on the packed storage arrays. */
  dispatch(renderer: THREE.WebGPURenderer): void;
  /** Repacks updated geometry attributes and recomputes per-vertex mottle on GPU. */
  sync(renderer: THREE.WebGPURenderer): void;
  /** Compute pass to precompile asynchronously before first dispatch (null on forward fallback). */
  pass: THREE.ComputeNode | null;
  /** Optional vertex `positionNode` for the matching shadow caster so shadows track live GPU deformation 1:1. */
  casterPosNode: N | null;
  /** Releases GPU storage buffers and compute pass. */
  dispose(): void;
}

interface AttachedVertex {
  pos: N;
  before: N;
  norm: N | null;
  tan: N | null;
}

/**
 * Prepares a single-binding live transform closure so multi-corner fragment passes
 * bind `xform.buf` only once (keeping deferred nipples strictly at 8 storage buffers)
 * and apply the same deformation to positions, normals and UV tangents.
 */
function prepareAttachedTransform(
  xform: AttachedLiveTransform | undefined,
  previousToe: N | undefined,
): (pos: N, norm: N | null, tan?: N | null) => AttachedVertex {
  if (xform === undefined) return (pos, norm, tan = null) => ({ pos, before: pos, norm, tan });
  if (xform.kind === "matrix") {
    const mBuf = read(xform.buf);
    const baseOff = xform.offset.toUint().toVar();
    // Each side occupies 8 vec4s in one single binding (curr at baseOff, prev at baseOff + half):
    // 0..3: skin-tracked affine delta matrix cols + (bendU, bendV, compressN, bulgeR) in .w
    // 4: (pRoot.xyz, cushionN), 5: (uAxis.xyz, invH), 6: (vAxis.xyz, 0), 7: (nAxis.xyz, 0)
    const loadFrame = (base: N) => {
      const s0 = mBuf.element(base).toVar();
      const s1 = mBuf.element(base.add(1)).toVar();
      const s2 = mBuf.element(base.add(2)).toVar();
      const s3 = mBuf.element(base.add(3)).toVar();
      const s4 = mBuf.element(base.add(4)).toVar();
      const s5 = mBuf.element(base.add(5)).toVar();
      const s6 = mBuf.element(base.add(6)).toVar();
      const s7 = mBuf.element(base.add(7)).toVar();
      return { s0, s1, s2, s3, s4, s5, s6, s7 };
    };
    const curr = loadFrame(baseOff);
    const prev = loadFrame(baseOff.add(xform.buf.count / 2));

    const deformPos = (f: ReturnType<typeof loadFrame>, p: N) => {
      const pBase = f.s0.xyz
        .mul(p.x)
        .add(f.s1.xyz.mul(p.y))
        .add(f.s2.xyz.mul(p.z))
        .add(f.s3.xyz)
        .toVar();
      const rel = pBase.sub(f.s4.xyz).toVar();
      const uAx = f.s5.xyz;
      const vAx = f.s6.xyz;
      const nAx = f.s7.xyz;
      const du = dot(rel, uAx).toVar();
      const dv = dot(rel, vAx).toVar();
      const dn = dot(rel, nAx).toVar();
      const invH = f.s5.w;
      const enabled = invH.greaterThan(1e-5).toVar();
      const h = clamp(dn.mul(invH), 0, 1).toVar();
      const h2 = h.mul(h).toVar();
      const active = enabled
        .and(dn.greaterThan(0))
        .and(dn.mul(invH).lessThan(1))
        .select(float(1), float(0))
        .toVar();
      const dhDdn = active.mul(invH).toVar();

      // C1 radial Poisson bulge over h in [0, 0.35] with exact analytic derivative.
      const sr = clamp(h.div(0.35), 0, 1).toVar();
      const rEnv = sr.mul(sr).mul(float(3).sub(sr.mul(2)));
      const drEnvDh = sr
        .greaterThan(0)
        .and(sr.lessThan(1))
        .select(sr.mul(float(1).sub(sr)).mul(6 / 0.35), float(0));
      const bulgeM1 = f.s3.w.sub(1).toVar();
      const rScale = float(1).add(bulgeM1.mul(rEnv)).toVar();
      const drDdn = bulgeM1.mul(drEnvDh).mul(dhDdn).toVar();

      // The entire collar travels with its areolar patch. Translating
      // the base contributes no additional gradient along the papilla.
      const sAx = max(float(0.45), float(1).sub(f.s2.w)).toVar();
      const H = invH.greaterThan(1e-5).select(float(1).div(invH), float(0)).toVar();
      const bendU = f.s0.w;
      const bendV = f.s1.w;
      const bend2 = bendU.mul(bendU).add(bendV.mul(bendV)).toVar();
      const foreshort = bend2.mul(invH).mul(h2).mul(h).mul(-0.22);
      const dForeshortDdn = bend2.mul(invH).mul(invH).mul(h2).mul(active).mul(-0.66);
      const dnAct = clamp(dn, float(0), H);

      const dU = du.mul(rScale.sub(1)).add(bendU.mul(h2));
      const dV = dv.mul(rScale.sub(1)).add(bendV.mul(h2));
      const dN = dnAct.mul(sAx.sub(1)).add(f.s4.w).add(foreshort);
      const posOut = pBase.add(uAx.mul(dU)).add(vAx.mul(dV)).add(nAx.mul(dN));

      // Exact upper-triangular Jacobian columns in (uAx, vAx, nAx): diag(rScale, rScale, jn) + (ju, jv) in col 3.
      const ju = du.mul(drDdn).add(bendU.mul(h).mul(dhDdn).mul(2));
      const jv = dv.mul(drDdn).add(bendV.mul(h).mul(dhDdn).mul(2));
      const jn = max(
        float(0.15),
        float(1)
          .add(active.mul(sAx.sub(1)))
          .add(dForeshortDdn),
      );
      return { posOut, rScale, ju, jv, jn };
    };

    const [c0, c1, c2] = [curr.s0.xyz, curr.s1.xyz, curr.s2.xyz];
    const linear = (v: N) => c0.mul(v.x).add(c1.mul(v.y)).add(c2.mul(v.z));
    return (pos, norm, tan = null) => {
      const { posOut, rScale, ju, jv, jn } = deformPos(curr, pos);
      const { posOut: beforeOut } = deformPos(prev, pos);
      let normOut: N | null = null;
      let tanOut: N | null = null;
      if (norm !== null || tan !== null) {
        const uAx = curr.s5.xyz;
        const vAx = curr.s6.xyz;
        const nAx = curr.s7.xyz;
        if (norm !== null) {
          // Base affine inverse-transpose via cofactors, then exact J^-T of the full nonlinear deformPos.
          const nBase = normalize(
            tsl
              .cross(c1, c2)
              .mul(norm.x)
              .add(tsl.cross(c2, c0).mul(norm.y))
              .add(tsl.cross(c0, c1).mul(norm.z)),
          ).toVar();
          const nu = dot(nBase, uAx);
          const nv = dot(nBase, vAx);
          const nn = dot(nBase, nAx);
          const invR = float(1)
            .div(max(float(0.25), rScale))
            .toVar();
          const nuN = nu.mul(invR);
          const nvN = nv.mul(invR);
          const nnN = nn.sub(ju.mul(nu).add(jv.mul(nv)).mul(invR)).div(jn);
          normOut = normalize(uAx.mul(nuN).add(vAx.mul(nvN)).add(nAx.mul(nnN)));
        }
        if (tan !== null) {
          const tBase = linear(tan.xyz).toVar();
          const tu = dot(tBase, uAx);
          const tv = dot(tBase, vAx);
          const tn = dot(tBase, nAx);
          const tuN = tu.mul(rScale).add(ju.mul(tn));
          const tvN = tv.mul(rScale).add(jv.mul(tn));
          const tnN = tn.mul(jn);
          tanOut = vec4(normalize(uAx.mul(tuN).add(vAx.mul(tvN)).add(nAx.mul(tnN))), tan.w);
        }
      }
      return {
        pos: posOut,
        before: beforeOut,
        norm: normOut,
        tan: tanOut,
      };
    };
  }
  return (pos, norm, tan = null) => {
    const wToe = smoothstep(xform.pivotZ.sub(0.012), xform.pivotZ.add(0.014), pos.z);
    const bend = (mat: N) => mix(pos, mat.mul(vec4(pos, 1)).xyz, wToe);
    const tn =
      norm === null
        ? null
        : normalize(mix(norm, normalize(xform.mat.mul(vec4(norm, 0)).xyz), wToe));
    const tt =
      tan === null
        ? null
        : vec4(
            normalize(mix(tan.xyz, normalize(xform.mat.mul(vec4(tan.xyz, 0)).xyz), wToe)),
            tan.w,
          );
    return { pos: bend(xform.mat), before: bend(previousToe!), norm: tn, tan: tt };
  };
}

/**
 * Wraps an attached anatomical `BufferGeometry` (nipples, bare feet, or pelvis)
 * in the visibility-buffer deferred path when `numbers !== null`, eliminating
 * 2x2 quad overshading and depth overdraw while staying within 8 storage buffers
 * (5 for feet, 7 for pelvis, 8 for GPU-tracked nipples) and evaluating low-frequency
 * mottle once per vertex. Falls back cleanly to vertex-mottled forward shading when `numbers === null`.
 */
export function attachedMeshes(
  geometry: THREE.BufferGeometry,
  kind: AttachedKind,
  personalOf: (restXyz: N) => N,
  numbers: N | null,
  dress: (site: AttachedSite) => THREE.NodeMaterial,
  liveTransform?: AttachedLiveTransform,
): AttachedSeen {
  const needsExtra = kind !== "foot";
  const toe = liveTransform?.kind === "toe" ? liveTransform.mat : undefined;
  const previousToe = toe ? tsl.uniform(new THREE.Matrix4()) : undefined;
  const motion = mountedMotion(() => {
    if (toe) previousToe!.value.copy(toe.value);
  });
  const transform = prepareAttachedTransform(liveTransform, previousToe);
  const position = attribute("position", "vec3");
  const casterPosNode = liveTransform === undefined ? null : transform(position, null).pos;

  if (numbers === null) {
    const restAttr = attribute("rest", "vec4");
    const rest = varying(restAttr, "vAttachRest");
    const anat = varying(attribute("anat", "vec4"), "vAttachAnat");
    const flat = attribute("normal", "vec3");
    const xf = transform(position, flat, needsExtra ? attribute("tangent", "vec4") : null);
    const normal = normalize(varying(xf.norm!, "vAttachNormal"));
    const uv =
      kind === "nipple"
        ? anat.xy
        : needsExtra
          ? varying(attribute("uv", "vec2"), "vAttachUv")
          : vec2(0);
    const anat2 = needsExtra ? varying(attribute("anat2", "vec4"), "vAttachAnat2") : vec4(0);
    const liveTan = xf.tan !== null ? varying(xf.tan, "vAttachTangent") : vec4(1, 0, 0, 1);
    const tangent = needsExtra ? vec4(normalize(liveTan.xyz), liveTan.w) : vec4(1, 0, 0, 1);
    const rsVert = personalOf(restAttr.xyz).toVar();
    const attachMottle = varying(
      vec3(
        mx_fractal_noise_float(rsVert.mul(7), 3, 2.1, 0.55),
        mx_fractal_noise_float(rsVert.mul(31).add(3), 3, 2, 0.6),
        mx_fractal_noise_float(rsVert.mul(145).add(11), 2, 2, 0.5),
      ),
      "vAttachMottle",
    );
    const across = dFdx(rest.xyz).toVar();
    const down = dFdy(rest.xyz).toVar();
    // Both the gradient and the normal are in the mount's local frame.
    // The model matrix acts on the finished normal only once.
    const at = varying(xf.pos, "vAttachPosition");
    const u = dFdx(at).toVar();
    const v = dFdy(at).toVar();
    const facing = varying(flat, "vAttachFlat");
    const uvAcross = needsExtra ? dFdx(uv).toVar() : vec2(0);
    const uvDown = needsExtra ? dFdy(uv).toVar() : vec2(0);
    const material = dress({
      motion: motion.drawn(xf.before),
      rest,
      anat,
      anat2,
      uv,
      tangent,
      flat: facing,
      normal,
      poseSlope: poseSlope(facing, normal, across, down, u, v),
      mottle: attachMottle,
      across,
      down,
      uvAcross,
      uvDown,
      derivatives: needsExtra ? [across, down, u, v, uvAcross, uvDown] : [across, down, u, v],
    });
    if (liveTransform !== undefined) {
      (material as unknown as Record<string, N>).positionNode = xf.pos;
    }
    const shown = new THREE.Mesh(geometry, material);
    shown.receiveShadow = true;
    shown.frustumCulled = false;
    return {
      shown: motion.track(shown),
      counted: [],
      pack: () => undefined,
      dispatch: () => undefined,
      sync: () => undefined,
      pass: null,
      casterPosNode,
      dispose: () => undefined,
    };
  }

  const vertCount = geometry.getAttribute("position").count;
  const srcIndex = geometry.getIndex();
  const idxData =
    srcIndex !== null
      ? Uint32Array.from(srcIndex.array)
      : Uint32Array.from({ length: vertCount }, (_, i) => i);
  const indicesAttr = new THREE.StorageBufferAttribute(idxData, 1);
  const posMottleArr = new Float32Array(vertCount * 4);
  const normUvXArr = new Float32Array(vertCount * 4);
  const restUvYArr = new Float32Array(vertCount * 4);
  const anatArr = new Float32Array(vertCount * 4);
  const posMottleAttr = new THREE.StorageBufferAttribute(posMottleArr, 4);
  const normUvXAttr = new THREE.StorageBufferAttribute(normUvXArr, 4);
  const restUvYAttr = new THREE.StorageBufferAttribute(restUvYArr, 4);
  const anatAttr = new THREE.StorageBufferAttribute(anatArr, 4);

  const anat2Arr = needsExtra ? new Float32Array(vertCount * 4) : null;
  const tangentArr = needsExtra ? new Float32Array(vertCount * 4) : null;
  const anat2Attr = anat2Arr !== null ? new THREE.StorageBufferAttribute(anat2Arr, 4) : null;
  const tangentAttr = tangentArr !== null ? new THREE.StorageBufferAttribute(tangentArr, 4) : null;

  const held: THREE.StorageBufferAttribute[] = [
    indicesAttr,
    posMottleAttr,
    normUvXAttr,
    restUvYAttr,
    anatAttr,
  ];
  if (anat2Attr !== null) held.push(anat2Attr);
  if (tangentAttr !== null) held.push(tangentAttr);

  let packedOnce = false;
  const pack = (): void => {
    const posSrc = geometry.getAttribute("position").array;
    const normSrc = geometry.getAttribute("normal").array;
    const anatSrc = geometry.getAttribute("anat").array;
    const uvAttr = kind === "pelvis" ? geometry.getAttribute("uv") : undefined;
    const uvSrc = uvAttr?.array;
    if (!packedOnce) {
      const restSrc = geometry.getAttribute("rest").array;
      for (let v = 0; v < vertCount; v++) {
        const v3 = 3 * v;
        const v4 = 4 * v;
        posMottleArr[v4] = posSrc[v3]!;
        posMottleArr[v4 + 1] = posSrc[v3 + 1]!;
        posMottleArr[v4 + 2] = posSrc[v3 + 2]!;
        posMottleArr[v4 + 3] = 0;
        normUvXArr[v4] = normSrc[v3]!;
        normUvXArr[v4 + 1] = normSrc[v3 + 1]!;
        normUvXArr[v4 + 2] = normSrc[v3 + 2]!;
        restUvYArr[v4] = restSrc[v4]!;
        restUvYArr[v4 + 1] = restSrc[v4 + 1]!;
        restUvYArr[v4 + 2] = restSrc[v4 + 2]!;
        if (uvSrc !== undefined) {
          const v2 = 2 * v;
          normUvXArr[v4 + 3] = uvSrc[v2]!;
          restUvYArr[v4 + 3] = uvSrc[v2 + 1]!;
        } else {
          normUvXArr[v4 + 3] = 0;
          restUvYArr[v4 + 3] = 0;
        }
      }
      restUvYAttr.needsUpdate = true;
      packedOnce = true;
    } else {
      // Static `rest` and `uv` never change across physiological state switches.
      for (let v = 0; v < vertCount; v++) {
        const v3 = 3 * v;
        const v4 = 4 * v;
        posMottleArr[v4] = posSrc[v3]!;
        posMottleArr[v4 + 1] = posSrc[v3 + 1]!;
        posMottleArr[v4 + 2] = posSrc[v3 + 2]!;
        normUvXArr[v4] = normSrc[v3]!;
        normUvXArr[v4 + 1] = normSrc[v3 + 1]!;
        normUvXArr[v4 + 2] = normSrc[v3 + 2]!;
      }
    }
    anatArr.set(anatSrc);
    posMottleAttr.needsUpdate = true;
    normUvXAttr.needsUpdate = true;
    anatAttr.needsUpdate = true;
    if (anat2Arr !== null && anat2Attr !== null) {
      anat2Arr.set(geometry.getAttribute("anat2").array);
      anat2Attr.needsUpdate = true;
    }
    if (tangentArr !== null && tangentAttr !== null) {
      tangentArr.set(geometry.getAttribute("tangent").array);
      tangentAttr.needsUpdate = true;
    }
  };

  const posRW = storage(posMottleAttr, "vec4");
  const restRO = storage(restUvYAttr, "vec4").toReadOnly();
  const mottlePass = Fn(() => {
    const p = posRW.element(instanceIndex).xyz;
    const r = restRO.element(instanceIndex).xyz;
    posRW.element(instanceIndex).assign(vec4(p, attachMottled(personalOf(r))));
    return undefined;
  })().compute(vertCount) as unknown as THREE.ComputeNode;

  // Deferred visibility-buffer site: 5 buffers for foot, 7 for nipple/pelvis (all <= 8 limit).
  const triangle = numberAt(numbers);
  const base = triangle.mul(3).toVar();
  const idxBuf = storage(indicesAttr, "uint").toReadOnly();
  const corners = [
    idxBuf.element(base).toVar(),
    idxBuf.element(base.add(1)).toVar(),
    idxBuf.element(base.add(2)).toVar(),
  ] as [N, N, N];
  const cornered = (from: THREE.StorageBufferAttribute) => {
    const values = read(from);
    return corners.map((v) => values.element(v)) as [N, N, N];
  };
  const each = (values: [N, N, N], change: (value: N) => N) => values.map(change) as [N, N, N];
  const places = each(cornered(posMottleAttr), (p) => p.toVar());
  const normUs = each(cornered(normUvXAttr), (n) => n.toVar());
  const restVs = each(cornered(restUvYAttr), (r) => r.toVar());
  const tanCorners = tangentAttr !== null ? each(cornered(tangentAttr), (t) => t.toVar()) : null;
  const xfCorners = [0, 1, 2].map((k) =>
    transform(places[k]!.xyz, normUs[k]!.xyz, tanCorners?.[k]),
  ) as [AttachedVertex, AttachedVertex, AttachedVertex];
  const [a, b, c] = xfCorners.map(({ pos }) => modelViewMatrix.mul(vec4(pos, 1)).xyz.toVar()) as [
    N,
    N,
    N,
  ];
  const u = b.sub(a).toVar();
  const v = c.sub(a).toVar();
  const from = a.negate();
  // Scalar triple-product identities: u·(w×v) = w·(v×u), from·(w×v) = w·(v×from).
  const nTri = v.cross(u).toVar();
  const e1 = v.cross(from).toVar();
  const e2 = from.cross(u).toVar();
  const way0 = sightline(vec2(0, 0)).toVar();
  const dWayX = float(2).div(screenSize.x.mul(cameraProjectionMatrix.element(0).x));
  const dWayY = float(-2).div(screenSize.y.mul(cameraProjectionMatrix.element(1).y));
  const det0 = way0.dot(nTri).toVar();
  const sNum0 = way0.dot(e1).toVar();
  const tNum0 = way0.dot(e2).toVar();
  const sharesOf = (det: N, sNum: N, tNum: N) => {
    const safeDet = det.greaterThanEqual(0).select(det.max(1e-13), det.min(-1e-13));
    const scale = float(1).div(safeDet);
    const s = sNum.mul(scale).toVar();
    const t = tNum.mul(scale).toVar();
    return vec3(s.add(t).oneMinus(), s, t).toVar();
  };
  const here = sharesOf(det0, sNum0, tNum0);
  const right = sharesOf(
    det0.add(dWayX.mul(nTri.x)),
    sNum0.add(dWayX.mul(e1.x)),
    tNum0.add(dWayX.mul(e2.x)),
  );
  const below = sharesOf(
    det0.add(dWayY.mul(nTri.y)),
    sNum0.add(dWayY.mul(e1.y)),
    tNum0.add(dWayY.mul(e2.y)),
  );
  const blend = ([p, q, r]: [N, N, N], by: N = here) =>
    p.mul(by.x).add(q.mul(by.y)).add(r.mul(by.z));

  const normU = blend(normUs).toVar();
  const restV = blend(restVs).toVar();
  const liveNorm = normalize(
    blend([xfCorners[0].norm!, xfCorners[1].norm!, xfCorners[2].norm!]),
  ).toVar();
  const anatomy = cornered(anatAttr);
  const anat = blend(anatomy).toVar();
  const uv = kind === "nipple" ? anat.xy : needsExtra ? vec2(normU.w, restV.w).toVar() : vec2(0);
  const uvDelta = (by: N) => {
    if (!needsExtra) return vec2(0);
    const at =
      kind === "nipple" ? blend(anatomy, by).xy : vec2(blend(normUs, by).w, blend(restVs, by).w);
    return at.sub(uv).toVar();
  };
  const uvAcross = uvDelta(right);
  const uvDown = uvDelta(below);
  const seen = blend([a, b, c]).toVar();

  const blendedTan =
    tanCorners !== null
      ? blend([xfCorners[0].tan!, xfCorners[1].tan!, xfCorners[2].tan!]).toVar()
      : null;
  const across = blend(restVs, right).xyz.sub(restV.xyz).toVar();
  const down = blend(restVs, below).xyz.sub(restV.xyz).toVar();
  const site: AttachedSite = {
    motion: motion.counted(
      blend([xfCorners[0].before, xfCorners[1].before, xfCorners[2].before]),
      seen,
    ),
    rest: vec4(restV.xyz, 0).toVar(),
    anat,
    anat2: anat2Attr !== null ? blend(cornered(anat2Attr)).toVar() : vec4(0),
    uv,
    tangent:
      blendedTan !== null
        ? vec4(normalize(blendedTan.xyz), blendedTan.w).toVar()
        : vec4(1, 0, 0, 1),
    flat: normU.xyz,
    normal: liveNorm,
    poseSlope: poseSlope(
      normU.xyz,
      liveNorm,
      restVs[1].xyz.sub(restVs[0].xyz),
      restVs[2].xyz.sub(restVs[0].xyz),
      xfCorners[1].pos.sub(xfCorners[0].pos),
      xfCorners[2].pos.sub(xfCorners[0].pos),
    ),
    derivatives: needsExtra ? [across, down, uvAcross, uvDown] : [across, down],
    mottle: blend(each(places, (p) => unattachMottled(p.w))).toVar(),
    across,
    down,
    uvAcross,
    uvDown,
  };

  const dispatch = (renderer: THREE.WebGPURenderer): void => {
    void renderer.compute(mottlePass as never);
  };
  const countedAt = casterPosNode ?? position;

  return {
    shown: motion.track(shadingMesh(dress(site), litAt(seen))),
    counted: [
      new Counted(geometry, countedMaterial(countedAt, nodeObject(new PrimitiveIndex()).toVar())),
    ],
    pack,
    dispatch,
    sync(renderer: THREE.WebGPURenderer): void {
      pack();
      dispatch(renderer);
    },
    pass: mottlePass,
    casterPosNode,
    dispose(): void {
      mottlePass.dispose();
      for (const attr of held) attr.dispose();
    },
  };
}

export interface SkinSeen extends Seen {
  /** Switches between full L6 (tier 0, with optional per-band indirect offsets), L3 mid (tier 1), and L2 medium (tier 2). */
  setMesh(tier: MeshTier, bandOffsets: number[] | null): void;
  /** Releases per-figure shallow geometry wrapper without touching shared `Weave` buffers. */
  disposeWrapper(): void;
}

/** A person's skin in the material `dress` makes for it; shaded as it is drawn where `numbers` is null. */
export function skinMeshes(
  weave: Weave,
  surface: Surface,
  numbers: N | null,
  dress: (site: Site) => THREE.NodeMaterial,
): SkinSeen {
  // One node each: a chip may read as few as eight buffers in one pass, and a second node counts twice.
  const positions = read(surface.position);
  const place = positions.element(vertexIndex.add(surface.currOffset));
  const previous = (v: N) => positions.element(v.add(surface.prevOffset)).xyz;
  if (numbers === null) {
    const motion = varying(previous(vertexIndex).sub(place.xyz), "vMotion");
    const site = drawnSite(weave, surface, place, motion);
    const material = dress(site);
    const nodes = material as unknown as Record<string, N>;
    nodes.positionNode = place.xyz;
    const shown = new THREE.Mesh(weave.fine, material);
    shown.receiveShadow = true;
    shown.frustumCulled = false;
    return { shown, counted: [], setMesh: () => undefined, disposeWrapper: () => undefined };
  }
  const triIndexOffset = uniform(0, "uint");
  const { site, context } = countedSite(
    weave,
    surface,
    numbers,
    positions,
    previous,
    triIndexOffset,
  );
  const makeCountedMat = (useTriBase: boolean) => {
    const prim = nodeObject(new PrimitiveIndex());
    const id = useTriBase
      ? varying(instanceIndex, "vTriBase").setInterpolation("flat", "first").add(prim).toVar()
      : prim.toVar();
    return countedMaterial(place.xyz, id);
  };
  let fineWrapper: THREE.BufferGeometry | null = null;
  let fineGeom = weave.fine;
  const useBandDraws = weave.canBandCull && weave.bandDraws !== null && weave.bands !== null;
  if (useBandDraws) {
    fineWrapper = new THREE.BufferGeometry();
    fineWrapper.setAttribute("position", weave.rest);
    fineWrapper.setIndex(weave.fine.index);
    fineWrapper.boundingSphere = weave.fine.boundingSphere;
    const allOffsets = weave.bands.map((_, b) => b * 20);
    fineWrapper.setIndirect(weave.bandDraws, allOffsets);
    fineGeom = fineWrapper;
  }
  // Share one counted pipeline across fine (indirect firstInstance), mid L3, and medium L2 (non-instanced, instance_index == 0).
  // Keep tier meshes visible during initial Darkroom.prepare rehearsal; embody/publishDisplay selects one tier before drawing.
  const countedMat = makeCountedMat(useBandDraws);
  const fineMesh = new Counted(fineGeom, countedMat);
  const midMesh = weave.mid ? new Counted(weave.mid, countedMat) : null;
  const mediumMesh = weave.medium ? new Counted(weave.medium, countedMat) : null;
  const counted = [fineMesh, ...(midMesh ? [midMesh] : []), ...(mediumMesh ? [mediumMesh] : [])];
  let lastOffsets: number[] | null = null;
  return {
    shown: shadingMesh(dress(site), context),
    counted,
    setMesh(tier: MeshTier, bandOffsets: number[] | null) {
      if (tier === 2 && mediumMesh) {
        fineMesh.visible = false;
        if (midMesh) midMesh.visible = false;
        mediumMesh.visible = true;
        triIndexOffset.value = weave.mediumTrisOffset;
      } else if (tier === 1 && midMesh) {
        fineMesh.visible = false;
        midMesh.visible = true;
        if (mediumMesh) mediumMesh.visible = false;
        triIndexOffset.value = weave.midTrisOffset;
      } else {
        fineMesh.visible = true;
        if (midMesh) midMesh.visible = false;
        if (mediumMesh) mediumMesh.visible = false;
        triIndexOffset.value = 0;
        if (useBandDraws && fineWrapper && weave.bandDraws) {
          if (bandOffsets && bandOffsets.length > 0) {
            const same =
              lastOffsets !== null &&
              lastOffsets.length === bandOffsets.length &&
              bandOffsets.every((v, i) => lastOffsets![i] === v);
            if (!same) {
              fineWrapper.setIndirect(weave.bandDraws, bandOffsets);
              lastOffsets = bandOffsets.slice();
            }
          } else {
            fineMesh.visible = false;
          }
        }
      }
    },
    disposeWrapper() {
      if (fineWrapper) {
        fineWrapper.deleteAttribute("position");
        fineWrapper.setIndex(null);
        fineWrapper.dispose();
      }
    },
  };
}

/** Unpacks `(openness [0..1], stretch [0..1], compress [0..1], stretchAngleRad [0..π))` stored as 8+6+6+4 bits inside `traits.w`. */
const unpackTraitW = (packed: N): N => {
  const bits = packed.toUint().toVar();
  return vec4(
    bits
      .bitAnd(255)
      .toFloat()
      .mul(1 / 255),
    bits
      .shiftRight(8)
      .bitAnd(63)
      .toFloat()
      .mul(1 / 63),
    bits
      .shiftRight(14)
      .bitAnd(63)
      .toFloat()
      .mul(1 / 63),
    bits
      .shiftRight(20)
      .toFloat()
      .mul(Math.PI / 16),
  );
};

/** Reconstructs a corner's 3D unit stretch axis and symmetric nematic tensor `(diag, off)` in global rest space. */
const cornerNematicTensor = (nRest: N, unpacked: N): { diag: N; off: N } => {
  const { tU, tV } = tangentBasis(nRest);
  const d = tU
    .mul(cos(unpacked.w))
    .add(tV.mul(sin(unpacked.w)))
    .toVar();
  const w = unpacked.y.add(1e-4).toVar();
  return {
    diag: vec3(d.x.mul(d.x), d.y.mul(d.y), d.z.mul(d.z)).mul(w).toVar(),
    off: vec3(d.x.mul(d.y), d.y.mul(d.z), d.z.mul(d.x)).mul(w).toVar(),
  };
};

/**
 * The height change along either edge must stay the same as the skin moves.
 * Solve g'·u = g·ru, g'·v = g·rv in the smooth posed tangent plane. The
 * signed area handles either winding. Limit gain on collapsed triangles.
 */
function poseSlope(flat: N, normal: N, ru: N, rv: N, u: N, v: N) {
  return (gradient: N): N => {
    const restNormal = normalize(flat).toVar();
    const g = gradient.sub(restNormal.mul(restNormal.dot(gradient))).toVar();
    const dualU = v.cross(normal).toVar();
    const dualV = normal.cross(u);
    const area = u.dot(dualU).toVar();
    const slope = dualU
      .mul(g.dot(ru))
      .add(dualV.mul(g.dot(rv)))
      .toVar();
    const limit = slope.length().mul(0.5).div(g.length().max(1e-6));
    return slope.mul(area.sign().div(area.abs().max(limit).max(1e-14)));
  };
}

/** The skin as the mesh itself is drawn, for a chip that cannot number triangles. */
function drawnSite(weave: Weave, surface: Surface, place: N, motion: N): Site {
  const at = (from: THREE.StorageBufferAttribute, name: string) =>
    varying(read(from).element(vertexIndex), name);
  const rest = at(weave.rest, "vRest");
  const restNormRaw = read(weave.restNormal).element(vertexIndex).toVar();
  const facing = read(surface.normal).element(vertexIndex);
  const rawTraits = read(surface.traits).element(vertexIndex).toVar();
  const unpacked = unpackTraitW(rawTraits.w).toVar();
  // Transport into a global 3D symmetric nematic tensor before triangle interpolation so chart switches
  // (`|n.y| = 0.92`) and 0/π wraps never jump across a triangle.
  const vTen = cornerNematicTensor(normalize(restNormRaw.xyz).toVar(), unpacked);
  const flat = varying(restNormRaw, "vRestNormal").xyz.toVar();
  const strainScalar = varying(vec2(unpacked.y, unpacked.z), "vStrainScalar").toVar();
  const nemDiag = varying(vTen.diag, "vNemDiag").toVar();
  const nemOff = varying(vTen.off, "vNemOff").toVar();
  const fragBasis = tangentBasis(normalize(flat).toVar());
  const finger = at(weave.finger, "vFinger");
  // Derivatives must be taken before entering the non-uniform skin regions.
  const right = dFdx(finger.xy).toVar();
  const below = dFdy(finger.xy).toVar();
  const across = dFdx(rest.xyz).toVar();
  const down = dFdy(rest.xyz).toVar();
  const u = dFdx(positionWorld).toVar();
  const v = dFdy(positionWorld).toVar();
  const normal = normalize(varying(facing.xyz, "vNormalObject")).toVar();
  return {
    motion,
    rest,
    paint: at(weave.paint, "vPaint"),
    finger: () => finger,
    headChart: () => ({ at: finger, right, below }),
    flat,
    traits: varying(vec4(skinTraits(rawTraits), unpacked.x), "vTraits"),
    strain: vec3(
      strainScalar.x,
      strainScalar.y,
      projectNematicTensor(nemDiag, nemOff, fragBasis.tU, fragBasis.tV),
    ).toVar(),
    normal,
    poseSlope: poseSlope(flat, normal, across, down, u, v),
    derivatives: [across, down, right, below, u, v],
    mottle: mottle(
      varying(unmottled(place.w), "vMottled"),
      varying(unspecked(facing.w), "vSpecked"),
    ),
    across,
    down,
  };
}

/**
 * The skin behind each pixel of a pass over the whole picture, worked out from
 * its triangle's number. `context` puts the material's light on that point.
 */
function countedSite(
  weave: Weave,
  surface: Surface,
  numbers: N,
  positions: N,
  previous: (v: N) => N,
  triIndexOffset: N,
): { site: Site; context: N } {
  const triangle = numberAt(numbers);
  const base = triangle.mul(3).add(triIndexOffset).toVar();
  const trisBuf = storage(weave.tris, "uint").toReadOnly();
  const corners = [
    trisBuf.element(base).toVar(),
    trisBuf.element(base.add(1)).toVar(),
    trisBuf.element(base.add(2)).toVar(),
  ] as [N, N, N];
  const cornered = (from: THREE.StorageBufferAttribute) => {
    const values = read(from);
    return corners.map((v) => values.element(v)) as [N, N, N];
  };

  const each = (values: [N, N, N], change: (value: N) => N) => values.map(change) as [N, N, N];
  const places = each(corners, (v) => positions.element(v.add(surface.currOffset)).toVar());
  const facing = each(cornered(surface.normal), (n) => n.toVar());
  const [a, b, c] = each(places, (p) => modelViewMatrix.mul(vec4(p.xyz, 1)).xyz.toVar());
  const u = b.sub(a).toVar();
  const v = c.sub(a).toVar();
  const from = a.negate();
  // Scalar triple-product identities: u·(w×v) = w·(v×u), from·(w×v) = w·(v×from).
  const nTri = v.cross(u).toVar();
  const e1 = v.cross(from).toVar();
  const e2 = from.cross(u).toVar();
  const way0 = sightline(vec2(0, 0)).toVar();
  const dWayX = float(2).div(screenSize.x.mul(cameraProjectionMatrix.element(0).x));
  const dWayY = float(-2).div(screenSize.y.mul(cameraProjectionMatrix.element(1).y));
  const det0 = way0.dot(nTri).toVar();
  const sNum0 = way0.dot(e1).toVar();
  const tNum0 = way0.dot(e2).toVar();
  /** The shares of the corners where the line of sight of a pixel beside this one meets the triangle's plane. */
  const sharesOf = (det: N, sNum: N, tNum: N) => {
    const safeDet = det.greaterThanEqual(0).select(det.max(1e-13), det.min(-1e-13));
    const scale = float(1).div(safeDet);
    const s = sNum.mul(scale).toVar();
    const t = tNum.mul(scale).toVar();
    return vec3(s.add(t).oneMinus(), s, t).toVar();
  };
  const here = sharesOf(det0, sNum0, tNum0);
  const shareRight = sharesOf(
    det0.add(dWayX.mul(nTri.x)),
    sNum0.add(dWayX.mul(e1.x)),
    tNum0.add(dWayX.mul(e2.x)),
  );
  const shareDown = sharesOf(
    det0.add(dWayY.mul(nTri.y)),
    sNum0.add(dWayY.mul(e1.y)),
    tNum0.add(dWayY.mul(e2.y)),
  );
  const blend = ([p, q, r]: [N, N, N], by: N = here) =>
    p.mul(by.x).add(q.mul(by.y)).add(r.mul(by.z));

  const template = each(cornered(weave.rest), (p) => p.toVar());
  const rest = blend(template).toVar();
  const seen = blend([a, b, c]).toVar();
  const fingers = read(weave.finger);
  const rawRestNormals = each(cornered(weave.restNormal), (n) => n.toVar());
  const flat = blend(rawRestNormals).xyz.toVar();
  const normal = normalize(blend(facing).xyz).toVar();
  const rawTraits = each(cornered(surface.traits), (t) => t.toVar());
  const traitUnpacked = each(rawTraits, (t) => unpackTraitW(t.w).toVar());
  const blendedExtra = blend(traitUnpacked).toVar();
  const stretchAngle = Fn(() => {
    const out = float(0).toVar();
    // Skin only reads stretchAngle when skinStretch > 0.0005; skip 4 tangentBasis + 6 trig + atan otherwise.
    If(blendedExtra.y.greaterThan(0.0005), () => {
      const fragBasis = tangentBasis(normalize(flat).toVar());
      const cornerTensors = [0, 1, 2].map((k) =>
        cornerNematicTensor(normalize(rawRestNormals[k]!.xyz).toVar(), traitUnpacked[k]!),
      ) as [{ diag: N; off: N }, { diag: N; off: N }, { diag: N; off: N }];
      const blendedDiag = blend([
        cornerTensors[0].diag,
        cornerTensors[1].diag,
        cornerTensors[2].diag,
      ]).toVar();
      const blendedOff = blend([
        cornerTensors[0].off,
        cornerTensors[1].off,
        cornerTensors[2].off,
      ]).toVar();
      out.assign(projectNematicTensor(blendedDiag, blendedOff, fragBasis.tU, fragBasis.tV));
    });
    return out;
  })().toVar();
  const paint = blend(cornered(weave.paint)).toVar();
  const coarseMottle = blend(each(places, (p) => unmottled(p.w))).toVar();
  const speckMottle = blend(each(facing, (n) => unspecked(n.w))).toVar();
  const across = blend(template, shareRight).xyz.sub(rest.xyz).toVar();
  const down = blend(template, shareDown).xyz.sub(rest.xyz).toVar();
  return {
    site: {
      rest,
      motion: blend(each(corners, previous)).sub(blend(places).xyz),
      paint,
      finger: () =>
        blend([
          fingers.element(corners[0]),
          fingers.element(corners[1]),
          fingers.element(corners[2]),
        ]).toVar(),
      headChart: () => {
        const chart = corners.map((v) => fingers.element(v).toVar()) as [N, N, N];
        const at = blend(chart).toVar();
        return {
          at,
          right: blend(chart, shareRight).xy.sub(at.xy),
          below: blend(chart, shareDown).xy.sub(at.xy),
        };
      },
      flat,
      traits: vec4(blend(each(rawTraits, skinTraits)), blendedExtra.x).toVar(),
      strain: vec3(blendedExtra.y, blendedExtra.z, stretchAngle).toVar(),
      normal,
      poseSlope: poseSlope(
        flat,
        normal,
        template[1].xyz.sub(template[0].xyz),
        template[2].xyz.sub(template[0].xyz),
        places[1].xyz.sub(places[0].xyz),
        places[2].xyz.sub(places[0].xyz),
      ),
      derivatives: [across, down, paint, coarseMottle, speckMottle],
      mottle: mottle(coarseMottle, speckMottle),
      across,
      down,
    },
    context: litAt(seen),
  };
}

/** What is drawn for its numbers alone: corners lie `at` a place on the body, pixels get a `number`. */
export function countedMaterial(at: N, number: N): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  const set = material as unknown as Record<string, N>;
  set.vertexNode = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(at, 1)));
  set.fragmentNode = vec4(
    number.mod(256).toFloat(),
    number.div(256).mod(256).toFloat(),
    number.div(65536).toFloat(),
    255,
  ).div(255);
  marks(material);
  return material;
}

export class Counted extends THREE.Mesh {
  override frustumCulled = false;
}

/** The number a pixel was given. */
export function numberAt(numbers: N): N {
  const code = numbers.load(ivec2(screenCoordinate.xy)).mul(255).add(0.5).toVar();
  return code.x.toUint().add(code.y.toUint().mul(256)).add(code.z.toUint().mul(65536)).toVar();
}

/** Where a pixel, `offset` pixels from this one, looks from the camera: a metre deep, in its space. */
export function sightline(offset: N): N {
  const ndc = screenCoordinate.xy.add(offset).div(screenSize).mul(vec2(2, -2)).add(vec2(-1, 1));
  return vec3(
    ndc.x.add(cameraProjectionMatrix.element(2).x).div(cameraProjectionMatrix.element(0).x),
    ndc.y.add(cameraProjectionMatrix.element(2).y).div(cameraProjectionMatrix.element(1).y),
    -1,
  );
}

/** Puts a material's light on a point in the camera's space, wherever its mesh is. */
export const litAt = (seen: N): N =>
  overrideNodes([
    [positionView, seen],
    [positionViewDirection, normalize(seen.negate())],
    [positionWorld, cameraWorldMatrix.mul(vec4(seen, 1)).xyz],
  ]);

/** A pass over the picture that shades only the pixels a counted mesh marked and nothing hid since. */
export function shadingMesh(material: THREE.NodeMaterial, context: N): THREE.Mesh {
  material.contextNode = context as never;
  (material as unknown as Record<string, N>).vertexNode = vec4(attribute("position", "vec3"), 1);
  material.depthTest = false;
  material.depthWrite = false;
  material.stencilWrite = true;
  material.stencilFunc = THREE.EqualStencilFunc;
  const geometry = new THREE.BufferGeometry();
  const corners = new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]);
  geometry.setAttribute("position", new THREE.BufferAttribute(corners, 3));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  // After everything that may stand before it.
  mesh.renderOrder = 1;
  return mesh;
}

/** Lets a material write its stencil number, 0 unless its mesh is counted, wherever it is seen. */
export function marks(material: THREE.Material): void {
  material.stencilWrite = true;
  material.stencilZPass = THREE.ReplaceStencilOp;
}
