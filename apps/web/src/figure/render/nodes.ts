import * as TSL from "three/tsl";
import type { MRTNode } from "three/webgpu";
import * as THREE from "three/webgpu";

/*
 * Shader nodes, typed as they are used: every node chains the same members,
 * and the graph is checked when it compiles, so one shape stands for all.
 */

type Member = "x" | "y" | "z" | "w" | "a" | "r" | "xy" | "xz" | "yz" | "zy" | "zw" | "xyz" | "rgb";
type Method =
  | "abs"
  | "add"
  | "addAssign"
  | "assign"
  | "bitAnd"
  | "bitOr"
  | "ceil"
  | "clamp"
  | "compare"
  | "compute"
  | "computeKernel"
  | "depth"
  | "discard"
  | "div"
  | "divAssign"
  | "dot"
  | "element"
  | "equal"
  | "floor"
  | "greaterThan"
  | "grad"
  | "greaterThanEqual"
  | "length"
  | "lessThan"
  | "lessThanEqual"
  | "level"
  | "load"
  | "and"
  | "max"
  | "min"
  | "mod"
  | "mul"
  | "mulAssign"
  | "negate"
  | "normalize"
  | "notEqual"
  | "oneMinus"
  | "or"
  | "pow"
  | "sample"
  | "select"
  | "setGroup"
  | "setInterpolation"
  | "shiftLeft"
  | "shiftRight"
  | "sign"
  | "sqrt"
  | "sub"
  | "subAssign"
  | "toAtomic"
  | "toFloat"
  | "toInt"
  | "toReadOnly"
  | "toStack"
  | "toUint"
  | "toVar"
  | "transformDirection"
  | "reflect"
  | "cross";
export type N = { readonly [K in Member]: N } & {
  readonly [K in Method]: (...args: readonly unknown[]) => N;
};
/** A value the page sets and shaders read. */
export type Uniform<T> = N & { value: T };

type Function =
  | "BRDF_Lambert"
  | "Break"
  | "Loop"
  | "abs"
  | "acos"
  | "agxToneMapping"
  | "array"
  | "asin"
  | "atan"
  | "atomicAdd"
  | "atomicLoad"
  | "atomicMax"
  | "atomicMin"
  | "atomicOr"
  | "atomicStore"
  | "atomicSub"
  | "attribute"
  | "bool"
  | "clamp"
  | "cos"
  | "countOneBits"
  | "countTrailingZeros"
  | "cross"
  | "dFdx"
  | "dFdy"
  | "dot"
  | "exp"
  | "exp2"
  | "float"
  | "floor"
  | "fract"
  | "interleavedGradientNoise"
  | "inverseSqrt"
  | "int"
  | "ivec2"
  | "ivec3"
  | "lightShadowMatrix"
  | "log"
  | "log2"
  | "max"
  | "min"
  | "mix"
  | "mx_fractal_noise_float"
  | "mx_noise_float"
  | "mx_worley_noise_vec2"
  | "nodeObject"
  | "normalize"
  | "overrideNodes"
  | "perspectiveDepthToViewZ"
  | "property"
  | "reference"
  | "sin"
  | "smoothstep"
  | "sqrt"
  | "step"
  | "storage"
  | "storageBarrier"
  | "subgroupAdd"
  | "subgroupBroadcastFirst"
  | "subgroupExclusiveAdd"
  | "subgroupMax"
  | "subgroupMin"
  | "subgroupShuffleXor"
  | "texture"
  | "texture3D"
  | "textureStore"
  | "textureLoad"
  | "transformNormalToView"
  | "uint"
  | "uintBitsToFloat"
  | "uv"
  | "uniformArray"
  | "uvec2"
  | "uvec4"
  | "vogelDiskSample"
  | "varying"
  | "vec2"
  | "vec3"
  | "vec4"
  | "workgroupArray"
  | "workgroupBarrier";
