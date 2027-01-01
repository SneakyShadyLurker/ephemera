import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";
import { fastAsin } from "./rays.ts";

/*
 * The light of the room itself: what comes in by the window beside the sun,
 * and what the walls, the ceiling and the floor return of it. The renderer
 * takes it from one picture of all directions. A window is wide but not
 * everywhere, so what a person's own body hides of it is taken away again.
 */

const { float, Fn, If, smoothstep, vec3 } = tsl;

/** Room coordinates turn with the architecture. Light stays fixed as the camera moves. */
export const ROOM_YAW = 0.21;
export const SUN = new THREE.Vector3(-1, 0.51, 0.48)
  .normalize()
  .applyAxisAngle(new THREE.Vector3(0, 1, 0), ROOM_YAW);
export const SUNLIGHT = [4.8, 4.12, 3.36] as const;

/** Metres from the middle of the room to a wall, up to the ceiling, and along the window. */
export const WALL = 3.35;
export const HEIGHT = 4.82;
export const WINDOW = 5.94;
/** What the drapes, the sill and the head leave of it. */
const PANE = { side: 2.58, low: 0.25, high: 4.5 } as const;
/** Where the room's light is measured, about a chest high. */
const CHEST = 1.25;

type Vec = [number, number, number];

const [cos, sin] = [Math.cos(ROOM_YAW), Math.sin(ROOM_YAW)];
/** From the studio's axes to the room's, whose window looks out along minus x. */
const indoors = (x: number, z: number) => [x * cos - z * sin, x * sin + z * cos] as const;
const sunwards = indoors(SUN.x, SUN.z);
const FLOOR_FILL = [0.112, 0.077, 0.06] as const;
const CEILING_GAIN = [0.07, 0.109, 0.143] as const;

const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const inPane = (y: number, z: number) => Math.abs(z) < PANE.side && y > PANE.low && y < PANE.high;

/** Bright haze around the sun, blue above it and the garden's green below the horizon. */
function outside(x: number, y: number, z: number): Vec {
  const off = Math.acos(Math.min(1, x * SUN.x + y * SUN.y + z * SUN.z));
  const haze = 1 + 0.6 * Math.exp(-((off / 0.45) ** 2));
  const up = smooth(-0.04, 0.1, y);
  const sky = up * haze;
  const garden = 1 - up;
  return [sky * 0.95 + garden * 0.24, sky + garden * 0.3, sky * 1.09 + garden * 0.17];
}

/** What a chest-high eye sees of the unfurnished room in a direction. */
export function sky(x: number, y: number, z: number): Vec {
  const [ax, az] = indoors(x, z);
  const reach = (d: number, low: number, high: number) =>
    d > 1e-9 ? high / d : d < -1e-9 ? low / d : Infinity;
  const t = Math.min(
    reach(ax, -WALL, WALL),
    reach(az, -WALL, WALL),
    reach(y, -CHEST, HEIGHT - CHEST),
  );
  const [hx, hy, hz] = [ax * t, CHEST + y * t, az * t];
  if (hx < -WALL + 1e-6 && inPane(hy, hz)) return outside(x, y, z);
  // Plaster above and warm textiles below, as the window and the sunlit floor light them.
  const h = 0.5 + 0.5 * y;
  const fill: Vec = [
    FLOOR_FILL[0] + CEILING_GAIN[0] * h,
    FLOOR_FILL[1] + CEILING_GAIN[1] * h,
    FLOOR_FILL[2] + CEILING_GAIN[2] * h,
  ];
  // The sun reaches the far wall past the people, and warms what stands across from the window.
  if (hx > WALL - 1e-6) {
    const back = (2 * WALL) / -sunwards[0];
    if (inPane(hy + SUN.y * back, hz + sunwards[1] * back)) {
      const lit = -sunwards[0] / Math.PI;
      fill[0] += 0.2 * lit * SUNLIGHT[0];
      fill[1] += 0.2 * lit * SUNLIGHT[1];
      fill[2] += 0.16 * lit * SUNLIGHT[2];
    }
  }
  return fill;
}

