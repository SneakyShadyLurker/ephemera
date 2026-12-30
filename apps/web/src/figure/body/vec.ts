import { long, mix } from "./model.ts";

/** Small vectors for the growers. They favour plain reading over speed. */
export type Vec = [number, number, number];

export const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function unit(a: Vec): Vec {
  const l = long(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
export const along = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];
export const add = (a: Vec, b: Vec, scale = 1): Vec => [
  a[0] + scale * b[0],
  a[1] + scale * b[1],
  a[2] + scale * b[2],
];
/** What is left of `a` across the unit vector `n`. */
export const across = (a: Vec, n: Vec): Vec => add(a, n, -dot(a, n));

/** Catmull-Rom with repeated ends. */
export function spline(points: readonly Vec[], i: number, t: number): Vec {
  const b = points[i]!;
  const c = points[i + 1]!;
  const a = points[i - 1] ?? b;
  const d = points[i + 2] ?? c;
  const u = 1 - t;
  const p = along(b, c, t * t * (3 - 2 * t));
  for (let k = 0; k < 3; k++)
    p[k as 0]! += 0.5 * u * t * (u * (c[k]! - a[k]!) - t * (d[k]! - b[k]!));
  return p;
}
