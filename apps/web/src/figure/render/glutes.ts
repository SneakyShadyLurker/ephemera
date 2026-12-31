import { FOLD_AXIS } from "../body/glutes.ts";
import { type BodyModel, nearestSkin } from "../body/model.ts";
import { type N, tsl } from "./nodes.ts";

const { abs, atan, cross, exp, If, mix, normalize, sin, smoothstep, uint, vec2, vec4 } = tsl;
const bell = (u: N) => exp(u.mul(u).negate());

/** Only the fine attachment and bony landmarks need embossing. The two
 * returning walls already meet at the sacrum on the simulated surface. */
export function gluteRelief(r: N, fold: N, detail: N): N {
  const x = abs(r.x);
  const base = r.x.greaterThan(0).select(fold.x, fold.y);
  const distance = x.sub(FOLD_AXIS);
  const line = base.add(distance.mul(distance).mul(fold.z));
  const contact = smoothstep(0.012, 0.039, x)
    .mul(smoothstep(fold.w, fold.w.sub(0.055), x))
    .mul(smoothstep(-0.027, -0.07, r.z));
  const crease = bell(r.y.sub(line).div(0.0065)).mul(detail.x).mul(contact);
  const dimples = bell(x.sub(0.041).div(0.011))
    .mul(bell(r.y.sub(0.942).div(0.012)))
    .mul(detail.y)
    .mul(0.0026);
  const fan = bell(x.sub(0.096).div(0.042))
    .mul(bell(r.y.add(x.mul(0.47)).sub(0.934).div(0.028)))
    .mul(detail.z);
  return fan
    .sub(dimples)
    .mul(smoothstep(-0.036, -0.082, r.z))
    .sub(crease);
}

// The pelvic floor runs along Z. Its Y hardly changes here and folds back
// on itself, so X/Y would project both halves onto the same texture row.
export const VERGE_Z = -0.026;
export function perinealChart(r: N) {
  const uv = vec2(r.x.mul(1.13), r.z.sub(VERGE_Z).mul(0.88));
  const radius = uv.length();
  const weight = smoothstep(0.013, 0.008, radius)
    .mul(smoothstep(0.754, 0.767, r.y))
    .mul(smoothstep(0.803, 0.789, r.y));
  return { uv, radius, weight };
}

/** A closed, recessed orifice, rolled margin and irregular radial folds.
 * Pleats diminish at both ends so the poles share a tangent. */
export function perinealRelief(uv: N, radius: N, seed: N): N {
  const angle = atan(uv.y, uv.x.add(1e-8));
  const phase = angle
    .mul(13)
    .add(seed.x)
    .add(sin(angle.mul(4).add(seed.z)).mul(0.92))
    .add(radius.mul(138));
  const folds = sin(phase).add(sin(angle.mul(19).sub(seed.y)).mul(0.36));
  const pleats = folds
    .mul(smoothstep(0.0014, 0.004, radius))
    .mul(smoothstep(0.012, 0.006, radius))
    .mul(0.00042);
  const rim = bell(radius.sub(0.0047).div(0.0021)).mul(0.00105);
  const mouth = vec2(uv.x.div(0.00145), uv.y.div(0.00265)).length();
  const recess = bell(mouth)
    .mul(0.0033)
    .add(bell(radius.div(0.0039)).mul(0.0013));
  return rim.add(pleats).sub(recess);
}

/** Control points either side of the opening along the pelvic floor.
 * Their indices survive subdivision, so the secant follows the fitted
 * skin through hip flexion without a separate pass or a GPU readback. */
export function floorLandmarks(model: BodyModel) {
  const centre = nearestSkin(model, 0, 0.782, VERGE_Z);
  const back = nearestSkin(model, 0, 0.787, VERGE_Z - 0.027);
  const front = nearestSkin(model, 0, 0.776, VERGE_Z + 0.029);
  const span = model.template[front * 3 + 2]! - model.template[back * 3 + 2]!;
  return { centre, back, front, span };
}

/** Limit sideways shear of the rolled margin without flattening the
 * rising cleft. The neighbouring tissue takes up the thigh stretch. */
export function placePerineum(
  r: N,
  p: N,
  height: N,
  smooth: N,
  floor: ReturnType<typeof floorLandmarks>,
  frame: N,
  scale: N,
  bare: N,
): void {
  const x = abs(r.x);
  const dz = r.z.sub(VERGE_Z);
  If(
    bare
      .greaterThan(0)
      .and(x.lessThan(0.015))
      .and(abs(dz).lessThan(0.027))
      .and(r.y.greaterThan(0.752))
      .and(r.y.lessThan(0.79)),
    () => {
      const centre = smooth.element(uint(floor.centre)).xyz;
      const front = smooth.element(uint(floor.front)).xyz;
      const back = smooth.element(uint(floor.back)).xyz;
      const along = front.sub(back).div(floor.span).toVar();
      const normal = normalize(cross(frame.mul(vec4(1, 0, 0, 0)).xyz, along)).toVar();
      const across = normalize(cross(along, normal));
      const dx = r.x.mul(scale);
      const local = centre
        .add(along.mul(dz))
        .add(across.mul(dx))
        .add(normal.mul(height.add(dx.mul(dx).mul(28))));
      // Taper over the full distance to the neighbouring controls.
      // Shortening this ramp turns the stretched triangles back on
      // themselves at the posterior edge during a deep bend.
      const w = smoothstep(0.015, 0.005, x)
        .mul(smoothstep(0.027, 0.006, abs(dz)))
        .mul(smoothstep(0.752, 0.769, r.y))
        .mul(smoothstep(0.79, 0.784, r.y))
        .mul(bare);
      p.assign(mix(p, local, w));
    },
  );
}
