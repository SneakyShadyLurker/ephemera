import type { BodyModel } from "./model.ts";

type Registered = { skin: Float32Array; seam: Uint8Array; limit: number };

/**
 * Keep the neutral control mesh open at tight lip corners, lids and the jaw.
 * Compare projected area to the unposed template, whose head stays upright.
 * Correct only near-folds along the area gradient, before subdivision or motion.
 * A generated displacement uses Body indices. A photo uses local Head indices
 * and must keep both its pinned boundary and its displacement limit.
 */
export function protectSurface(
  { template, skinQuads, facial: { local } }: BodyModel,
  delta: Float32Array,
  registered?: Registered,
) {
  const base = registered?.skin ?? template;
  const offset = (v: number) => 3 * (registered ? local[v]! : v);
  const position = (v: number, axis: number) => base[3 * v + axis]! + delta[offset(v) + axis]!;
  const movable = (v: number) => (registered ? registered.seam[local[v]!]! / 255 : 1);
  function move(v: number, x: number, y: number, z: number, step: number) {
    if (!step) return;
    const k = offset(v);
    x = delta[k]! + x * step;
    y = delta[k + 1]! + y * step;
    z = delta[k + 2]! + z * step;
    const scale = registered ? Math.min(1, registered.limit / Math.hypot(x, y, z)) : 1;
    delta[k] = x * scale;
    delta[k + 1] = y * scale;
    delta[k + 2] = z * scale;
  }

  // The diagonals c-a and d-b span a quad's area vector. With a=b the
  // same calculation protects a triangle, whose two edges share an origin.
  function open(a: number, b: number, c: number, d: number) {
    let ux = template[3 * c]! - template[3 * a]!,
      uy = template[3 * c + 1]! - template[3 * a + 1]!,
      uz = template[3 * c + 2]! - template[3 * a + 2]!,
      vx = template[3 * d]! - template[3 * b]!,
      vy = template[3 * d + 1]! - template[3 * b + 1]!,
      vz = template[3 * d + 2]! - template[3 * b + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const rest = nx * nx + ny * ny + nz * nz;
    ux = position(c, 0) - position(a, 0);
    uy = position(c, 1) - position(a, 1);
    uz = position(c, 2) - position(a, 2);
    vx = position(d, 0) - position(b, 0);
    vy = position(d, 1) - position(b, 1);
    vz = position(d, 2) - position(b, 2);
    const area = nx * (uy * vz - uz * vy) + ny * (uz * vx - ux * vz) + nz * (ux * vy - uy * vx);
    if (area >= 0.12 * rest) return false;

    const cx = vy * nz - vz * ny,
      cy = vz * nx - vx * nz,
      cz = vx * ny - vy * nx;
    const dx = ny * uz - nz * uy,
      dy = nz * ux - nx * uz,
      dz = nx * uy - ny * ux;
    const ax = a === b ? -cx - dx : -cx,
      ay = a === b ? -cy - dy : -cy,
      az = a === b ? -cz - dz : -cz;
    const wa = movable(a),
      wb = a === b ? 0 : movable(b),
      wc = movable(c),
      wd = movable(d);
    const mass =
      wa * (ax * ax + ay * ay + az * az) +
      wc * (cx * cx + cy * cy + cz * cz) +
      (wb + wd) * (dx * dx + dy * dy + dz * dz);
    if (mass <= 0) return false;
    const step = (0.14 * rest - area) / mass;
    move(a, ax, ay, az, wa * step);
    move(b, -dx, -dy, -dz, wb * step);
    move(c, cx, cy, cz, wc * step);
    move(d, dx, dy, dz, wd * step);
    return true;
  }
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < skinQuads.length; i += 4) {
      const a = skinQuads[i]!,
        b = skinQuads[i + 1]!,
        c = skinQuads[i + 2]!,
        d = skinQuads[i + 3]!;
      if ((local[a]! | local[b]! | local[c]! | local[d]!) < 0) continue;
      if (open(a, a, b, c)) changed = true;
      if (open(a, a, c, d)) changed = true;
      if (open(a, b, c, d)) changed = true;
    }
    if (!changed) break;
  }
}
