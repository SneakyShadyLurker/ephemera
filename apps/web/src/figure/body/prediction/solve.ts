import { type DensePortrait, readHeadBasis, synthesizeHead } from "../dense.ts";
import { solve } from "../fit.ts";
import { clamp } from "../model.ts";
import type { ModelFile } from "../packing.ts";
import { atOnce } from "../work.ts";

type Vector = [number, number, number];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vector): Vector => {
  const n = Math.hypot(...a);
  if (!(n > 1e-8 && Number.isFinite(n))) throw new RangeError("Degenerate portrait");
  return [a[0] / n, a[1] / n, a[2] / n];
};
const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Initial scaled orthographic camera from the 3D/2D covariance. Image y
 * runs down, whereas the mesh and the camera here both have y up. */
export function camera(xyz: Float64Array, points: Float32Array) {
  const centre: Vector = [0, 0, 0];
  let total = 0,
    tx = 0,
    ty = 0;
  for (let i = 0; i < points.length; i += 3) {
    const w = 1 / (1 + points[i + 2]! ** 2);
    total += w;
    for (let d = 0; d < 3; d++) centre[d]! += w * xyz[i + d]!;
    tx += w * points[i]!;
    ty -= w * points[i + 1]!;
  }
  tx /= total;
  ty /= total;
  for (let d = 0; d < 3; d++) centre[d]! /= total;
  const gram = Array.from({ length: 3 }, () => [0, 0, 0, 0, 0]);
  for (let i = 0; i < points.length; i += 3) {
    const w = 1 / (1 + points[i + 2]! ** 2);
    const row = [
      xyz[i]! - centre[0],
      xyz[i + 1]! - centre[1],
      xyz[i + 2]! - centre[2],
      points[i]! - tx,
      -points[i + 1]! - ty,
    ];
    for (let d = 0; d < 3; d++) for (let j = 0; j < 5; j++) gram[d]![j]! += row[d]! * w * row[j]!;
  }
  const slope = (d: number) => solve(gram.map((row) => [...row.slice(0, 3), row[d]!])) as Vector;
  const a = slope(3),
    b = slope(4);
  const x = unit(a),
    z = unit(cross(a, b)),
    y = cross(z, x);
  return { centre, tx, ty, x, y, z, scale: (Math.hypot(...a) + Math.hypot(...b)) / 2 };
}

function rotate(a: Vector, b: Vector, radians: number) {
  const angle = clamp(radians, -0.25, 0.25);
  const s = Math.sin(angle),
    c = Math.cos(angle);
  for (let i = 0; i < 3; i++) {
    const p = a[i]!,
      q = b[i]!;
    a[i] = c * p + s * q;
    b[i] = c * q - s * p;
  }
}

/** The same Head basis drives the local camera solve and the rendered
 * figure. Only the landmark rows enter the normal equations. */
const EXPRESSIONS = 48;
const CAMERA = 7;
export function readHead(model: ModelFile, headFile: ModelFile) {
  const packed = atOnce(readHeadBasis(headFile));
  const { local, seam, step, identity, directions } = packed;
  const fitLocal = model.part("fitLocal", "Uint16Array");
  const xyz = Float64Array.from(model.part("mean", "Float32Array"));
  const expression = model.part("expression", "Float32Array");
  if (
    fitLocal.length !== 534 ||
    fitLocal.some((v, i) => v >= seam.length || (i < local.length && v !== local[i])) ||
    new Set(fitLocal).size !== fitLocal.length ||
    xyz.length !== 3 * fitLocal.length ||
    !xyz.every(Number.isFinite) ||
    expression.length !== xyz.length * EXPRESSIONS ||
    !expression.every(Number.isFinite)
  )
    throw new RangeError("Invalid GNM head");
  const modes = identity + EXPRESSIONS;
  const basis = new Float64Array(xyz.length * modes);
  for (let i = 0; i < xyz.length; i++) {
    const u = fitLocal[Math.floor(i / 3)]!;
    for (let k = 0; k < identity; k++)
      basis[i * modes + k] = 1000 * step * directions[3 * (k * seam.length + u) + (i % 3)]!;
    for (let k = 0; k < EXPRESSIONS; k++)
      basis[i * modes + identity + k] = expression[i * EXPRESSIONS + k]!;
  }
  return { ...packed, fitLocal, xyz, basis, modes };
}

export interface Observations {
  /** Pixel x, y and uncertainty. Central skin first, then optional contour. */
  points: Float32Array;
  focal: number;
}

