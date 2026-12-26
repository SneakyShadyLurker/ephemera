import * as THREE from "three/webgpu";
import { type BareFootData, buildBareFootData } from "../body/feet.ts";
import type { BodyModel } from "../body/model.ts";

/*
 * Three.js mesh wrapper around pure-math sculpted bare five-toe forefoot buffers
 * (`body/feet.ts`), shared identically with `sim/dynamic.ts` for exact floor grounding.
 */

function meshFromData(
  b: BareFootData,
  material: THREE.Material,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  const posAttr = new THREE.BufferAttribute(b.pos, 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("rest", new THREE.BufferAttribute(b.rest, 4));
  geometry.setAttribute("anat", new THREE.BufferAttribute(b.anat, 4));
  geometry.setIndex(new THREE.BufferAttribute(b.idx, 1));
  geometry.computeVertexNormals();

  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;

  const casterGeo = new THREE.BufferGeometry();
  casterGeo.setAttribute("position", posAttr);
  casterGeo.setIndex(new THREE.BufferAttribute(b.shadowIdx.subarray(0, b.sCount), 1));
  const dark = new THREE.MeshBasicNodeMaterial();
  const caster = new THREE.Mesh(casterGeo, dark);
  caster.castShadow = true;
  caster.frustumCulled = false;
  return { shown, caster };
}

/** Builds one side's sculpted bare 5-toe forefoot (`side = 1` left, `-1` right) for independent ankle articulation. */
export function bareFootMesh(
  model: BodyModel,
  skin: Float32Array,
  side: 1 | -1,
  material: THREE.Material,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  return meshFromData(buildBareFootData(model, skin, [side]), material);
}

/** Builds both sculpted bare 5-toe forefeet and their matching coarse shadow-caster mesh. */
export function bareFeetMeshes(
  model: BodyModel,
  skin: Float32Array,
  material: THREE.Material,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  return meshFromData(buildBareFootData(model, skin, [1, -1]), material);
}
