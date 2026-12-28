import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";

const {
  abs,
  cameraViewMatrix,
  float,
  fract,
  If,
  interleavedGradientNoise,
  ivec2,
  positionWorld,
  property,
  screenCoordinate,
  smoothstep,
  texture,
  textureLoad,
  vec2,
  vec3,
  vec4,
  vogelDiskSample,
} = tsl;

export const AIM = new THREE.Vector3(0, 0.88, 0);
export const DISTANCE = 4.5;
type Triple = [number, number, number];

/** A rectangle facing the sitter. Colour is centre irradiance on a perpendicular card. */
function panel(axis: Triple, colour: Triple, width: number, height: number) {
  const direction = new THREE.Vector3(...axis).normalize();
  const centre = AIM.clone().addScaledVector(direction, DISTANCE);
  const right = new THREE.Vector3(direction.z, 0, -direction.x).normalize();
  const up = direction.clone().cross(right);
  return { direction, centre, right, up, colour, width, height };
}

export const PANELS = [
  panel([-2.4, 2.5, 2.7], [2.9, 2.74, 2.56], 1.1, 1.55),
  panel([3.1, 2.6, -1.8], [1.85, 1.97, 2.14], 0.74, 1.32),
  panel([3, 0.9, 2.2], [0.36, 0.38, 0.41], 0.85, 1.05),
] as const;
type Panel = (typeof PANELS)[number];

export interface Emitter {
  box: Panel;
  sample: N;
  thickness: N;
  transmissionOnly: N;
}

/** One shadow projection per emitter. Keep the centre depth for backlit skin. */
export function castPanel(light: THREE.DirectionalLight, box: Panel, sample: N, span: N): void {
  const { shadow } = light;
  const thickness = property("float");
  // Only the skin shader sets this flag. For other receivers the WGSL local defaults to false.
  const transmissionOnly = property("bool");
  light.userData.emitter = { box, sample, thickness, transmissionOnly } satisfies Emitter;
  const size = shadow.mapSize.width;
  const range = shadow.camera.far - shadow.camera.near;
  const slope = Math.sqrt(box.width * box.height) / (2 * DISTANCE);
  shadow.filterNode = (input) => {
    const { depthTexture } = input;
    const at = input.shadowCoord as unknown as N;
    const gap = (p: N) => {
      const depth = textureLoad(depthTexture, ivec2(p.mul(size).clamp(0, size - 1)));
      return at.z.sub(depth).mul(range).toVar();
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
        .mul(slope)
        .min(0.045)
        .div(span)
        .max(0.78 / size)
        .toVar();
      for (let i = 0; i < 6; i++) {
        const p = at.xy.add(vogelDiskSample(i, 6, angle).mul(width));
        visibility.addAssign(texture(depthTexture, p).compare(at.z));
      }
    });
    return visibility.div(6) as never;
  };
}

/** A mirrored pair cancels first-order noise. Both samples keep the full physical BRDF. */
export function illuminate(
  { box, sample }: Emitter,
  light: N,
  shade: (direction: N, colour: N) => void,
): void {
  const centre = vec3(box.centre).sub(positionWorld).toVar();
  const noise = interleavedGradientNoise(screenCoordinate.xy);
  const uv = fract(sample.add(vec2(noise, noise.mul(31.37))))
    .sub(0.5)
    .toVar();
  const delta = vec3(box.right)
    .mul(uv.x.mul(box.width))
    .add(vec3(box.up).mul(uv.y.mul(box.height)))
    .toVar();
  for (const point of [centre.add(delta), centre.sub(delta)]) {
    const distance2 = point.dot(point).max(0.01).toVar();
    const direction = point.div(distance2.sqrt()).toVar();
    const projected = direction.dot(vec3(box.direction)).max(0);
    const attenuation = projected.mul((DISTANCE * DISTANCE) / 2).div(distance2);
    shade(cameraViewMatrix.mul(vec4(direction, 0)).xyz.toVar(), light.mul(attenuation));
  }
}

/** Intersect the actual reflection ray with the same finite, one-sided sources. */
export function reflection(point: N, ray: N): N {
  let radiance = vec3(0);
  for (const box of PANELS) {
    const to = vec3(box.centre).sub(point);
    const facing = ray.dot(vec3(box.direction));
    const distance = to.dot(vec3(box.direction)).div(facing.max(0.001));
    const hit = ray.mul(distance).sub(to).toVar();
    const edge = abs(hit.dot(vec3(box.right)))
      .div(box.width)
      .max(abs(hit.dot(vec3(box.up))).div(box.height));
    const visibility = smoothstep(0.56, 0.42, edge).mul(smoothstep(0, 0.1, facing));
    radiance = radiance.add(
      vec3(...box.colour)
        .mul(visibility)
        .mul(DISTANCE ** 2 / (box.width * box.height)),
    );
  }
  return radiance;
}