type Head = ReturnType<typeof readHead>;
function initialise(head: Head, { points, focal }: Observations) {
  const centreCount = 3 * head.local.length;
  if (
    (points.length !== head.xyz.length && points.length !== centreCount) ||
    !(focal > 0 && Number.isFinite(focal)) ||
    !points.every((x, i) => Number.isFinite(x) && (i % 3 !== 2 || x > 0))
  )
    throw new RangeError("Invalid GNM observations");
  const view = camera(head.xyz, points.subarray(0, centreCount));
  if (view.z[2] < 0.6) throw new RangeError("Expected a visible, unmirrored face");
  // Artists routinely crop portraits. Fit inverse distance apart from
  // magnification with a weak field-of-view prior. Zero is orthographic.
  const prior = clamp((1000 * view.scale) / focal, 0.2, 2);
  return { view, points, prior, perspective: prior, expression: new Float64Array(EXPRESSIONS) };
}

/** Cholesky solve in the lower triangle. Each row has its RHS at n.
 * The priors make even a frontal, weak-perspective system positive definite. */
function step(rows: Float64Array[]) {
  const n = rows.length;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = rows[i]!;
    let rhs = a[n]!;
    for (let j = 0; j <= i; j++) {
      const b = rows[j]!;
      let v = a[j]!;
      for (let k = 0; k < j; k++) v -= a[k]! * b[k]!;
      if (i === j) {
        if (!(v > 0 && Number.isFinite(v))) throw new RangeError("Unstable portrait");
        a[i] = Math.sqrt(v);
      } else {
        a[j] = v / b[j]!;
        rhs -= a[j]! * x[j]!;
      }
    }
    x[i] = rhs / a[i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    const a = rows[i]!;
    const xi = x[i]! / a[i]!;
    x[i] = xi;
    for (let j = 0; j < i; j++) x[j]! -= a[j]! * xi;
  }
  return x;
}

/** One shared neutral identity, independent cameras and expression
 * coefficients. Eliminate the separate expression and view parameters
 * together. No second view ever contributes to the first one's expression. */
