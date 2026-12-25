import * as THREE from "three/webgpu";
import type { Strands } from "../body/groom.ts";
import { HairLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

const {
  attribute,
  cameraPosition,
  cross,
  float,
  instanceIndex,
  int,
  max,
  min,
  mix,
  modelWorldMatrixInverse,
  normalize,
  smoothstep,
  storage,
  transformNormalToView,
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

/** A ribbon along every strand that turns to the viewer, and a sparser set that casts the shadows. */
export function hairMeshes(
  strands: Strands,
  dye: Dye,
  pixel: Uniform<number>,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  const { count, points } = strands;
  const at = storage(new THREE.StorageBufferAttribute(strands.at, 4), "vec4").toReadOnly();
  const own = storage(new THREE.StorageBufferAttribute(strands.own, 4), "vec4").toReadOnly();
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
