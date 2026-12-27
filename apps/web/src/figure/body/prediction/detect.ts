import type { Predict } from "./models.ts";

/** All boxes are squares in the original PNG, including their padded edges. */
export interface Box {
  x: number;
  y: number;
  side: number;
}
export interface Photo {
  width: number;
  height: number;
  crop(box: Box, size: number): Uint8ClampedArray<ArrayBuffer>;
}

export function zoom(box: Box, factor: number): Box {
  const grow = (factor - 1) * box.side * 0.5;
  return { x: box.x - grow, y: box.y - grow, side: box.side * factor };
}

export function overlap(a: Box, b: Box): number {
  const length = (p: number, q: number) =>
    Math.max(0, Math.min(p + a.side, q + b.side) - Math.max(p, q));
  const area = length(a.x, b.x) * length(a.y, b.y);
  return area / (a.side ** 2 + b.side ** 2 - area);
}

export function rgb(pixels: Uint8ClampedArray, side: number, mirror = false) {
  const out = new Uint8Array(3 * side * side);
  for (let i = 0; i < side * side; i++) {
    const src = 4 * (mirror ? i + side - 1 - 2 * (i % side) : i);
    out[3 * i] = pixels[src]!;
    out[3 * i + 1] = pixels[src + 1]!;
    out[3 * i + 2] = pixels[src + 2]!;
  }
  return out;
}

/** Whole image plus half-overlapping windows. A standing figure can have a
 * head only a tenth the height of the photo, anywhere in the frame. */
export function tiles(width: number, height: number) {
  const longest = Math.max(width, height);
  const boxes: Box[] = [];
  for (const side of new Set([longest, longest / 2, Math.min(longest, 480)])) {
    const offsets = (span: number) => {
      const n = Math.min(7, Math.ceil((span - side) / (side * 0.5)));
      return n <= 0
        ? [(span - side) / 2]
        : Array.from({ length: n + 1 }, (_, i) => ((span - side) * i) / n);
    };
    for (const y of offsets(height)) for (const x of offsets(width)) boxes.push({ x, y, side });
  }
  return boxes;
}

/** Short-range BlazeFace anchors, as converted by PhotoHuman. Suppress
 * overlapping detections before spending a GLR pass on any of them. */
export async function locate(photo: Photo, predict: Predict) {
  const hits: { box: Box; score: number }[] = [];
  const side = 128;
  for (const tile of tiles(photo.width, photo.height)) {
    const pixels = rgb(photo.crop(tile, side), side);
    const [bounds, logits] = await predict(Float32Array.from(pixels, (v) => v / 127.5 - 1));
    if (bounds?.length !== 896 * 16 || logits?.length !== 896)
      throw new RangeError("Invalid detector");
    const scale = tile.side / side;
    for (let i = 0; i < 896; i++) {
      const score = logits[i]!;
      if (!(score > 0.2)) continue;
      const grid = i < 512 ? 16 : 8;
      const anchor = i < 512 ? i >> 1 : Math.floor((i - 512) / 6);
      const size = bounds[i * 16 + 2]! * scale;
      const x = tile.x + ((((anchor % grid) + 0.5) * side) / grid + bounds[i * 16]!) * scale;
      const y =
        tile.y + (((Math.floor(anchor / grid) + 0.5) * side) / grid + bounds[i * 16 + 1]!) * scale;
      if (
        !(
          size > 16 &&
          size < tile.side * 1.15 &&
          x >= 0 &&
          x < photo.width &&
          y >= 0 &&
          y < photo.height
        )
      )
        continue;
      hits.push({ box: { x: x - size / 2, y: y - size * 0.45, side: size }, score });
    }
  }
  const picked: Box[] = [];
  for (const { box } of hits.sort((a, b) => b.score - a.score)) {
    if (!picked.some((other) => overlap(box, other) > 0.25)) picked.push(box);
    if (picked.length === 8) break;
  }
  if (!picked.length) return [tiles(photo.width, photo.height)[0]!];
  return picked.map((box) => zoom(box, 2.24));
}