export function fitViews(
  head: Head,
  references: readonly Observations[],
): { portrait: DensePortrait; coefficients: number[] } {
  if (!references.length || references.length > 2)
    throw new RangeError("Expected one or two portraits");
  const views = references.map((ref) => initialise(head, ref));
  // Use the initial viewing directions so the shape fit cannot improve
  // its score by turning a difficult view away. Foreshortening and
  // occlusion make an oblique crop less reliable than a frontal one.
  const first = views[0]!.view.z;
  const second = views[1]?.view.z;
  const best = Math.max(first[2], second?.[2] ?? 0);
  const coverage = views.map(({ view }) => (view.z[2] / best) ** 4);
  // Two copies of a crop must give the same shape as one. Balance the
  // repeated evidence by doubling the identity prior for parallel views.
  // Ease back to independent evidence as parallax reaches sin(30°).
  const overlap = second ? clamp(1 - 4 * (1 - dot(first, second) ** 2), 0, 1) : 0;
  const identityPrecision = 1 + overlap;
  const { xyz, basis, identity, modes } = head;
  const shared = new Float64Array(identity);
  const p: Vector = [0, 0, 0];
  for (let pass = 0; pass < 9; pass++) {
    // The first three passes establish pose. Release the strongest modes
    // first so a lens or expression error cannot be fitted as anatomy.
    const count = pass < 3 ? 0 : pass < 5 ? 48 : identity;
    const actions = count ? EXPRESSIONS : 0;
    const nuisance = actions + CAMERA;
    const n = count + nuisance * views.length;
    const normal = Array.from({ length: n }, () => new Float64Array(n + 1));
    for (let j = 0; j < count; j++) {
      normal[j]![j] = identityPrecision;
      normal[j]![n] = -identityPrecision * shared[j]!;
    }
    for (const [index, state] of views.entries()) {
      const { view, points, perspective, prior, expression } = state;
      const { x: rx, y: ry, z: rz, centre, scale, tx, ty } = view;
      const from = count + nuisance * index;
      const lens = from + actions;
      const row = new Float64Array(count + nuisance);
      const cam = count + actions;
      for (let at = 0; at < points.length; at += 3) {
        const edge = at >= 3 * head.local.length;
        if (!count && edge) continue;
        for (let d = 0; d < 3; d++) {
          const start = (at + d) * modes;
          let v = xyz[at + d]! - centre[d]!;
          for (let j = 0; j < count; j++) v += basis[start + j]! * shared[j]!;
          for (let j = 0; j < actions; j++) v += basis[start + identity + j]! * expression[j]!;
          p[d] = v;
        }
        const x = dot(rx, p),
          y = dot(ry, p),
          z = dot(rz, p);
        const inv = 1 / (1 - (z * perspective) / 1000);
        const du = (points[at]! - tx) / scale - x * inv;
        const dv = (-points[at + 1]! - ty) / scale - y * inv;
        // A weak outline improves profile depth. Hidden skin and uncertain
        // or inconsistent predictions should never dominate a frontal view.
        const variance = 0.55 ** 2 + ((1.85 * points[at + 2]!) / scale) ** 2;
        const robust = variance + (du * du + dv * dv) / (pass < 4 ? 110 : 6);
        const weight = (coverage[index]! * (edge ? 0.44 : 1)) / robust;
        for (let axis = 0; axis < 2; axis++) {
          const r = axis === 0 ? rx : ry;
          const depth = ((axis === 0 ? x : y) * inv * perspective) / 1000;
          const a = (r[0] + depth * rz[0]) * inv,
            b = (r[1] + depth * rz[1]) * inv,
            c = (r[2] + depth * rz[2]) * inv;
          const o = at * modes;
          for (let j = 0; j < cam; j++) {
            const k = o + (j < count ? j : j - count + identity);
            row[j] = a * basis[k]! + b * basis[k + modes]! + c * basis[k + 2 * modes]!;
          }
          // Translation in mm, log scale, roll, yaw, pitch and perspective.
          row[cam] = axis === 0 ? 1 : 0;
          row[cam + 1] = axis === 0 ? 0 : 1;
          row[cam + 2] = (axis === 0 ? x : y) * inv;
          row[cam + 3] = (axis === 0 ? -y : x) * inv;
          row[cam + 4] = ((axis === 0 ? z : 0) - depth * x) * inv;
          row[cam + 5] = ((axis === 0 ? 0 : -z) + depth * y) * inv;
          row[cam + 6] = ((axis === 0 ? x : y) * inv * inv * z) / 1000;
          // Accumulate just the dense blocks. The two view-specific
          // parts have no common derivatives and stay zero off diagonal.
          for (let j = 0; j < row.length; j++) {
            const w = row[j]! * weight;
            if (w === 0) continue;
            const line = normal[j < count ? j : from + j - count]!;
            const end = Math.min(count, j + 1);
            for (let k = 0; k < end; k++) line[k]! += w * row[k]!;
            for (let k = count; k <= j; k++) line[from + k - count]! += w * row[k]!;
            line[n]! += w * (axis === 0 ? du : dv);
          }
        }
      }
      // Adapt the expression allowance separately for each eye and the
      // lower face. Quiet expressions leave most of the evidence to identity.
      for (let start = 0; start < actions; start += 12) {
        let energy = 0;
        for (let j = start; j < start + 12; j++) energy += expression[j]! ** 2;
        const precision = pass === 3 ? 1 : clamp(14 / (energy + 2), 0.28, 7);
        for (let j = start; j < start + 12; j++) {
          normal[from + j]![from + j]! += precision;
          normal[from + j]![n]! -= precision * expression[j]!;
        }
      }
      for (let j = lens; j < lens + CAMERA; j++) normal[j]![j]! += 1e-4;
      normal[lens + 6]![lens + 6]! += 1;
      normal[lens + 6]![n]! += prior - perspective;
    }
    const change = step(normal);
    for (let j = 0; j < count; j++) shared[j] = clamp(shared[j]! + change[j]!, -2.5, 2.5);
    for (const [index, state] of views.entries()) {
      const { view, expression } = state;
      const from = count + nuisance * index;
      for (let j = 0; j < actions; j++)
        expression[j] = clamp(expression[j]! + change[from + j]!, -4, 4);
      const c = from + actions;
      view.tx += change[c]! * view.scale;
      view.ty += change[c + 1]! * view.scale;
      view.scale *= Math.exp(clamp(change[c + 2]!, -0.2, 0.2));
      rotate(view.y, view.x, change[c + 3]!);
      rotate(view.x, view.z, change[c + 4]!);
      rotate(view.z, view.y, change[c + 5]!);
      state.perspective = clamp(state.perspective + change[c + 6]!, 0, 3.5);
    }
  }
  // Round before synthesis, so a saved fit and its preview agree exactly.
  const coefficients = Array.from(shared, (x) => Math.round(x * 1e5) / 1e5 || 0);
  return { portrait: synthesizeHead(head, coefficients), coefficients };
}

export function fitHead(head: Head, points: Float32Array, focal: number) {
  return fitViews(head, [{ points, focal }]);
}
