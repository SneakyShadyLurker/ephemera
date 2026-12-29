import { type N, tsl } from "./nodes.ts";

const { mix, mx_fractal_noise_float, mx_noise_float, normalize, smoothstep, vec3 } = tsl;

/*
 * How skin changes from place to place over centimetres: pooled blood, dermal
 * patches, fine capillary flake, the courses of veins, where moles may grow.
 * The mesh has a point every ~1.9 millimetres (and ~0.5-1.5 mm on attached
 * anatomy), so all multi-octave 3D Perlin noise is worked out per vertex once
 * and packed into 24-bit integer slots inside float32 channels, leaving zero
 * per-pixel 3D Perlin noise on the skin itself.
 */

/** Unscaled noise values. */
export interface Mottle {
  slow: N;
  /** All three octaves of dermal patch mottling. */
  patch: N;
  /** 0 along the middle of each vein. */
  vein: N;
  /** Where veins come near the surface. */
  shallow: N;
  /** Where moles may grow. */
  mole: N;
  /** Fine capillary mottling. */
  flake: N;
}

/** Veins matter only near 0, so their number keeps to this. */
const VEIN = 0.16;

const at31 = (p: N): N => p.mul(31).add(3);

const whole = (v: N, steps: number): N => v.clamp(0, 1).mul(steps).add(0.5).toUint().toFloat();

/** Three of the numbers at a place on the template, shifted by the person's seed, in one float (8+8+8 bits). */
export function mottled(p: N, rest: N): N {
  const drift = vec3(
    mx_noise_float(p.mul(9)),
    mx_noise_float(p.mul(9).add(20)),
    mx_noise_float(p.mul(9).add(40)),
  );
  // Stretch the vascular field along the template limb. On the arm the
  // course turns forwards between the elbow and the base of the thumb.
  const forearm = smoothstep(0.31, 0.41, rest.x.abs());
  const axis = normalize(vec3(rest.x.sign(), -1, mix(-0.08, 0.34, forearm)));
  const fromElbow = rest.xyz.sub(vec3(rest.x.sign().mul(0.356), 1.187, -0.027));
  const arm = p.sub(axis.mul(axis.dot(fromElbow).mul(0.79))).add(drift.mul(0.013));
  const vein = mix(
    mx_noise_float(p.add(drift.mul(0.03)).mul(vec3(15, 7, 15))),
    mx_noise_float(arm.mul(31)),
    rest.w.mul(smoothstep(0.19, 0.29, rest.x.abs())),
  );
  const patch = mx_fractal_noise_float(at31(p), 3, 2, 0.6);
  // A float holds 24 bits exactly.
  return whole(mx_fractal_noise_float(p.mul(7), 3, 2.1, 0.55).mul(0.25).add(0.5), 255)
    .add(whole(patch.mul(0.25).add(0.5), 255).mul(256))
    .add(whole(vein.div(VEIN).mul(0.5).add(0.5), 255).mul(65536));
}

/** The other three: shallow (7 bits), mole (9 bits) and flake (8 bits) in 24 exact float32 bits. */
export function specked(p: N): N {
  const flake = mx_fractal_noise_float(p.mul(145).add(11), 2, 2, 0.5);
  return whole(mx_noise_float(p.mul(5).add(9)).mul(0.5).add(0.5), 127)
    .add(whole(mx_noise_float(p.mul(8.5).add(31)).mul(0.5).add(0.5), 511).mul(128))
    .add(whole(flake.mul(0.3).add(0.5), 255).mul(65536));
}

const signed = (v: N): N => v.mul(2).sub(1);

/** Undoes `mottled`: slow, patch and vein. */
export function unmottled(packed: N): N {
  const bits = packed.toUint().toVar();
  const v = vec3(
    bits.mod(256).toFloat(),
    bits.div(256).mod(256).toFloat(),
    bits.div(65536).toFloat(),
  ).div(255);
  return signed(v).mul(vec3(2, 2, VEIN));
}

/** Undoes `specked`: shallow, mole and flake. */
export function unspecked(packed: N): N {
  const bits = packed.toUint().toVar();
  return signed(
    vec3(
      bits.mod(128).toFloat().div(127),
      bits.div(128).mod(512).toFloat().div(511),
      bits.div(65536).toFloat().div(255),
    ),
  ).mul(vec3(1, 1, 1 / 0.6));
}

/** Slow, patch and flake mottle for attached anatomy, packed 8+8+8 bits into one float. */
export function attachMottled(p: N): N {
  const slow = mx_fractal_noise_float(p.mul(7), 3, 2.1, 0.55);
  const patch = mx_fractal_noise_float(at31(p), 3, 2, 0.6);
  const flake = mx_fractal_noise_float(p.mul(145).add(11), 2, 2, 0.5);
  return whole(slow.mul(0.25).add(0.5), 255)
    .add(whole(patch.mul(0.25).add(0.5), 255).mul(256))
    .add(whole(flake.mul(0.3).add(0.5), 255).mul(65536));
}

/** Undoes `attachMottled`: vec3(slow, patch, flake). */
export function unattachMottled(packed: N): N {
  const bits = packed.toUint().toVar();
  const v = vec3(
    bits.mod(256).toFloat(),
    bits.div(256).mod(256).toFloat(),
    bits.div(65536).toFloat(),
  ).div(255);
  return signed(v).mul(vec3(2, 2, 1 / 0.6));
}