/** The room in every direction, and the light an unobstructed floor receives from it. */
export function skyTexture(w = 256, h = 128): { map: THREE.DataTexture; floor: number } {
  let floor = 0;
  const data = new Float32Array(4 * w * h);
  for (let j = 0; j < h; j++) {
    const theta = ((j + 0.5) / h - 0.5) * Math.PI;
    const y = Math.sin(theta);
    const flat = Math.cos(theta);
    const solidAngle = (2 * Math.PI ** 2 * flat) / (w * h);
    for (let i = 0; i < w; i++) {
      const phi = ((i + 0.5) / w - 0.5) * 2 * Math.PI;
      const colour = sky(flat * Math.cos(phi), y, flat * Math.sin(phi));
      floor += colour[1] * Math.max(0, y) * solidAngle;
      data.set([...colour, 1], 4 * (j * w + i));
    }
  }
  const map = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  map.mapping = THREE.EquirectangularReflectionMapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return { map, floor };
}

const studio = (x: number, y: number, z: number) =>
  new THREE.Vector3(x * cos + z * sin, y, -x * sin + z * cos).normalize();
/** The middle of the window's light, how it is coloured, and its width as a cone in radians. */
const TOWARDS = studio(-0.94, 0.337, 0.047);
const TINT = [0.95, 1, 1.09] as const;
const WIDE = 0.58;
const COS_WIDE = Math.cos(WIDE);
const SIN_WIDE = Math.sin(WIDE);

/** The irradiance of the open window on a surface facing `n`: a fit to `sky`, within 2% of the most. */
const irradiance = (n: N) =>
  vec3(...TINT).mul(n.dot(vec3(TOWARDS)).add(0.38).div(1.38).max(0).pow(1.55).mul(1.05));

/** Broad return from the same plaster and textiles as the environment map. */
export function roomFill(y: N): N {
  return vec3(...FLOOR_FILL).add(vec3(...CEILING_GAIN).mul(y.mul(0.5).add(0.5)));
}

/** The window's share of what a surface of some roughness mirrors along `r`. */
export function windowRadiance(r: N, roughness: N): N {
  return Fn(() => {
    const x = r.x.mul(cos).sub(r.z.mul(sin)).toVar();
    const out = vec3(0).toVar();
    // Window sits along -x with half-width 0.656 rad; for roughness <= 0.98, 0.656 + blur <= pi/2,
    // so reflections with x >= 0 lie strictly outside the window cone (skipping atan + asin on ~50% of pixels).
    If(x.lessThan(0), () => {
      const blur = roughness.mul(roughness).mul(0.9).add(0.05).toVar();
      const z = r.x.mul(sin).add(r.z.mul(cos));
      const across = tsl.atan(z, x.negate()).abs();
      const up = fastAsin(r.y.clamp(-1, 1)).sub(0.38).abs();
      const within = (off: N, half: number) =>
        smoothstep(float(half).add(blur), float(half).sub(blur), off);
      out.assign(vec3(...TINT).mul(within(across, 0.656).mul(within(up, 0.37)).mul(1.2)));
    });
    return out;
  })();
}

/** How much of a cone around a direction, `half` radians wide each way, the people leave open. */
export type Opening = (towards: N, half: N, cosHalf?: N, sinHalf?: N) => N;

/** Takes from light what the people hide of the window. Most surfaces see none of it and do not ask. */
export function shade(open: Opening) {
  const without = (light: N, share: N, towards: N, half: N, cosHalf?: N, sinHalf?: N) => {
    If(share.y.greaterThan(0.015), () => {
      light.assign(light.sub(share.mul(open(towards, half, cosHalf, sinHalf).oneMinus())).max(0));
    });
  };
  return {
    /** Falling on a surface that faces `n`. */
    irradiance: (light: N, n: N) =>
      without(
        light,
        irradiance(n).toVar(),
        vec3(TOWARDS),
        float(WIDE),
        float(COS_WIDE),
        float(SIN_WIDE),
      ),
    /** Mirrored along `r` by a surface of some roughness. */
    radiance: (light: N, r: N, roughness: N) =>
      without(
        light,
        windowRadiance(r, roughness).toVar(),
        r,
        roughness.mul(roughness).mul(0.9).add(0.12),
      ),
  };
}
