import { type DensePortrait, readHeadBasis, synthesizeHead } from "../dense.ts";
import { solve } from "../fit.ts";
import { clamp } from "../model.ts";
import type { ModelFile } from "../packing.ts";
import { atOnce } from "../work.ts";

import { type Field, outlineTargets } from "./contour.ts";
import { MAX_VIEWS } from "./types.ts";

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
  field?: Field;
}

type Head = ReturnType<typeof readHead>;
function initialise(head: Head, { points, focal, field }: Observations, multiple: boolean) {
  const centreCount = 3 * head.local.length;
  if (
    (points.length !== head.xyz.length && points.length !== centreCount) ||
    !(focal > 0 && Number.isFinite(focal)) ||
    !points.every((x, i) => Number.isFinite(x) && (i % 3 !== 2 || x > 0))
  )
    throw new RangeError("Invalid GNM observations");
  const view = camera(head.xyz, points.subarray(0, centreCount));
  if (view.z[2] < (multiple ? 0.5 : 0.6))
    throw new RangeError("Expected a visible, unmirrored face");
  // Artists routinely crop portraits. Fit inverse distance apart from
  // magnification with a weak field-of-view prior. Zero is orthographic.
  const prior = clamp((1000 * view.scale) / focal, 0.2, 2);
  return {
    view,
    points,
    prior,
    field,
    projected:
      multiple && field && points.length === head.xyz.length
        ? new Float64Array(points.length)
        : undefined,
    perspective: prior,
    expression: new Float64Array(EXPRESSIONS),
  };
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
  if (!references.length || references.length > MAX_VIEWS)
    throw new RangeError("Invalid number of portraits");
  // An identical photo cannot supply a new viewing angle, even if it is
  // added to an otherwise useful set. Preserve the single-crop digest.
  const unique = references.filter(
    ({ points, focal }, i) =>
      !references
        .slice(0, i)
        .some(
          (other) =>
            other.focal === focal &&
            points.length === other.points.length &&
            points.every((v, k) => v === other.points[k]),
        ),
  );
  const views = unique.map((ref) => initialise(head, ref, unique.length > 1));
  // Balance each cluster of similar views separately. Divide the whole
  // view (including its camera and expression priors) by its overlap.
  // Independent evidence takes full weight beyond 30 degrees of parallax.
  const best = Math.max(...views.map(({ view }) => view.z[2]));
  const independence = views.map(
    ({ view }) =>
      1 /
      views.reduce(
        (total, other) =>
          total +
          (view === other.view ? 1 : clamp(1 - 4 * (1 - dot(view.z, other.view.z) ** 2), 0, 1)),
        0,
      ),
  );
  const coverage = views.map(({ view }, i) => independence[i]! * (view.z[2] / best) ** 4);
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
      normal[j]![j] = 1;
      normal[j]![n] = -shared[j]!;
    }
    for (const [index, state] of views.entries()) {
      const { view, points, perspective, prior, expression, field, projected } = state;
      const evidence = independence[index]!;
      const { x: rx, y: ry, z: rz, centre, scale, tx, ty } = view;
      const from = count + nuisance * index;
      const lens = from + actions;
      const row = new Float64Array(count + nuisance);
      const cam = count + actions;
      // Refine from the previous projection only after the full identity
      // has settled. The edge constrains motion along its normal alone.
      const contour =
        field && projected && pass >= 6 && evidence > 0.52
          ? outlineTargets(field, projected, xyz, scale)
          : undefined;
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
        if (projected) {
          projected[at] = tx + scale * x * inv;
          projected[at + 1] = ty + scale * y * inv;
        }
        const outline = contour?.get(at);
        for (let axis = 0; axis < (outline ? 3 : 2); axis++) {
          const nx = axis === 2 ? outline!.nx : axis === 0 ? 1 : 0;
          const ny = axis === 2 ? outline!.ny : axis === 1 ? 1 : 0;
          const along = nx * x + ny * y;
          const residual =
            axis === 2
              ? (outline!.target - nx * tx - ny * ty) / scale - along * inv
              : axis === 0
                ? du
                : dv;
          const weight =
            coverage[index]! *
            (axis === 2 ? 0.58 / (1 + residual ** 2 / 4) : (edge ? 0.44 : 1) / robust);
          const depth = (along * inv * perspective) / 1000;
          const a = (nx * rx[0] + ny * ry[0] + depth * rz[0]) * inv,
            b = (nx * rx[1] + ny * ry[1] + depth * rz[1]) * inv,
            c = (nx * rx[2] + ny * ry[2] + depth * rz[2]) * inv;
          const o = at * modes;
          for (let j = 0; j < cam; j++) {
            const k = o + (j < count ? j : j - count + identity);
            row[j] = a * basis[k]! + b * basis[k + modes]! + c * basis[k + 2 * modes]!;
          }
          // Translation in mm, log scale, roll, yaw, pitch and perspective.
          row[cam] = nx;
          row[cam + 1] = ny;
          row[cam + 2] = along * inv;
          row[cam + 3] = (-nx * y + ny * x) * inv;
          row[cam + 4] = (nx * z - depth * x) * inv;
          row[cam + 5] = (-ny * z + depth * y) * inv;
          row[cam + 6] = (along * inv * inv * z) / 1000;
          // Accumulate just the dense blocks. The two view-specific
          // parts have no common derivatives and stay zero off diagonal.
          for (let j = 0; j < row.length; j++) {
            const w = row[j]! * weight;
            if (w === 0) continue;
            const line = normal[j < count ? j : from + j - count]!;
            const end = Math.min(count, j + 1);
            for (let k = 0; k < end; k++) line[k]! += w * row[k]!;
            for (let k = count; k <= j; k++) line[from + k - count]! += w * row[k]!;
            line[n]! += w * residual;
          }
        }
      }
      // Adapt the expression allowance separately for each eye and the
      // lower face. Quiet expressions leave most of the evidence to identity.
      for (let start = 0; start < actions; start += 12) {
        let energy = 0;
        for (let j = start; j < start + 12; j++) energy += expression[j]! ** 2;
        const precision = evidence * (pass === 3 ? 1 : clamp(14 / (energy + 2), 0.28, 7));
        for (let j = start; j < start + 12; j++) {
          normal[from + j]![from + j]! += precision;
          normal[from + j]![n]! -= precision * expression[j]!;
        }
      }
      for (let j = lens; j < lens + CAMERA; j++) normal[j]![j]! += evidence * 1e-4;
      normal[lens + 6]![lens + 6]! += evidence;
      normal[lens + 6]![n]! += evidence * (prior - perspective);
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
