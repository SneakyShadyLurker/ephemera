import { type N, tsl } from "./nodes.ts";

const { mx_fractal_noise_float, mx_noise_float, vec2, vec3 } = tsl;

/*
 * How skin changes from place to place over centimetres: pooled blood, the
 * courses of veins, where moles may grow. The mesh has a point every two
 * millimetres, so all of this is worked out there, once, and a pixel only
 * reads it between three points.
 */

/** Unscaled noise values. */
export interface Mottle {
  slow: N;
  /** The coarsest octave of the patches; `patches` adds the finer ones. */
  broad: N;
  /** 0 along the middle of each vein. */
  vein: N;
  /** Where veins come near the surface. */
  shallow: N;
  /** Where moles may grow. */
  mole: N;
}

/** Veins matter only near 0, so their number keeps to this. */
const VEIN = 0.16;

const at31 = (p: N): N => p.mul(31).add(3);

/** The patches' finer octaves, which are about as fine as the mesh. */
export const patches = (p: N, broad: N): N =>
  broad.add(mx_noise_float(at31(p).mul(2)).mul(0.6)).add(mx_noise_float(at31(p).mul(4)).mul(0.36));

const whole = (v: N, steps: number): N => v.clamp(0, 1).mul(steps).add(0.5).toUint().toFloat();

/** Three of the numbers at a place on the template, shifted by the person's seed, in one float. */
export function mottled(p: N): N {
  const drift = vec3(
    mx_noise_float(p.mul(9)),
    mx_noise_float(p.mul(9).add(20)),
    mx_noise_float(p.mul(9).add(40)),
  );
  const vein = mx_noise_float(p.add(drift.mul(0.03)).mul(vec3(15, 7, 15)));
  // A float holds 24 bits exactly.
  return whole(mx_fractal_noise_float(p.mul(7), 3, 2.1, 0.55).mul(0.25).add(0.5), 255)
    .add(whole(mx_noise_float(at31(p)).mul(0.5).add(0.5), 255).mul(256))
    .add(whole(vein.div(VEIN).mul(0.5).add(0.5), 255).mul(65536));
}

/** The other two. */
export const specked = (p: N): N =>
  whole(mx_noise_float(p.mul(5).add(9)).mul(0.5).add(0.5), 4095).add(
    whole(mx_noise_float(p.mul(8.5).add(31)).mul(0.5).add(0.5), 4095).mul(4096),
  );

const signed = (v: N): N => v.mul(2).sub(1);

/** Undoes `mottled`: slow, broad and vein. */
export function unmottled(packed: N): N {
  const bits = packed.toUint().toVar();
  const v = vec3(
    bits.mod(256).toFloat(),
    bits.div(256).mod(256).toFloat(),
    bits.div(65536).toFloat(),
  ).div(255);
  return signed(v).mul(vec3(2, 1, VEIN));
}

/** Undoes `specked`: shallow and mole. */
export function unspecked(packed: N): N {
  const bits = packed.toUint().toVar();
  return signed(vec2(bits.mod(4096).toFloat(), bits.div(4096).toFloat()).div(4095));
}