type Value =
  | "cameraPosition"
  | "cameraProjectionMatrix"
  | "cameraViewMatrix"
  | "cameraWorldMatrix"
  | "diffuseContribution"
  | "globalId"
  | "instanceIndex"
  | "invocationSubgroupIndex"
  | "localId"
  | "modelViewMatrix"
  | "modelWorldMatrix"
  | "modelWorldMatrixInverse"
  | "normalView"
  | "normalWorld"
  | "output"
  | "positionLocal"
  | "positionView"
  | "positionViewDirection"
  | "positionWorld"
  | "renderGroup"
  | "roughness"
  | "screenCoordinate"
  | "screenSize"
  | "screenUV"
  | "shadowPositionWorld"
  | "subgroupIndex"
  | "subgroupSize"
  | "vertexIndex"
  | "workgroupId";
type Library = { readonly [K in Function]: (...args: readonly unknown[]) => N } & {
  readonly [K in Value]: N;
} & {
  readonly Fn: (body: (...args: never[]) => N | undefined) => (...args: readonly unknown[]) => N;
  readonly If: (condition: N, body: () => void) => { Else(body: () => void): void };
  readonly mrt: (outputs: Record<string, N>) => N & MRTNode;
  readonly uniform: <T>(value: T, type?: "int" | "uint") => Uniform<T>;
};
export const tsl = TSL as unknown as Library;

/** Motion.xyz is previous minus current world position in metres. Zero w rejects history. */
export const MOTION = { skin: 1, floor: 2, historyOnly: 3, room: 4, hair: 5 } as const;

class WorkgroupUniformLoadNode extends THREE.Node {
  private readonly target: THREE.Node;
  constructor(target: THREE.Node) {
    super("uint");
    this.target = target;
  }
  override generate(builder: THREE.NodeBuilder): string {
    return `workgroupUniformLoad( &${this.target.build(builder, "uint")} )`;
  }
}

/** WGSL `workgroupUniformLoad(&elem)`: synchronizes the workgroup and returns a statically uniform `u32`. */
export const workgroupUniformLoad = (elem: N): N =>
  tsl.nodeObject(new WorkgroupUniformLoadNode(elem as unknown as THREE.Node));

class NumSubgroupsNode extends THREE.Node {
  constructor() {
    super("uint");
  }
  override generate(builder: THREE.NodeBuilder): string {
    const wgsl = builder as unknown as {
      enableSubGroups(): void;
      getBuiltin(name: string, property: string, type: string, group?: string): string;
    };
    wgsl.enableSubGroups();
    return wgsl.getBuiltin("num_subgroups", "numSubgroups", "u32", "attribute");
  }
}

/** WGSL `@builtin(num_subgroups)`: exact count of subgroups dispatched in the current workgroup. */
export const numSubgroups: N = tsl.nodeObject(new NumSubgroupsNode());
export const motionOutput = (delta: N, role: keyof typeof MOTION, valid?: N) =>
  tsl.mrt({ motion: tsl.vec4(delta, valid ? valid.select(MOTION[role], 0) : MOTION[role]) });

/** Deterministic orthonormal rest-surface tangent frame `(tU, tV)` for unit normal `n`. */
export function tangentBasis(n: N): { tU: N; tV: N } {
  const refAxis = tsl
    .abs(n.y)
    .lessThan(0.92)
    .select(tsl.vec3(0, 1, 0), tsl.vec3(1, 0, 0));
  const tU = tsl.normalize(tsl.cross(refAxis, n)).toVar();
  const tV = tsl.cross(n, tU).toVar();
  return { tU, tV };
}

/**
 * Projects a frame-independent 3D symmetric nematic tensor `(diag = (mxx,myy,mzz), off = (mxy,myz,mzx))`
 * into orthonormal tangent frame `(tU, tV)` and returns the principal axis angle in `[0, π)`.
 */
export function projectNematicTensor(diag: N, off: N, tU: N, tV: N): N {
  const mulM = (v: N) =>
    tsl.vec3(
      diag.x.mul(v.x).add(off.x.mul(v.y)).add(off.z.mul(v.z)),
      off.x.mul(v.x).add(diag.y.mul(v.y)).add(off.y.mul(v.z)),
      off.z.mul(v.x).add(off.y.mul(v.y)).add(diag.z.mul(v.z)),
    );
  const a = tsl.dot(tU, mulM(tU));
  const mV = mulM(tV).toVar();
  const c = tsl.dot(tV, mV);
  const b = tsl.dot(tU, mV);
  const half = tsl.atan(b.mul(2), a.sub(c)).mul(0.5).toVar();
  return half.lessThan(0).select(half.add(Math.PI), half);
}
