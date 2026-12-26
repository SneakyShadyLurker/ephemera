import * as THREE from "three/webgpu";
import { type Mottle, unmottled, unspecked } from "./mottle.ts";
import { type N, tsl } from "./nodes.ts";
import type { Surface, Weave } from "./surface.ts";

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
  dFdx,
  dFdy,
  float,
  ivec2,
  modelViewMatrix,
  nodeObject,
  normalize,
  overrideNodes,
  positionView,
  positionViewDirection,
  positionWorld,
  screenCoordinate,
  screenSize,
  storage,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} = tsl;

/** What the skins are drawn for: their triangles' numbers, in one texture. */
const COUNTED = "primitive-index";
/** Textures one skin reads: nine scans, five shadows, the sky, its reflection table and the numbers. */
const TEXTURES = 17;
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
  /** On the template, with 1 for an arm in w. */
  rest: N;
  paint: N;
  finger: N;
  /** The way the template's skin faces there. */
  flat: N;
  traits: N;
  /** The way the person's own skin faces, of length 1. */
  normal: N;
  mottle: Mottle;
  /** How far on the template the next pixel lies, to the right and below. */
  across: N;
  down: N;
}

const mottle = (coarse: N, specks: N): Mottle => ({
  slow: coarse.x,
  broad: coarse.y,
  vein: coarse.z,
  shallow: specks.x,
  mole: specks.y,
});

type Kind = "vec4" | "uvec4";
const read = (from: THREE.StorageBufferAttribute, kind: Kind = "vec4"): N =>
  storage(from, kind).toReadOnly();

/** Something seen in the picture, and what is drawn to number its pixels; nothing when it is shaded as drawn. */
export interface Seen {
  shown: THREE.Mesh;
  counted: readonly THREE.Mesh[];
}

/** A person's skin in the material `dress` makes for it; shaded as it is drawn where `numbers` is null. */
export function skinMeshes(
  weave: Weave,
  surface: Surface,
  numbers: N | null,
  dress: (site: Site) => THREE.NodeMaterial,
): Seen {
  // One node each: a chip may read as few as eight buffers in one pass, and a second node counts twice.
  const place = read(surface.position).element(vertexIndex);
  if (numbers === null) {
    const material = dress(drawnSite(weave, surface, place));
    (material as unknown as Record<string, N>).positionNode = place.xyz;
    const shown = new THREE.Mesh(weave.fine, material);
    shown.receiveShadow = true;
    shown.frustumCulled = false;
    return { shown, counted: [] };
  }
  const { site, context } = countedSite(weave, surface, numbers);
  return {
    shown: shadingMesh(dress(site), context),
    counted: [
      new Counted(weave.fine, countedMaterial(place.xyz, nodeObject(new PrimitiveIndex()).toVar())),
    ],
  };
}

/** The skin as the mesh itself is drawn, for a chip that cannot number triangles. */
function drawnSite(weave: Weave, surface: Surface, place: N): Site {
  const at = (from: THREE.StorageBufferAttribute, name: string) =>
    varying(read(from).element(vertexIndex), name);
  const rest = at(weave.rest, "vRest");
  const facing = read(surface.normal).element(vertexIndex);
  return {
    rest,
    paint: at(weave.paint, "vPaint"),
    finger: at(weave.finger, "vFinger"),
    flat: at(weave.restNormal, "vRestNormal").xyz,
    traits: at(surface.traits, "vTraits"),
    normal: normalize(varying(facing.xyz, "vNormalObject")),
    mottle: mottle(
      varying(unmottled(place.w), "vMottled"),
      varying(unspecked(facing.w), "vSpecked"),
    ),
    across: dFdx(rest.xyz).toVar(),
    down: dFdy(rest.xyz).toVar(),
  };
}

/**
 * The skin behind each pixel of a pass over the whole picture, worked out from
 * its triangle's number. `context` puts the material's light on that point.
 */
function countedSite(weave: Weave, surface: Surface, numbers: N): { site: Site; context: N } {
  const triangle = numberAt(numbers);
  const quad = read(weave.quads, "uvec4").element(triangle.div(2)).toVar();
  // `triangles` splits a quad into its corners 0, 1, 2 and 0, 2, 3.
  const second = triangle.mod(2).equal(1);
  const corners = [quad.x, second.select(quad.z, quad.y), second.select(quad.w, quad.z)].map((v) =>
    v.toVar(),
  ) as [N, N, N];
  const cornered = (from: THREE.StorageBufferAttribute) => {
    const values = read(from);
    return corners.map((v) => values.element(v)) as [N, N, N];
  };

  const each = (values: [N, N, N], change: (value: N) => N) => values.map(change) as [N, N, N];
  const places = each(cornered(surface.position), (p) => p.toVar());
  const facing = each(cornered(surface.normal), (n) => n.toVar());
  const [a, b, c] = each(places, (p) => modelViewMatrix.mul(vec4(p.xyz, 1)).xyz.toVar());
  const u = b.sub(a).toVar();
  const v = c.sub(a).toVar();
  const from = a.negate();
  const swept = from.cross(u).toVar();
  /** The shares of the corners where the line of sight of a pixel beside this one meets the triangle's plane. */
  const shares = (offset: N) => {
    const way = sightline(offset).toVar();
    const p = way.cross(v).toVar();
    const scale = float(1).div(u.dot(p));
    const s = from.dot(p).mul(scale).toVar();
    const t = way.dot(swept).mul(scale).toVar();
    return vec3(s.add(t).oneMinus(), s, t).toVar();
  };
  const here = shares(vec2(0, 0));
  const blend = ([p, q, r]: [N, N, N], by: N = here) =>
    p.mul(by.x).add(q.mul(by.y)).add(r.mul(by.z));

  const template = each(cornered(weave.rest), (p) => p.toVar());
  const rest = blend(template).toVar();
  const beside = (offset: N) => blend(template, shares(offset)).xyz.sub(rest.xyz).toVar();
  const seen = blend([a, b, c]).toVar();
  return {
    site: {
      rest,
      paint: blend(cornered(weave.paint)).toVar(),
      finger: blend(cornered(weave.finger)).toVar(),
      flat: blend(cornered(weave.restNormal)).xyz.toVar(),
      traits: blend(cornered(surface.traits)).toVar(),
      normal: normalize(blend(facing).xyz).toVar(),
      mottle: mottle(
        blend(each(places, (p) => unmottled(p.w))).toVar(),
        blend(each(facing, (n) => unspecked(n.w))).toVar(),
      ),
      across: beside(vec2(1, 0)),
      down: beside(vec2(0, 1)),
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
