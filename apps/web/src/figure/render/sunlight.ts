import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";

const {
  float,
  If,
  interleavedGradientNoise,
  ivec2,
  property,
  screenCoordinate,
  smoothstep,
  texture,
  textureLoad,
  vec3,
  vogelDiskSample,
} = tsl;

/** Room coordinates turn with the architecture. Light stays fixed as the camera moves. */
export const ROOM_YAW = 0.21;
export const SUN = new THREE.Vector3(-1, 0.51, 0.48)
  .normalize()
  .applyAxisAngle(new THREE.Vector3(0, 1, 0), ROOM_YAW);
export const SUNLIGHT = [4.8, 4.12, 3.36] as const;
const PENUMBRA = 0.024;

export interface Transmission {
  thickness: N;
  transmissionOnly: N;
}

/** One orthographic projection for the windows, furniture, figures and floor. */
export function sunlight(sample: N, span: N, casters: number): THREE.DirectionalLight {
  const light = new THREE.DirectionalLight();
  light.color.setRGB(...SUNLIGHT);
  light.castShadow = true;
  const { shadow } = light;
  const size = 2560;
  shadow.autoUpdate = false;
  shadow.mapSize.set(size, size);
  shadow.camera.layers.set(casters);
  shadow.bias = -0.00009;
  shadow.normalBias = 0.0016;
  const thickness = property("float");
  // Only the skin shader sets this flag. For other receivers the WGSL local defaults to false.
  const transmissionOnly = property("bool");
  light.userData.transmission = { thickness, transmissionOnly } satisfies Transmission;
  shadow.filterNode = (input) => {
    const { depthTexture } = input;
    const at = input.shadowCoord as unknown as N;
    const gap = (p: N) => {
      const depth = textureLoad(depthTexture, ivec2(p.mul(size).clamp(0, size - 1)));
      return at.z.sub(depth).mul(span).mul(2).toVar();
    };
    const centre = gap(at.xy);
    thickness.assign(centre);
    const visibility = float(0).toVar();
    If(transmissionOnly.equal(false), () => {
      const angle = interleavedGradientNoise(screenCoordinate.xy)
        .add(sample.x)
        .mul(2 * Math.PI)
        .toVar();
      // PCSS for an orthographic shadow camera. Reject small receiver-plane slopes.
      const distance = centre.max(0).toVar();
      const count = centre.greaterThan(0).select(1, 0).toVar();
      for (let i = 0; i < 4; i++) {
        const delta = vogelDiskSample(i, 4, angle).mul(0.018);
        const d = gap(at.xy.add(delta.div(span)));
        const blocker = d.greaterThan(delta.length().mul(0.6));
        distance.addAssign(blocker.select(d, 0));
        count.addAssign(blocker.select(1, 0));
      }
      const width = distance
        .div(count.max(1))
        .mul(PENUMBRA)
        .min(0.095)
        .div(span)
        .max(0.55 / size)
        .toVar();
      for (let i = 0; i < 6; i++) {
        const p = at.xy.add(vogelDiskSample(i, 6, angle).mul(width));
        visibility.addAssign(texture(depthTexture, p).compare(at.z));
      }
    });
    return visibility.div(6) as never;
  };
  return light;
}

/** The reflection of the same distant source, broadened by the corneal film. */
export function reflection(ray: N): N {
  const glint = smoothstep(0.994, 0.9998, ray.dot(vec3(SUN)));
  return vec3(...SUNLIGHT).mul(glint.mul(15));
}
