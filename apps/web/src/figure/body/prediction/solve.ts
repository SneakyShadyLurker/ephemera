import type { DensePortrait } from "../dense.ts";
import { solve } from "../fit.ts";
import { clamp } from "../model.ts";
import { type ModelFile, unsqueeze } from "../packing.ts";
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

/** Unpack once per scan, only when at least one proposal survives. The
 * large basis is in head-local vertex order. The small matrix used for
 * fitting contains just the measured points, in millimetres. */
export function readHead(file: ModelFile) {
  const local = file.part("local", "Uint16Array").slice();
  const seam = file.part("seam", "Uint8Array").slice();
  const step = file.head.steps.identity!;
  const identity = file.head.counts.directions!;
  const xyz = Float64Array.from(file.part("mean", "Float32Array"));
  const expression = file.part("expression", "Float32Array");
  const bytes = file.part("identity", "Uint8Array");
  const from = file.part("from", "Uint32Array");
  const to = file.part("to", "Uint32Array");
  if (
    local.length !== 383 ||
    local.some((v) => v >= seam.length) ||
    xyz.length !== 3 * local.length ||
    !(step > 0 && Number.isFinite(step)) ||
    identity !== 100 ||
    expression.length !== xyz.length * 4 ||
    bytes.length !== 6 * identity * seam.length ||
    from.length !== seam.length + 1 ||
    from[0] !== 0 ||
    from[seam.length] !== to.length ||
    from.some((end, i) => i > 0 && end < from[i - 1]!)
  )
    throw new RangeError("Invalid GNM head");
  const directions = atOnce(unsqueeze(bytes, seam.length, { from, to }));
  const modes = identity + 4;
  const basis = new Float64Array(xyz.length * modes);
  for (let i = 0; i < xyz.length; i++) {
    const u = local[Math.floor(i / 3)]!;
    for (let k = 0; k < identity; k++)
      basis[i * modes + k] = 1000 * step * directions[3 * (k * seam.length + u) + (i % 3)]!;
    for (let k = 0; k < 4; k++) basis[i * modes + identity + k] = expression[4 * i + k]!;
  }
  return { local, seam, step, identity, xyz, directions, basis, modes };
}

/** Fit GNM Head v4 independently of the card's generated body and seed.
 * First solve only the view, then optimise identity, smile, brows, jaw,
 * eyelids and perspective together. Accumulate robust regularised normal
 * equations in parameter space rather than a matrix of landmark pairs. */
export function fitHead(
  head: ReturnType<typeof readHead>,
  points: Float32Array,
  focal: number,
): DensePortrait {
  const { xyz, basis, identity, modes } = head;
  if (
    points.length !== xyz.length ||
    !(focal > 0 && Number.isFinite(focal)) ||
    !points.every((x, i) => Number.isFinite(x) && (i % 3 !== 2 || x > 0))
  )
    throw new RangeError("Invalid GNM observations");
  const view = camera(xyz, points);
  if (view.z[2] < 0.6) throw new RangeError("Expected a visible, unmirrored face");
  const { x: rx, y: ry, z: rz, centre } = view;
  // An artist can crop or extend a frame after taking the picture. The
  // scale alone then says little about how close the lens was to the face.
  // Fit inverse distance (1/metre) separately, with the original field of
  // view as a weak prior. Zero is the orthographic limit.
  const prior = clamp((1000 * view.scale) / focal, 0.2, 2);
  let perspective = prior;
  const coefficients = new Float64Array(modes);
  const p: Vector = [0, 0, 0];
  for (let pass = 0; pass < 9; pass++) {
    const count = pass < 3 ? 0 : modes;
    const n = count + 7;
    const normal = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
    const row = new Float64Array(n);
    const { scale, tx, ty } = view;
    for (let i = 0; i < head.local.length; i++) {
      const at = 3 * i;
      for (let d = 0; d < 3; d++) {
        let v = xyz[at + d]! - centre[d]!;
        for (let j = 0; j < count; j++) v += basis[(at + d) * modes + j]! * coefficients[j]!;
        p[d] = v;
      }
      const x = dot(rx, p),
        y = dot(ry, p),
        z = dot(rz, p);
      const inv = 1 / (1 - (z * perspective) / 1000);
      const du = (points[at]! - tx) / scale - x * inv;
      const dv = (-points[at + 1]! - ty) / scale - y * inv;
      // Model uncertainty, quantisation, and a shared robust weight for u/v.
      const variance = 0.65 ** 2 + ((1.6 * points[at + 2]!) / scale) ** 2;
      const weight = 1 / (variance + (du * du + dv * dv) / (pass < 4 ? 100 : 12));
      for (let axis = 0; axis < 2; axis++) {
        const r = axis === 0 ? rx : ry;
        const depth = ((axis === 0 ? x : y) * inv * perspective) / 1000;
        const a = (r[0] + depth * rz[0]) * inv,
          b = (r[1] + depth * rz[1]) * inv,
          c = (r[2] + depth * rz[2]) * inv;
        const o = at * modes;
        for (let j = 0; j < count; j++)
          row[j] = a * basis[o + j]! + b * basis[o + modes + j]! + c * basis[o + 2 * modes + j]!;
        // Translation in mm, log scale, roll, yaw, pitch and perspective.
        row[count] = axis === 0 ? 1 : 0;
        row[count + 1] = axis === 0 ? 0 : 1;
        row[count + 2] = (axis === 0 ? x : y) * inv;
        row[count + 3] = (axis === 0 ? -y : x) * inv;
        row[count + 4] = ((axis === 0 ? z : 0) - depth * x) * inv;
        row[count + 5] = ((axis === 0 ? 0 : -z) + depth * y) * inv;
        row[count + 6] = ((axis === 0 ? x : y) * inv * inv * z) / 1000;
        for (let j = 0; j < n; j++) {
          const line = normal[j]!,
            w = row[j]! * weight;
          for (let k = 0; k <= j; k++) line[k]! += w * row[k]!;
          line[n]! += w * (axis === 0 ? du : dv);
        }
      }
    }
    for (let j = 0; j < n; j++) {
      const line = normal[j]!;
      for (let k = 0; k < j; k++) normal[k]![j] = line[k]!;
      line[j]! += j < count ? 1 : 1e-4;
      if (j < count) line[n]! -= coefficients[j]!;
    }
    normal[n - 1]![n - 1]! += 1;
    normal[n - 1]![n]! += prior - perspective;
    const step = solve(normal);
    for (let j = 0; j < count; j++) {
      coefficients[j] = clamp(coefficients[j]! + step[j]!, -2.5, 2.5);
    }
    view.tx += step[count]! * scale;
    view.ty += step[count + 1]! * scale;
    view.scale *= Math.exp(clamp(step[count + 2]!, -0.2, 0.2));
    rotate(ry, rx, step[count + 3]!);
    rotate(rx, rz, step[count + 4]!);
    rotate(rz, ry, step[count + 5]!);
    perspective = clamp(perspective + step[count + 6]!, 0, 3.5);
  }
  // Use only identity at rest. The camera, expression and raw image
  // coordinates stay in the worker and disappear when the job finishes.
  const offsets = new Float32Array(head.seam.length * 3);
  for (let k = 0; k < identity; k++) {
    const gain = coefficients[k]! * head.step;
    for (let i = 0; i < offsets.length; i++)
      offsets[i]! += gain * head.directions[k * offsets.length + i]!;
  }
  return { kind: "gnm", local: head.local, seam: head.seam, offsets };
}
