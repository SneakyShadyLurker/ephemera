import { type Box, type Photo, zoom } from "./detect.ts";

/** A small luminance field in the worker. Ignore transparent padding at
 * the edge of a cropped portrait, and don't upsample distant faces. */
export function contourField(photo: Photo, face: Box) {
  const box = zoom(face, 1.32);
  const size = Math.min(448, Math.round(box.side));
  const pixels = photo.crop(box, size);
  const light = Float32Array.from({ length: size * size }, (_, i) =>
    pixels[4 * i + 3]! < 240
      ? NaN
      : 0.21 * pixels[4 * i]! + 0.72 * pixels[4 * i + 1]! + 0.07 * pixels[4 * i + 2]!,
  );
  const scale = size / box.side;
  return (u: number, v: number) => {
    const x = (u - box.x) * scale - 0.5;
    const y = (-v - box.y) * scale - 0.5;
    if (x < 0 || y < 0 || x >= size - 1 || y >= size - 1) return NaN;
    const i = Math.floor(y) * size + Math.floor(x);
    const dx = x % 1,
      dy = y % 1;
    return (
      (light[i]! * (1 - dx) + light[i + 1]! * dx) * (1 - dy) +
      (light[i + size]! * (1 - dx) + light[i + size + 1]! * dx) * dy
    );
  };
}

export type Field = ReturnType<typeof contourField>;

/** Search normal to the current projected outline. Require a single
 * contrast peak with consistent polarity along the edge, so a strand,
 * a feature inside the face or an image border is weak evidence. */
function crossing(field: Field, u: number, v: number, nx: number, ny: number, scale: number) {
  let best = 0,
    at = 0;
  const sample = (s: number, t: number) =>
    field(u + scale * (s * nx - t * ny), v + scale * (s * ny + t * nx));
  const scores = [];
  for (let i = -7; i <= 7; i++) {
    const gradient = (t: number) => sample(i / 2 + 0.9, t) - sample(i / 2 - 0.9, t);
    const a = gradient(-1.6),
      b = gradient(0),
      c = gradient(1.6);
    const score = Math.max(Math.min(a, b, c), Math.min(-a, -b, -c), 0);
    scores.push(score);
    if (score > best) {
      best = score;
      at = i;
    }
  }
  if (
    best < 16 ||
    Math.abs(at) === 7 ||
    scores.some(
      (score, i) => !Number.isFinite(score) || (Math.abs(i - 7 - at) > 3 && score > best * 0.65),
    )
  )
    return;
  // A thin dark strand can present one strong peak when the other
  // edge falls between samples. Require the contrast to persist.
  const centre = at / 2;
  const sign = Math.sign(sample(centre + 0.9, 0) - sample(centre - 0.9, 0));
  const step = sign * (sample(centre + 2.6, 0) - sample(centre - 2.6, 0));
  if (step >= best * 0.6) return centre;
}

/** Find supporting landmarks again after each pose and expression update.
 * The visible boundary changes sides as the camera turns. Only measure
 * the cheek and jaw arcs, excluding the forehead and occluded far ear. */
export function outlineTargets(
  field: Field,
  projected: Float64Array,
  xyz: Float64Array,
  scale: number,
) {
  const targets = new Map<number, { nx: number; ny: number; target: number }>();
  for (let i = 0; i <= 36; i++) {
    const nx = Math.cos((i * Math.PI) / 36),
      ny = -Math.sin((i * Math.PI) / 36);
    let far = -Infinity,
      at = -1;
    for (let j = 0; j < projected.length; j += 3) {
      const along = nx * projected[j]! + ny * projected[j + 1]!;
      if (along > far) {
        far = along;
        at = j;
      }
    }
    if (at < 0 || targets.has(at) || xyz[at + 1]! > 1605 || xyz[at + 2]! < 55) continue;
    const distance = crossing(field, projected[at]!, projected[at + 1]!, nx, ny, scale);
    if (distance !== undefined) targets.set(at, { nx, ny, target: far + distance * scale });
  }
  return targets;
}
