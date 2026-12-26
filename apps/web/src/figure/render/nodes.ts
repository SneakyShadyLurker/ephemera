import * as TSL from "three/tsl";

/*
 * Shader nodes, typed as they are used: every node chains the same members,
 * and the graph is checked when it compiles, so one shape stands for all.
 */

type Member = "x" | "y" | "z" | "w" | "a" | "xy" | "xz" | "yz" | "zy" | "xyz" | "rgb";
type Method =
  | "abs"
  | "add"
  | "addAssign"
  | "assign"
  | "clamp"
  | "compute"
  | "div"
  | "dot"
  | "element"
  | "equal"
  | "greaterThan"
  | "greaterThanEqual"
  | "length"
  | "lessThan"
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
  | "sign"
  | "sqrt"
  | "sub"
  | "subAssign"
  | "toFloat"
  | "toInt"
  | "toReadOnly"
  | "toUint"
  | "toVar"
  | "transformDirection"
  | "cross";
export type N = { readonly [K in Member]: N } & {
  readonly [K in Method]: (...args: readonly unknown[]) => N;
};
/** A value the page sets and shaders read. */
export type Uniform<T> = N & { value: T };

type Function =
  | "BRDF_Lambert"
  | "Loop"
  | "abs"
  | "agxToneMapping"
  | "asin"
  | "atan"
  | "attribute"
  | "clamp"
  | "cos"
  | "cross"
  | "dot"
  | "exp"
  | "float"
  | "floor"
  | "fract"
  | "int"
  | "max"
  | "min"
  | "mix"
  | "mrt"
  | "mx_fractal_noise_float"
  | "mx_noise_float"
  | "mx_worley_noise_vec2"
  | "normalize"
  | "perspectiveDepthToViewZ"
  | "property"
  | "sin"
  | "smoothstep"
  | "sqrt"
  | "step"
  | "storage"
  | "texture"
  | "transformNormalToView"
  | "uint"
  | "uv"
  | "varying"
  | "vec2"
  | "vec3"
  | "vec4";
type Value =
  | "cameraPosition"
  | "diffuseContribution"
  | "instanceIndex"
  | "modelWorldMatrix"
  | "modelWorldMatrixInverse"
  | "normalView"
  | "output"
  | "positionLocal"
  | "positionViewDirection"
  | "positionWorld"
  | "screenUV"
  | "vertexIndex";
type Library = { readonly [K in Function]: (...args: readonly unknown[]) => N } & {
  readonly [K in Value]: N;
} & {
  readonly Fn: (body: (...args: never[]) => N | undefined) => (...args: readonly unknown[]) => N;
  readonly If: (condition: N, body: () => void) => void;
  readonly uniform: <T>(value: T) => Uniform<T>;
};
export const tsl = TSL as unknown as Library;
