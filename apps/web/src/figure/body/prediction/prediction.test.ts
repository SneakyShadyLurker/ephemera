import { describe, expect, it } from "vitest";
import { readFile, writeFile } from "../packing.ts";
import { colours } from "./colour.ts";
import { type Box, locate, overlap, type Photo, rgb, tiles, zoom } from "./detect.ts";
import { combine, measure } from "./landmarks.ts";

describe("full card to GNM inputs", () => {
  it("covers the edges of a tall or wide card and keeps crops in card coordinates", () => {
    for (const [w, h] of [
      [1024, 1536],
      [1536, 1024],
      [320, 320],
    ] as const) {
      const boxes = tiles(w, h);
      expect(boxes[0]).toEqual({
        x: (w - Math.max(w, h)) / 2,
        y: (h - Math.max(w, h)) / 2,
        side: Math.max(w, h),
      });
      for (const x of [0, w / 2, w - 86])
        for (const y of [0, h / 2, h - 86])
          expect(
            boxes.some(
              (b) =>
                b.side <= 480 &&
                x >= b.x &&
                y >= b.y &&
                x + 86 <= b.x + b.side &&
                y + 86 <= b.y + b.side,
            ),
          ).toBe(true);
    }
    const a = { x: 150, y: 8, side: 100 };
    const b = zoom(a, 2);
    expect(b).toEqual({ x: 100, y: -42, side: 200 });
    expect(overlap(a, b)).toBeCloseTo(0.25);
    expect(overlap(a, { ...a, x: 250 })).toBe(0);
  });

  it("mirrors each row independently and strips the alpha channel", () => {
    const pixels = Uint8ClampedArray.from({ length: 16 }, (_, i) => i);
    expect([...rgb(pixels, 2, true)]).toEqual([4, 5, 6, 0, 1, 2, 12, 13, 14, 8, 9, 10]);
  });

  it("suppresses duplicate detector anchors before measuring the face", async () => {
    let first = true;
    const photo = { width: 512, height: 512, crop: () => new Uint8ClampedArray(128 * 128 * 4) };
    const boxes = await locate(photo, async () => {
      const logits = new Float32Array(896),
        bounds = new Float32Array(896 * 16);
      if (first) {
        for (const i of [236, 237]) {
          logits[i] = i === 236 ? 3 : 1;
          bounds[16 * i + 2] = 25;
        }
        first = false;
      }
      return [bounds, logits];
    });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.side).toBeCloseTo(224);
    expect(boxes[0]?.x).toBeCloseTo(96);
  });

  it("keeps the facial subset in mesh order and discounts conflicting multi-view landmarks", () => {
    const input = [
      new Float32Array([10, 25, 2, 50, 51, 1]),
      new Float32Array([10, 25, 2, 62, 51, 1]),
    ];
    const fused = combine(input, new Uint16Array([1, 0]));
    expect(fused[0]).toBe(56);
    expect(fused[1]).toBe(51);
    expect(fused[2]).toBeCloseTo(Math.sqrt(13));
    expect(fused.slice(3)).toEqual(new Float32Array([10, 25, 2]));
  });

  it("explains the strongest rejected face even if a background face fails differently", async () => {
    const model = readFile(
      writeFile(
        { steps: {}, counts: {}, regions: [], joints: [] },
        { marks: Uint16Array.of(0, 1), mirror: Uint16Array.of(1, 0), mean: new Float32Array(6) },
      ).buffer,
    );
    const photo = { width: 512, height: 512, crop: () => new Uint8ClampedArray(448 * 448 * 4) };
    // Two diagonally opposite landmarks span the inner five sixths of
    // each crop. The larger face is too uncertain, the smaller too far away.
    const positions = Float32Array.from(
      { length: 729 * 2 },
      (_, i) => (448 * (i < 2 ? 1 : 11)) / 12,
    );
    const predict = async () => [positions, new Float32Array(729).fill(64)];
    const near = { x: 30, y: 30, side: 192 };
    const far = { x: 320, y: 80, side: 60 };
    expect(await measure(photo, [near, far], model, predict)).toEqual({
      faces: [],
      failure: "unclear",
    });
    expect(await measure(photo, [far, near], model, predict)).toEqual({
      faces: [],
      failure: "small",
    });
  });
});

const head = { x: 64, y: 64, side: 128 };
/** Paint flat bands with known classes. Supply logits in the exact layout
 * used by the shipped six-class segmenter. */
async function sample(
  paint: (x: number, y: number) => [number, number, number, number],
  heads: Box[] = [head],
) {
  const N = 256;
  const rgba = new Uint8ClampedArray(4 * N * N),
    logits = new Float32Array(6 * N * N);
  for (let i = 0; i < N * N; i++) {
    const [label, r, g, b] = paint(i % N, Math.floor(i / N));
    rgba.set([r, g, b, 255], 4 * i);
    if (label >= 0) logits[6 * i + label] = 10;
  }
  const photo: Photo = {
    width: N,
    height: N,
    crop: (box, side) => {
      expect(box).toEqual({ x: 0, y: 0, side: N });
      expect(side).toBe(N);
      return rgba;
    },
  };
  return colours(photo, head, heads, async () => [logits]);
}
describe("portrait colour evidence", () => {
  it("keeps skin and hair separate from the clothes, background and bright accessories", async () => {
    const result = await sample((x, y) => {
      if (x < 85) return [5, 230, 200, 40];
      if (x > 177) return [0, 20, 210, 220];
      if (y > 168) return [4, 45, 190, 20];
      if (y < 75) return [1, 64, 32, 16];
      return [3, 172, 129, 105];
    });
    expect(result.skin?.sample[0]).toBeCloseTo(0.41254, 4);
    expect(result.hair?.sample[0]).toBeCloseTo(0.05127, 4);
    expect(result.hair?.tip).toEqual(result.hair?.root);
  });
  it("preserves the source swatch while accounting for the studio's hair sheen", async () => {
    const { hair } = await sample(() => [1, 160, 105, 73]);
    expect(hair?.sample[0]).toBeCloseTo(0.352, 3);
    expect(hair?.root[0]).toBeGreaterThan(0.2);
    expect(hair?.root[0]).toBeLessThan(0.32);
    expect(hair?.root[1]).toBeGreaterThan(hair?.root[2] ?? 1);
    const black = await sample(() => [1, 8, 7, 10]);
    expect(black.hair?.root.every((v) => v > 0 && v < 0.01)).toBe(true);
    const bright = await sample(() => [1, 80, 230, 245]);
    expect(bright.hair?.root.every((v) => v > 0 && v <= 1)).toBe(true);
  });
  it("rejects uncertain masks, clipped skin and monochrome skin", async () => {
    expect(await sample(() => [-1, 174, 124, 91])).toEqual({});
    expect(await sample(() => [3, 255, 190, 168])).toEqual({});
    expect(await sample(() => [3, 127, 127, 127])).toEqual({});
  });
  it("excludes hair belonging to the neighbouring face", async () => {
    const other = { x: 157, y: 64, side: 128 };
    const paint = (x: number): [number, number, number, number] =>
      x > 184 ? [1, 87, 55, 32] : [0, 90, 120, 160];
    expect((await sample(paint)).hair).toBeDefined();
    expect((await sample(paint, [head, other])).hair).toBeUndefined();
  });
});
