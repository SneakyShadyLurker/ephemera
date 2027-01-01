import * as THREE from "three/webgpu";
import { ClayLighting } from "./light.ts";
import { motionOutput, type N, tsl } from "./nodes.ts";
import { facet, shadowRadius } from "./sunlight.ts";
import type { Site } from "./visible.ts";

/** Linear blue-grey clay. Keep the studio light and shadow, omit all pigment,
 * texture gradients, scattering and wet surface layers. */
export const CLAY = [0.29, 0.435, 0.55] as const;

export function finishClay(material: THREE.MeshPhysicalNodeMaterial): void {
  material.color.setRGB(...CLAY);
  material.colorNode = null;
  material.emissiveNode = null;
  material.clearcoatNode = null;
  material.clearcoatRoughnessNode = null;
  material.roughness = 0.93;
  material.specularIntensityNode = null;
  material.specularIntensity = 0.08;
  material.userData.shadowMode = "clay";
  material.setupLightingModel = () => new ClayLighting() as never;
}

export function clayMaterial({ normal, motion }: Pick<Site, "normal" | "motion">) {
  const material = new THREE.MeshPhysicalNodeMaterial();
  finishClay(material);
  material.mrtNode = motionOutput(motion, "skin");
  const nodes = material as unknown as Record<string, N>;
  nodes.normalNode = tsl.Fn(() => {
    facet.assign(tsl.transformNormalToView(normal));
    // At inspection distance a single shadow texel can span a crease.
    shadowRadius.assign(1.35);
    return facet;
  })();
  return material;
}
